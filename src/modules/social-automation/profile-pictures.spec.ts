import sharp from 'sharp';
import { loadRemoteMediaBuffer } from '../../common/media/load-remote-media';
import { SocialAutomationService } from './social-automation.service';
import { avatarData } from './services/avatar';

jest.mock('../../common/media/load-remote-media', () => ({ loadRemoteMediaBuffer: jest.fn() }));
const download = loadRemoteMediaBuffer as jest.Mock;

const reply = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as Response;

function setup(account: Record<string, unknown>, youtube?: unknown) {
  const row = { id: 'a', businessId: 'b', accountName: 'Shop', metadata: '{}', accessToken: 'TOKEN', ...account };
  const qb = { addSelect: () => qb, where: () => qb, getMany: () => Promise.resolve([row]) };
  const update = jest.fn<Promise<void>, [string, { metadata: string }]>(() => Promise.resolve());
  const repo = { createQueryBuilder: () => qb, findOne: () => Promise.resolve(row), update };
  const none = {} as never;
  const service = new SocialAutomationService(repo as never, none, none, none, none, none, none);
  Object.assign(service, { youtube });
  return { service, update };
}

describe('profile pictures of connected accounts', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(async () => {
    const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
    download.mockReset().mockResolvedValue({ data: png, mimetype: 'image/png' });
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('keeps a small square copy, and nothing when the picture cannot be read', async () => {
    const data = (await avatarData('https://cdn.example/p.png')) as string;
    const meta = await sharp(Buffer.from(data.split(',')[1], 'base64')).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 96, 96]);
    download.mockRejectedValueOnce(new Error('403'));
    await expect(avatarData('https://cdn.example/gone.png')).resolves.toBeUndefined();
  });

  it('saves a Telegram picture without the bot token', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ ok: true, result: { photos: [[{ file_id: 'small' }, { file_id: 'big' }]] } }))
      .mockResolvedValueOnce(reply({ ok: true, result: { file_path: 'photos/1.jpg' } }));
    const { service, update } = setup({ platform: 'telegram', accountId: '7', metadata: '{"username":"bot"}' });
    await service.refreshPictures();
    expect(download).toHaveBeenCalledWith('https://api.telegram.org/file/botTOKEN/photos/1.jpg');
    const { metadata } = update.mock.calls[0][1];
    expect(metadata).not.toContain('TOKEN');
    expect(JSON.parse(metadata)).toEqual({
      username: 'bot',
      profilePictureUrl: expect.stringMatching(/^data:image\/jpeg;base64,/) as string,
    });
  });

  it('keeps the YouTube settings saved in the same field', async () => {
    const channel = () => Promise.resolve({ id: 'UC', title: 'Shop', picture: 'https://yt.example/p.jpg' });
    const { service, update } = setup(
      { platform: 'youtube', accountId: 'UC', metadata: '{"youtube":{"footer":"hi"}}' },
      { channel },
    );
    await service.refreshPictures();
    expect(JSON.parse(update.mock.calls[0][1].metadata)).toMatchObject({ youtube: { footer: 'hi' } });
  });

  it('keeps the old picture when the new one cannot be read', async () => {
    download.mockRejectedValue(new Error('403'));
    const channel = () => Promise.resolve({ id: 'UC', title: 'Shop', picture: 'https://yt.example/p.jpg' });
    const { service, update } = setup(
      { platform: 'youtube', metadata: '{"profilePictureUrl":"data:old"}' },
      { channel },
    );
    await service.refreshPictures();
    expect(update).not.toHaveBeenCalled();
  });

  it('reads X (a paid call) only while there is no picture', async () => {
    const { service } = setup({ platform: 'x', accountId: '1', metadata: '{"profilePictureUrl":"data:old"}' });
    await service.refreshPictures();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
