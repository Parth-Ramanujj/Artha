import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { fence, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import type { SocialPlatform } from './entities/social-automation.entity';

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
  constructor(private readonly ai: AiService) {}

  async caption(platform: SocialPlatform, topic: string, language = 'English'): Promise<{ text: string }> {
    const { content } = await this.ai.complete(
      [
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
      ],
      { maxTokens: 700, temperature: 0.8 },
    );
    return { text: content.trim().slice(0, 2200) }; // Instagram's caption limit, the tightest of the media platforms
  }

  /**
   * Text-to-image via Pollinations (free, no key). The URL is deterministic per prompt+seed, so we fetch it once here:
   * that renders and caches the image, so Instagram's own fetch later is instant, and a failure shows up now, not at publish.
   */
  async image(prompt: string, shape: ImageShape = 'square'): Promise<{ url: string }> {
    const [width, height] = IMAGE_SIZE[shape];
    const seed = Math.floor(Math.random() * 1_000_000_000);
    const url =
      `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.trim())}` +
      `?width=${width}&height=${height}&seed=${seed}&nologo=true&model=flux`;
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    } catch {
      throw new ServiceUnavailableException('The image generator did not answer in time. Try again.');
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) {
      throw new ServiceUnavailableException(
        `The image generator failed (HTTP ${res.status}). Try again or change the prompt.`,
      );
    }
    await res.arrayBuffer(); // drain so the render completes and is cached
    return { url };
  }

  /** Starts a text-to-video job on fal.ai (needs FAL_KEY). Video takes 1 to 5 minutes, so the dashboard polls videoStatus. */
  async startVideo(prompt: string, aspectRatio: '16:9' | '9:16' | '1:1' = '9:16'): Promise<{ requestId: string }> {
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
    return { requestId: data.request_id };
  }

  async videoStatus(
    requestId: string,
  ): Promise<{ status: 'pending' | 'done' | 'failed'; url?: string; error?: string }> {
    if (!/^[\w-]{8,64}$/.test(requestId)) throw new BadRequestException('Bad video job id');
    // fal's queue status lives under the app id (owner/app), not the full model path.
    const base = `https://queue.fal.run/${this.videoModel().split('/').slice(0, 2).join('/')}/requests/${requestId}`;
    const headers = { Authorization: `Key ${this.falKey()}` };
    const st = (await fetch(`${base}/status`, { headers, signal: AbortSignal.timeout(20_000) })
      .then(r => r.json())
      .catch(() => ({}))) as { status?: string };
    if (st.status === 'IN_QUEUE' || st.status === 'IN_PROGRESS') return { status: 'pending' };
    if (st.status !== 'COMPLETED') return { status: 'failed', error: `Unexpected job status: ${st.status ?? 'none'}` };
    const out = (await fetch(base, { headers, signal: AbortSignal.timeout(20_000) })
      .then(r => r.json())
      .catch(() => ({}))) as { video?: { url?: string }; detail?: unknown };
    return out.video?.url
      ? { status: 'done', url: out.video.url }
      : { status: 'failed', error: `No video in the result: ${JSON.stringify(out.detail ?? out).slice(0, 300)}` };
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
