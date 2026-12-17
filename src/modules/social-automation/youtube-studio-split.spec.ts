import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { SocialAccount, SocialCommentLog, SocialPost } from './entities/social-automation.entity';
import { splitVideo } from './services/video-splitter';
import { SplitJob, SplitRequest, YoutubeStudioService } from './youtube-studio.service';

jest.mock('./services/video-splitter', () => ({ splitVideo: jest.fn() })); // needs ffmpeg
const split = jest.mocked(splitVideo);

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('splitting a long video into a YouTube series', () => {
  let ds: DataSource;
  let service: YoutubeStudioService;
  let channel: string;
  let upload: string;
  let putFileFrom: jest.Mock;

  beforeEach(async () => {
    split.mockReset();
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialCommentLog, SocialPost],
      synchronize: true,
    });
    await ds.initialize();
    const account = { businessId: 'mine', platform: 'youtube' as const, accountName: 'TV', accountId: 'UC1' };
    channel = (await ds.getRepository(SocialAccount).save({ ...account, accessToken: '', metadata: '{}' })).id;
    putFileFrom = jest.fn().mockResolvedValue(undefined);
    service = new YoutubeStudioService(
      ds.getRepository(SocialAccount),
      ds.getRepository(SocialPost),
      ds.getRepository(SocialCommentLog),
      {} as never,
      { putFileFrom } as never,
      {} as never,
    );
    upload = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'split-spec-')), 'upload.mp4');
    await fs.writeFile(upload, 'video');
  });

  afterEach(async () => {
    await fs.rm(path.dirname(upload), { recursive: true, force: true });
    await ds.destroy();
  });

  const request = (over: Partial<SplitRequest> = {}): SplitRequest => ({
    accountId: channel,
    title: 'Cake class',
    partSeconds: 60,
    ...over,
  });
  const exists = (file: string) =>
    fs.access(file).then(
      () => true,
      () => false,
    );
  /** Waits for the background job, and for its clean-up of the uploaded file. */
  async function finished(job: SplitJob) {
    const until = Date.now() + 10_000;
    while (Date.now() < until && ((job.status !== 'done' && job.status !== 'failed') || (await exists(upload))))
      await new Promise(r => setImmediate(r));
    return service.job('mine', job.id);
  }

  it('makes one scheduled post per part, in order, and deletes the upload', async () => {
    split.mockResolvedValue({ duration: 121, parts: ['1.mp4', '2.mp4', '3.mp4'] }); // the last second is dropped
    const startAt = '2030-01-01T10:00:00.000Z';
    const started = await service.startSplit(
      'mine',
      request({ startAt, everyHours: 12, titleTemplate: '{title} {part}/{total}', description: 'Part {part}' }),
      upload,
    );
    const job = await finished(started);
    expect(job).toMatchObject({ status: 'done', duration: 121, parts: 2 });
    const posts = await ds.getRepository(SocialPost).find({ order: { scheduledAt: 'ASC' } });
    expect(posts.map(p => [p.caption, p.status, p.scheduledAt?.toISOString()])).toEqual([
      ['Cake class 1/2\nPart 1', 'scheduled', startAt],
      ['Cake class 2/2\nPart 2', 'scheduled', '2030-01-01T22:00:00.000Z'],
    ]);
    expect(posts.map(p => p.id)).toEqual(job.postIds);
    expect(posts[0].mediaUrl).toBe(`storage://youtube-parts/mine/${job.id}/part-001.mp4`);
    expect(putFileFrom).toHaveBeenCalledTimes(2);
    expect(await exists(upload)).toBe(false);
  });

  it('without a start time the parts are drafts', async () => {
    split.mockResolvedValue({ duration: 60, parts: ['1.mp4'] });
    await finished(await service.startSplit('mine', request(), upload));
    expect(await ds.getRepository(SocialPost).find()).toMatchObject([{ status: 'draft', scheduledAt: null }]);
  });

  it('says why it failed, deletes the upload, and then takes the next video', async () => {
    split.mockRejectedValueOnce(new Error('is it a video file?'));
    expect(await finished(await service.startSplit('mine', request(), upload))).toMatchObject({
      status: 'failed',
      error: 'is it a video file?',
    });
    expect(await exists(upload)).toBe(false);
    split.mockResolvedValue({ duration: 6060, parts: Array<string>(101).fill('x.mp4') });
    expect(await finished(await service.startSplit('mine', request(), upload))).toMatchObject({
      error: expect.stringContaining('the limit is 100') as string,
    });
    expect(await ds.getRepository(SocialPost).count()).toBe(0);
  });

  it('takes one video at a time per business, and needs a channel, a video and a real date', async () => {
    let done: (v: { duration: number; parts: string[] }) => void = () => undefined;
    split.mockReturnValue(new Promise(r => (done = r)));
    const running = await service.startSplit('mine', request(), upload);
    await expect(service.startSplit('mine', request(), upload)).rejects.toThrow('already being split');
    expect(() => service.job('theirs', running.id)).toThrow('not found');
    expect(service.listJobs('theirs')).toEqual([]);
    done({ duration: 60, parts: ['1.mp4'] });
    expect(await finished(running)).toMatchObject({ status: 'done' });

    await expect(service.startSplit('theirs', request(), upload)).rejects.toThrow('channel not found');
    await expect(service.startSplit('mine', request())).rejects.toThrow('Upload a video');
    await expect(service.startSplit('mine', request({ startAt: 'soon' }), upload)).rejects.toThrow('Invalid start');
  });
});
