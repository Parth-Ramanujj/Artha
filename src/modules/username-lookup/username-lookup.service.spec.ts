import { ConflictException } from '@nestjs/common';
import { writeFile } from 'fs/promises';
import { parseCsv, toRows, UsernameLookupService } from './username-lookup.service';

const CSV = [
  'username,name,url_main,url_user,exists,http_status,response_time_s,tier,note',
  'blue,Instagram,https://www.instagram.com/,https://www.instagram.com/blue/,Claimed,200,0.8,1,',
  'blue,WhatsApp,,,Manual,,,1,WhatsApp is phone-number based; cannot be checked by username',
  'blue,LinkedIn,https://linkedin.com,https://linkedin.com/in/blue,Unknown,999,2.2,1,"HTTP 999; manual check needed: https://linkedin.com/in/blue"',
  'blue,Twitter,https://x.com/,https://x.com/blue,Unknown,?,,1,"the Nitter probe is unreachable, so X (Twitter) cannot be checked (Error Connecting)"',
  'blue,GitHub,https://github.com,https://github.com/blue,Claimed,200,0.3,2,',
].join('\r\n');

type RunTool = (args: string[], timeoutMs: number) => Promise<void>;

function build(runTool: RunTool) {
  const service = new UsernameLookupService();
  const spy = jest.spyOn(service as unknown as { runTool: RunTool }, 'runTool').mockImplementation(runTool);
  return { service, spy };
}

/** Fake checker: writes CSV to the --output path it was given. */
const writesCsv: RunTool = async args => {
  await writeFile(args[args.indexOf('--output') + 1], CSV, 'utf8');
};

describe('parseCsv', () => {
  it('handles quoted fields with commas, escaped quotes and CRLF', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,,3\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '', '3'],
    ]);
  });
});

describe('toRows', () => {
  it('maps columns, tiers and display names in report order', () => {
    const rows = toRows(parseCsv(CSV), new Map([['Twitter', 'X (Twitter)']]));
    expect(rows.map(r => [r.tier, r.display, r.status])).toEqual([
      [1, 'Instagram', 'Claimed'],
      [1, 'WhatsApp', 'Manual'],
      [1, 'LinkedIn', 'Unknown'],
      [1, 'X (Twitter)', 'Unknown'],
      [2, 'GitHub', 'Claimed'],
    ]);
    expect(rows[2].note).toBe('HTTP 999; manual check needed: https://linkedin.com/in/blue');
    expect(rows[3].note).toContain('Nitter probe is unreachable, so X');
  });
});

describe('UsernameLookupService', () => {
  it('runs the checker without a shell, with the username after "--", and returns the rows', async () => {
    const { service, spy } = build(writesCsv);
    const result = await service.lookup('blue');
    const args = spy.mock.calls[0][0];
    expect(args.slice(0, 2)).toEqual(['-m', 'sherlock_project']);
    expect(args.slice(-2)).toEqual(['--', 'blue']);
    expect(args).not.toContain('--all');
    expect(result.scope).toBe('priority');
    expect(result.results.find(r => r.site === 'Twitter')?.display).toBe('X (Twitter)');
    expect(result.results).toHaveLength(5);
  });

  it.each([
    ['all', '--all'],
    ['secondary', '--secondary-only'],
  ] as const)('scope %s passes %s', async (scope, flag) => {
    const { service, spy } = build(writesCsv);
    await service.lookup('blue', scope);
    expect(spy.mock.calls[0][0]).toContain(flag);
  });

  it('refuses a second lookup while one is running, then accepts again', async () => {
    let finish: (() => void) | undefined;
    const { service, spy } = build(async args => {
      await writesCsv(args, 0);
      await new Promise<void>(r => (finish = r));
    });
    const first = service.lookup('blue');
    while (!finish) await new Promise(r => setImmediate(r));
    await expect(service.lookup('red')).rejects.toBeInstanceOf(ConflictException);
    finish();
    await first;
    spy.mockImplementation(writesCsv);
    await expect(service.lookup('red')).resolves.toBeDefined();
  });

  it('releases the lock when the checker fails', async () => {
    const { service, spy } = build(() => Promise.reject(new Error('boom')));
    await expect(service.lookup('blue')).rejects.toThrow('boom');
    spy.mockImplementation(writesCsv);
    await expect(service.lookup('blue')).resolves.toBeDefined();
  });
});
