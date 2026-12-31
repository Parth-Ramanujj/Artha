import {
  BadGatewayException,
  ConflictException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

export const LOOKUP_SCOPES = ['priority', 'all', 'secondary'] as const;
export type LookupScope = (typeof LOOKUP_SCOPES)[number];

export interface UsernameLookupRow {
  tier: 1 | 2;
  site: string;
  display: string;
  /** Claimed, Available, Unknown, WAF, Illegal or Manual */
  status: string;
  url: string;
  note: string;
  httpStatus: string;
}

export interface UsernameLookupResult {
  username: string;
  scope: LookupScope;
  checkedAt: string;
  results: UsernameLookupRow[];
}

const SCOPE_FLAGS: Record<LookupScope, string[]> = { priority: [], all: ['--all'], secondary: ['--secondary-only'] };
// Tier 1 is 6 requests in a row; the other scopes query ~500 sites.
const RUN_TIMEOUT_MS: Record<LookupScope, number> = { priority: 2 * 60_000, all: 10 * 60_000, secondary: 10 * 60_000 };
const PER_SITE_TIMEOUT_S = '15';

/** Parse RFC 4180 CSV (quoted fields, "" escapes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) rows.push([...row, field]);
  return rows;
}

/** Map the checker's CSV report (header row first) to result rows, in report order (Tier 1 first). */
export function toRows(csv: string[][], displayNames: Map<string, string>): UsernameLookupRow[] {
  const [header, ...lines] = csv;
  if (!header) return [];
  const col = (line: string[], name: string) => line[header.indexOf(name)] ?? '';
  return lines.map(line => ({
    tier: col(line, 'tier') === '1' ? 1 : 2,
    site: col(line, 'name'),
    display: displayNames.get(col(line, 'name')) ?? col(line, 'name'),
    status: col(line, 'exists'),
    url: col(line, 'url_user'),
    note: col(line, 'note'),
    httpStatus: col(line, 'http_status'),
  }));
}

/**
 * Runs the bundled Sherlock CLI (tools/sherlock) to check whether a username exists on the
 * priority platforms (and optionally every other site). Existence only: no profile data is kept.
 */
@Injectable()
export class UsernameLookupService {
  private readonly logger = new Logger(UsernameLookupService.name);
  private readonly toolDir = resolve(process.cwd(), 'tools', 'sherlock');
  private readonly python = process.env.SHERLOCK_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  private displayNames?: Map<string, string>;
  // One run at a time: a full run holds ~500 sockets and a Python process (small hosts have 512 MB).
  private running = false;

  async lookup(username: string, scope: LookupScope = 'priority'): Promise<UsernameLookupResult> {
    if (this.running) {
      throw new ConflictException('A username lookup is already running. Try again when it finishes.');
    }
    this.running = true;
    const dir = await mkdtemp(join(tmpdir(), 'artha-lookup-'));
    try {
      const output = join(dir, 'result.csv');
      await this.runTool(
        [
          '-m',
          'sherlock_project',
          '--local',
          '--no-color',
          '--csv',
          '--timeout',
          PER_SITE_TIMEOUT_S,
          '--output',
          output,
          ...SCOPE_FLAGS[scope],
          '--',
          username,
        ],
        RUN_TIMEOUT_MS[scope],
      );
      const results = toRows(parseCsv(await readFile(output, 'utf8')), this.getDisplayNames());
      return { username, scope, checkedAt: new Date().toISOString(), results };
    } finally {
      this.running = false;
      await rm(dir, { recursive: true, force: true });
    }
  }

  private getDisplayNames(): Map<string, string> {
    if (!this.displayNames) {
      this.displayNames = new Map();
      try {
        const file = join(this.toolDir, 'sherlock_project', 'resources', 'priority.json');
        const config = JSON.parse(readFileSync(file, 'utf8')) as { platforms: { key: string; display: string }[] };
        for (const p of config.platforms) this.displayNames.set(p.key, p.display);
      } catch (error) {
        this.logger.warn(`Could not read Sherlock priority.json: ${(error as Error).message}`);
      }
    }
    return this.displayNames;
  }

  protected runTool(args: string[], timeoutMs: number): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      // No shell: args go to Python verbatim, and the username comes after "--".
      execFile(
        this.python,
        args,
        {
          cwd: existsSync(this.toolDir) ? this.toolDir : undefined,
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        },
        (error, _stdout, stderr) => {
          if (!error) return resolvePromise();
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return reject(
              new ServiceUnavailableException('Username lookup is not installed on this server (Python not found).'),
            );
          }
          if (error.killed) {
            return reject(new GatewayTimeoutException('Username lookup took too long and was stopped.'));
          }
          this.logger.warn(`Sherlock exited with an error: ${String(stderr).slice(-500)}`);
          reject(new BadGatewayException('Username lookup failed. See the server log for details.'));
        },
      );
    });
  }
}
