import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { lastValueFrom, Observable, of, throwError } from 'rxjs';
import { CleanUploadInterceptor } from './clean-upload.interceptor';

it('a refused upload leaves no file; an accepted one stays for the job', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'upload-')), 'video');
  writeFileSync(path, 'x');
  const context = { switchToHttp: () => ({ getRequest: () => ({ file: { path } }) }) } as never;
  const run = (result: Observable<unknown>) =>
    lastValueFrom(new CleanUploadInterceptor().intercept(context, { handle: () => result }));
  expect(await run(of('job'))).toBe('job');
  expect(existsSync(path)).toBe(true);
  await expect(run(throwError(() => new Error('Invalid start time')))).rejects.toThrow('Invalid start time');
  expect(existsSync(path)).toBe(false);
});
