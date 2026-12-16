import { AI_PER_DAY, takeAiUse } from './ai-daily-limit';
import { limiter } from './limiter';

describe('takeAiUse', () => {
  it('stops one business at the limit, not the others, and starts again the next day', () => {
    const day = new Date('2027-03-01T10:00:00Z');
    for (let i = 0; i < AI_PER_DAY.video; i++) expect(takeAiUse('a', 'video', day)).toBe(true);
    expect(takeAiUse('a', 'video', day)).toBe(false);
    expect(takeAiUse('a', 'text', day)).toBe(true);
    expect(takeAiUse('b', 'video', day)).toBe(true);
    expect(takeAiUse('a', 'video', new Date('2027-03-02T00:01:00Z'))).toBe(true);
  });
});

describe('limiter', () => {
  it('runs the allowed number at once, queues a few and refuses the rest', async () => {
    const limit = limiter(2, 1);
    let now = 0;
    let most = 0;
    const free: Array<() => void> = [];
    const job = () =>
      limit(async () => {
        most = Math.max(most, ++now);
        await new Promise<void>(resolve => free.push(resolve));
        now--;
      });
    const jobs = [job(), job(), job()];
    await expect(job()).rejects.toThrow('busy');
    free.shift()!();
    await new Promise(r => setTimeout(r, 5));
    free.splice(0).forEach(done => done());
    await Promise.all(jobs);
    expect(most).toBe(2);
    const again = job(); // the places are free again, also after a failure
    await expect(limit(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    free.shift()!();
    await again;
    expect(now).toBe(0);
  });
});
