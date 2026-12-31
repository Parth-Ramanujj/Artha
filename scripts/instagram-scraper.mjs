// Starts the Instagram service behind the dashboard's Web Scraping -> Instagram tab (instagram-scraper/).
// The API starts it by itself when the tab is first used; `npm run instagram` runs it by hand.
// The first run makes its Python environment, in the home folder: Windows cannot load its DLL from a long path.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const folder = resolve(import.meta.dirname, '..', 'instagram-scraper');
const venv = join(homedir(), '.venvs', 'instagram-scraper');
const windows = process.platform === 'win32';
// The Docker image brings its own, ready to use.
const python = process.env.INSTAGRAM_PYTHON || join(venv, windows ? 'Scripts/python.exe' : 'bin/python');

const must = (command, args) => {
  const { status, error } = spawnSync(command, args, { stdio: 'inherit' });
  if (status === 0) return;
  console.error(
    `Could not run ${command} ${args.join(' ')}${error ? `: ${error.message}` : ''}. Python 3.10+ is needed.`,
  );
  process.exit(1);
};

if (!existsSync(python)) must(windows ? 'python' : 'python3', ['-m', 'venv', venv]);
if (spawnSync(python, ['-c', 'import bottle, cheroot, curl_cffi']).status !== 0)
  must(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', join(folder, 'requirements.txt')]);

const server = spawn(python, [join(folder, 'run.py')], {
  // Not our stdin: Python hangs at start on Windows when it shares a pipe that is being read here.
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, HOST: '127.0.0.1', PORT: process.env.INSTAGRAM_SCRAPER_PORT ?? '8790', PYTHONUTF8: '1' },
});
// Started by the API: its end of this pipe closes when it stops, however it stops.
if (process.env.INSTAGRAM_SCRAPER_CHILD) process.stdin.on('close', () => server.kill()).resume();
server.on('exit', code => process.exit(code ?? 0));
