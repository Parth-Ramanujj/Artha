import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { limiter } from '../../../common/utils/limiter';
import { splitArgs } from '../youtube-studio.helpers';

const ffmpeg = () => process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = () => process.env.FFPROBE_PATH || 'ffprobe';

// Video encoding takes every core it gets.
const encoder = limiter(2, 20);

/** Runs a binary with an argument array (never a shell); rejects with the tail of stderr on failure. */
export function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return encoder(() => start(cmd, args, timeoutMs));
}

function start(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    // Keep only the tail: ffmpeg prints progress for every frame.
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(e.code === 'ENOENT' ? `${cmd} is not installed on this server (set FFMPEG_PATH)` : e.message));
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else
        reject(
          new Error(
            `${path.basename(cmd)} failed (${code ?? 'killed'}): ${err.trim().split('\n').slice(-3).join(' ')}`,
          ),
        );
    });
  });
}

export async function probeDuration(file: string): Promise<number> {
  const out = await run(ffprobe(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 60_000);
  const seconds = Number.parseFloat(out.trim());
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw new Error('Could not read the video length; is it a video file?');
  return seconds;
}

/** Cuts `input` into parts inside `outDir`; returns the part files in order. */
export async function splitVideo(input: string, outDir: string, partSeconds: number, vertical: boolean) {
  await fs.mkdir(outDir, { recursive: true });
  // Re-encoding runs at roughly real time on a small server; allow 3x the video length plus slack.
  const duration = await probeDuration(input);
  await run(
    ffmpeg(),
    splitArgs(input, path.join(outDir, 'part-%03d.mp4'), partSeconds, vertical),
    duration * 3_000 + 600_000,
  );
  const parts = (await fs.readdir(outDir)).filter(f => /^part-\d{3}\.mp4$/.test(f)).sort();
  return { duration, parts: parts.map(f => path.join(outDir, f)) };
}
