import { BadRequestException, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { StorageService } from '../../common/storage/storage.service';
import { DEFAULT_DATA_DIR } from '../../config/configuration';
import { AiService } from '../ai/ai.service';
import { fence, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import type { SocialPlatform } from './entities/social-automation.entity';
import { run } from './services/video-splitter';
import {
  ChatMessage,
  firstWorking,
  GeneratedImage,
  IMAGE_PROVIDER_CHOICES,
  ImageProviderChoice,
  imageProviders,
  textProviders,
} from './social-ai-providers';

/** Free AI videos and images from key-only providers live here and are served by SocialWebhookController (GET ai-media/:file). */
export const AI_MEDIA_DIR = path.resolve(DEFAULT_DATA_DIR, 'media', 'social-ai');
export const AI_MEDIA_FILE = /^[0-9a-f-]{36}\.(mp4|jpg|png|webp)$/;
const AI_MEDIA_PREFIX = 'social-ai/';
const AI_MEDIA_KEEP_MS = 30 * 24 * 3600_000; // long enough for posts scheduled weeks ahead
const FREE_VIDEO_SECONDS = 6;
const FREE_VIDEO_SIZE = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [720, 720] } as const;
type AspectRatio = keyof typeof FREE_VIDEO_SIZE;
type VideoJob = { status: 'pending' | 'done' | 'failed'; url?: string; error?: string };

const CAPTION_SHAPE: Record<SocialPlatform, string> = {
  instagram:
    'an Instagram caption: a strong first line, 40 to 120 words, short lines, 2 to 4 emojis, then 5 to 10 relevant hashtags',
  facebook:
    'a Facebook post: 40 to 150 words, conversational, at most 3 emojis, end with a clear next step, 2 to 4 hashtags',
  youtube:
    'a YouTube upload: the FIRST line is the video title (under 90 characters), then a 60 to 150 word description',
  x: 'an X (Twitter) post: under 270 characters including 1 or 2 hashtags',
  telegram: 'a Telegram channel post: 40 to 150 words, short lines, at most 3 emojis, no hashtags',
  linkedin: 'a LinkedIn post: professional, 60 to 180 words, short paragraphs, at most 2 emojis, 3 hashtags at the end',
};

/** Same 9:16 / 1:1 split Instagram and Facebook crop to. */
const IMAGE_SIZE = { square: [1080, 1080], portrait: [1080, 1350], story: [1080, 1920] } as const;
export type ImageShape = keyof typeof IMAGE_SIZE;

/** AI caption, image and video for a social post. Media comes back as a public HTTPS URL, which is what Meta and YouTube fetch. */
@Injectable()
export class SocialAiMediaService {
  private readonly logger = new Logger(SocialAiMediaService.name);
  // shortcut: jobs live in memory, so a restart mid-render loses the job; fine for a few-second render.
  private readonly freeJobs = new Map<string, VideoJob>();
  /** fal jobs we started, so a failed one can be remade free under the same id. */
  private readonly falJobs = new Map<string, { prompt: string; aspectRatio: AspectRatio; origin: string }>();

  constructor(
    private readonly ai: AiService,
    @Optional() private readonly storage?: StorageService,
  ) {}

  /** The file on this disk, fetched back from S3 when a restart emptied it; null when there is none. */
  async localFile(file: string): Promise<string | null> {
    const full = path.join(AI_MEDIA_DIR, file);
    if (await fs.stat(full).catch(() => null)) return full;
    if (!this.storage?.isRemote) return null;
    const data = await this.storage.getFile(`${AI_MEDIA_PREFIX}${file}`).catch(() => null);
    if (!data) return null;
    await fs.mkdir(AI_MEDIA_DIR, { recursive: true });
    await fs.writeFile(full, data);
    return full;
  }

  /**
   * This disk is wiped by a redeploy on some hosts, and a post may be scheduled for next week.
   * shortcut: copies in S3 are never deleted; set a lifecycle rule on media/social-ai/ if they add up.
   */
  private async keep(file: string): Promise<void> {
    if (this.storage?.isRemote)
      await this.storage.putFileFrom(`${AI_MEDIA_PREFIX}${file}`, path.join(AI_MEDIA_DIR, file));
  }

  async caption(
    platform: SocialPlatform,
    topic: string,
    language = 'English',
  ): Promise<{ text: string; provider: string }> {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: [
          `You write social media posts for a small business. Write in ${language}${language === 'English' ? '' : ' script'}.`,
          'Never invent prices, discounts, guarantees, statistics or contact details. No fake urgency.',
          UNTRUSTED_RULE,
        ].join('\n'),
      },
      {
        role: 'user',
        content: `Write ${CAPTION_SHAPE[platform]} about:\n${fence(topic, 'owner-topic')}\nReturn ONLY the post text.`,
      },
    ];
    const groq = {
      name: 'Groq',
      ready: () => true,
      run: async () => (await this.ai.complete(messages, { maxTokens: 700, temperature: 0.8 })).content,
    };
    const { value, provider } = await firstWorking('caption', [groq, ...textProviders(messages)], m =>
      this.logger.warn(m),
    );
    return { text: value.trim().slice(0, 2200), provider }; // Instagram's caption limit, the tightest of the media platforms
  }

  /** AI image as a public URL: the provider's own (Pollinations) or ours for providers that return bytes. */
  async image(
    prompt: string,
    shape: ImageShape = 'square',
    origin = '',
    only?: ImageProviderChoice,
  ): Promise<{ url: string; provider: string }> {
    const [width, height] = IMAGE_SIZE[shape];
    const { value, provider } = await this.renderImage(prompt, width, height, only);
    if (value.url) return { url: value.url, provider };
    const ext = value.mimetype === 'image/png' ? 'png' : value.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const file = `${randomUUID()}.${ext}`;
    await this.saveMedia(file, value.data);
    await this.keep(file);
    return { url: this.mediaUrl(file, origin), provider };
  }

  /** Which image providers have their keys on this server, in the order Auto tries them. */
  imageProviderStatus(): Array<{ name: ImageProviderChoice; ready: boolean }> {
    const all = imageProviders('', 16, 16);
    return IMAGE_PROVIDER_CHOICES.map(name => ({ name, ready: all.some(p => p.name === name && p.ready()) }));
  }

  /** Auto tries every provider in order; a chosen one runs alone so the person sees its own result. */
  private renderImage(prompt: string, width: number, height: number, only?: ImageProviderChoice) {
    let providers = imageProviders(prompt, width, height);
    if (only) {
      providers = providers.filter(p => p.name.startsWith(only));
      if (!providers.some(p => p.ready()))
        throw new BadRequestException(`${only} is not set up on this server. Add its key to .env, or pick Auto.`);
    }
    return firstWorking<GeneratedImage>('image', providers, m => this.logger.warn(m));
  }

  /** Hosts an image we made (e.g. a brand creative) at a public URL Meta can fetch. */
  async hostImage(data: Buffer, ext: 'png' | 'jpg', origin = ''): Promise<string> {
    const file = `${randomUUID()}.${ext}`;
    await this.saveMedia(file, data);
    await this.keep(file);
    return this.mediaUrl(file, origin);
  }

  private mediaUrl(file: string, origin: string): string {
    const base = ((process.env.BASE_URL || '').trim() || origin).replace(/\/+$/, '');
    if (!base) throw new BadRequestException('Set BASE_URL on the server so AI media gets a public link.');
    return `${base}/api/social-automation/webhook/ai-media/${file}`;
  }

  private async saveMedia(file: string, data: Buffer): Promise<void> {
    await fs.mkdir(AI_MEDIA_DIR, { recursive: true });
    await this.pruneOldMedia();
    await fs.writeFile(path.join(AI_MEDIA_DIR, file), data);
  }

  /**
   * Real AI video on fal.ai when FAL_KEY is set (1 to 5 minutes; the dashboard polls videoStatus). Without a key,
   * or when fal refuses or fails the job, the free animated-image video is made instead.
   */
  async startVideo(prompt: string, aspectRatio: AspectRatio = '9:16', origin = ''): Promise<{ requestId: string }> {
    this.mediaUrl('x', origin); // fail now, not after the render, when there is no address to serve from
    if (!process.env.FAL_KEY?.trim()) return this.startFreeVideo(prompt, aspectRatio, origin);
    try {
      const requestId = await this.startFalVideo(prompt, aspectRatio);
      this.falJobs.set(requestId, { prompt, aspectRatio, origin });
      return { requestId };
    } catch (err) {
      this.logger.warn(`fal.ai video failed, making the free video instead: ${(err as Error).message}`);
      return this.startFreeVideo(prompt, aspectRatio, origin);
    }
  }

  private async startFalVideo(prompt: string, aspectRatio: AspectRatio): Promise<string> {
    const res = await fetch(`https://queue.fal.run/${this.videoModel()}`, {
      method: 'POST',
      headers: { Authorization: `Key ${this.falKey()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: prompt.trim(), aspect_ratio: aspectRatio }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as { request_id?: string; detail?: unknown };
    if (!res.ok || !data.request_id) {
      throw new ServiceUnavailableException(
        `Video generator refused the job (HTTP ${res.status}): ${JSON.stringify(data.detail ?? data)}`,
      );
    }
    return data.request_id;
  }

  async videoStatus(
    requestId: string,
  ): Promise<{ status: 'pending' | 'done' | 'failed'; url?: string; error?: string }> {
    if (!/^[\w-]{8,64}$/.test(requestId)) throw new BadRequestException('Bad video job id');
    const free = this.freeJobs.get(requestId);
    if (free) return free;
    if (requestId.startsWith('free-')) {
      return { status: 'failed', error: 'Video job not found (the server restarted?). Try again.' };
    }
    const fal = await this.falStatus(requestId);
    const job = this.falJobs.get(requestId);
    if (fal.status !== 'failed' || !job) return fal;
    this.logger.warn(`fal.ai video ${requestId} failed (${fal.error}); making the free video instead`);
    this.falJobs.delete(requestId);
    this.startFreeVideo(job.prompt, job.aspectRatio, job.origin, requestId);
    return { status: 'pending' };
  }

  private async falStatus(requestId: string): Promise<VideoJob> {
    // fal's queue status lives under the app id (owner/app), not the full model path.
    const base = `https://queue.fal.run/${this.videoModel().split('/').slice(0, 2).join('/')}/requests/${requestId}`;
    const headers = { Authorization: `Key ${this.falKey()}` };
    // No answer says nothing about the job: ask again on the next poll instead of dropping a paid video.
    const ask = async (url: string): Promise<Record<string, unknown> | null> => {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (!res || res.status === 429 || res.status >= 500) return null;
      return (await res.json().catch(() => null)) as Record<string, unknown> | null;
    };
    const st = (await ask(`${base}/status`)) as { status?: string } | null;
    if (!st) return { status: 'pending' };
    if (st.status === 'IN_QUEUE' || st.status === 'IN_PROGRESS') return { status: 'pending' };
    if (st.status !== 'COMPLETED') return { status: 'failed', error: `Unexpected job status: ${st.status ?? 'none'}` };
    const out = (await ask(base)) as { video?: { url?: string }; detail?: unknown } | null;
    if (!out) return { status: 'pending' };
    return out.video?.url
      ? { status: 'done', url: out.video.url }
      : { status: 'failed', error: `No video in the result: ${JSON.stringify(out.detail ?? out).slice(0, 300)}` };
  }

  /**
   * Free video, no API: an AI image animated with a slow zoom by ffmpeg, plus a silent AAC track
   * (Instagram rejects Reels with no audio stream). Saved to disk and served from our own public URL.
   */
  private startFreeVideo(
    prompt: string,
    aspectRatio: AspectRatio,
    origin: string,
    requestId = `free-${randomUUID()}`,
  ): { requestId: string } {
    this.freeJobs.set(requestId, { status: 'pending' });
    void this.renderFreeVideo(prompt, aspectRatio)
      .then(file => this.freeJobs.set(requestId, { status: 'done', url: this.mediaUrl(file, origin) }))
      .catch((err: Error) => {
        this.logger.warn(`Free AI video failed: ${err.message}`);
        this.freeJobs.set(requestId, { status: 'failed', error: err.message });
      });
    return { requestId };
  }

  private async renderFreeVideo(prompt: string, aspectRatio: AspectRatio): Promise<string> {
    const [w, h] = FREE_VIDEO_SIZE[aspectRatio];
    const { data } = (await this.renderImage(prompt, w, h)).value;
    const id = randomUUID();
    const image = path.join(AI_MEDIA_DIR, `${id}.src`);
    const file = `${id}.mp4`;
    await this.saveMedia(`${id}.src`, data);
    try {
      await run(
        process.env.FFMPEG_PATH || 'ffmpeg',
        freeVideoArgs(image, path.join(AI_MEDIA_DIR, file), w, h),
        300_000,
      );
    } finally {
      await fs.rm(image, { force: true });
    }
    await this.keep(file);
    return file;
  }

  private async pruneOldMedia(): Promise<void> {
    const cutoff = Date.now() - AI_MEDIA_KEEP_MS;
    for (const name of await fs.readdir(AI_MEDIA_DIR)) {
      const full = path.join(AI_MEDIA_DIR, name);
      const st = await fs.stat(full).catch(() => null);
      if (st && st.mtimeMs < cutoff) await fs.rm(full, { force: true });
    }
  }

  private falKey(): string {
    const key = process.env.FAL_KEY?.trim();
    if (!key)
      throw new BadRequestException(
        'AI video needs a fal.ai key: set FAL_KEY in the server .env (https://fal.ai/dashboard/keys).',
      );
    return key;
  }

  private videoModel(): string {
    return process.env.FAL_VIDEO_MODEL?.trim() || 'fal-ai/kling-video/v2.1/standard/text-to-video';
  }
}

/** ffmpeg arguments: one still image -> a slow centre zoom over FREE_VIDEO_SECONDS, H.264 + silent AAC, web-ready. */
export function freeVideoArgs(image: string, out: string, w: number, h: number): string[] {
  const fps = 30;
  const frames = FREE_VIDEO_SECONDS * fps;
  // Upscale 2x first: zoompan rounds to whole pixels, and zooming a small frame makes the picture jitter.
  const vf =
    `scale=${w * 2}:${h * 2},zoompan=z='min(zoom+0.0007,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'` +
    `:d=${frames}:s=${w}x${h}:fps=${fps},format=yuv420p`;
  return [
    '-y',
    '-i',
    image,
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=stereo',
    '-vf',
    vf,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-t',
    String(FREE_VIDEO_SECONDS),
    '-movflags',
    '+faststart',
    out,
  ];
}
