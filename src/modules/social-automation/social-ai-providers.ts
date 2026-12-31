import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Free AI providers, tried in order: when one is down, rate limited or out of quota, the next one runs.
 * Providers whose key is not in the env are skipped, so adding a free key just adds a fallback.
 */
export interface Provider<T> {
  name: string;
  ready: () => boolean;
  run: () => Promise<T>;
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type GeneratedImage = {
  data: Buffer;
  mimetype: string;
  /** set when the provider already hosts it */ url?: string;
};

const env = (name: string) => process.env[name]?.trim() || '';

export async function firstWorking<T>(
  what: string,
  providers: Provider<T>[],
  onFail: (msg: string) => void,
): Promise<{ value: T; provider: string }> {
  const errors: string[] = [];
  for (const p of providers) {
    if (!p.ready()) continue;
    try {
      return { value: await p.run(), provider: p.name };
    } catch (err) {
      const msg = `${p.name}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
      errors.push(msg);
      onFail(`${what} provider failed, trying the next one. ${msg}`);
    }
  }
  throw new ServiceUnavailableException(
    `Every ${what} provider failed (${errors.join(' | ') || 'none set up'}). ` +
      'Wait a minute, or add another free key from .env.example to the server.',
  );
}

async function openAiChat(url: string, key: string, model: string, messages: ChatMessage[]): Promise<string> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ model, messages, max_tokens: 900, temperature: 0.8 }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 160)}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
  // Reasoning models sometimes leak their thinking in <think> tags; the post is what follows.
  const text = (data.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!text) throw new Error('empty reply');
  return text;
}

/** OpenAI-compatible free tiers. Groq (the app's own key pool) goes first; it is added by the caller. */
export function textProviders(messages: ChatMessage[]): Provider<string>[] {
  const compat = (name: string, keyVar: string, url: string, modelVar: string, model: string): Provider<string> => ({
    name,
    ready: () => !!env(keyVar),
    run: () => openAiChat(url, env(keyVar), env(modelVar) || model, messages),
  });
  const pollinationsKey = env('POLLINATIONS_API_KEY');
  return [
    compat(
      'Gemini',
      'GEMINI_API_KEY',
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      'GEMINI_MODEL',
      'gemini-flash-latest',
    ),
    // Same free key, lighter model: often still answers when the main one is busy (HTTP 503 "high demand").
    compat(
      'Gemini Lite',
      'GEMINI_API_KEY',
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      'GEMINI_LITE_MODEL',
      'gemini-flash-lite-latest',
    ),
    compat(
      'OpenRouter',
      'OPENROUTER_API_KEY',
      'https://openrouter.ai/api/v1/chat/completions',
      'OPENROUTER_MODEL',
      'openrouter/free',
    ),
    compat(
      'Cerebras',
      'CEREBRAS_API_KEY',
      'https://api.cerebras.ai/v1/chat/completions',
      'CEREBRAS_MODEL',
      'gpt-oss-120b',
    ),
    compat(
      'Mistral',
      'MISTRAL_API_KEY',
      'https://api.mistral.ai/v1/chat/completions',
      'MISTRAL_MODEL',
      'mistral-small-latest',
    ),
    {
      name: 'Pollinations',
      ready: () => true, // works with no key (rate limited per IP)
      run: () =>
        pollinationsKey
          ? openAiChat('https://gen.pollinations.ai/v1/chat/completions', pollinationsKey, 'openai', messages)
          : openAiChat('https://text.pollinations.ai/openai', '', 'openai', messages),
    },
  ];
}

class RateLimited extends Error {
  constructor(readonly waitSeconds: number) {
    super(`free limit reached, retry after ${waitSeconds}s`);
  }
}

/** Pollinations image: hosted at a deterministic URL; fetching it renders and caches it. */
async function pollinationsImage(prompt: string, width: number, height: number): Promise<GeneratedImage> {
  const seed = Math.floor(Math.random() * 1_000_000_000);
  const url =
    `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.trim())}` +
    `?width=${width}&height=${height}&seed=${seed}&nologo=true&model=flux`;
  const key = env('POLLINATIONS_API_KEY'); // a free key lifts the keyless limit of 1 image per 45 s per IP
  const res = await fetch(url, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    signal: AbortSignal.timeout(120_000),
  });
  const type = res.headers.get('content-type') ?? '';
  if (res.ok && type.startsWith('image/')) return { url, data: Buffer.from(await res.arrayBuffer()), mimetype: type };
  const body = await res.text().catch(() => '');
  const wait = Number(/retry after (\d+)\s*s/i.exec(body)?.[1]);
  // 402 = keyless per-IP limit, 503 = shared pool busy; both say how long to wait.
  if ((res.status === 402 || res.status === 503) && wait > 0) throw new RateLimited(wait);
  throw new Error(`HTTP ${res.status} ${body.slice(0, 160)}`);
}

/** Workers AI image models share the free 10,000 Neurons a day and answer with a base64 image. */
async function cloudflareImage(model: string, body: string | FormData): Promise<GeneratedImage> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env('CLOUDFLARE_ACCOUNT_ID'))}/ai/run/${model}`,
    {
      method: 'POST',
      // FormData sets its own multipart Content-Type with the boundary.
      headers: {
        Authorization: `Bearer ${env('CLOUDFLARE_API_TOKEN')}`,
        ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      },
      body,
      signal: AbortSignal.timeout(120_000),
    },
  );
  const data = (await res.json().catch(() => ({}))) as { result?: { image?: string }; errors?: unknown };
  if (!res.ok || !data.result?.image)
    throw new Error(`HTTP ${res.status} ${JSON.stringify(data.errors ?? '').slice(0, 160)}`);
  const bytes = Buffer.from(data.result.image, 'base64');
  return { data: bytes, mimetype: bytes[0] === 0x89 ? 'image/png' : 'image/jpeg' };
}

/** FLUX.2 klein 4B: better pictures than schnell at the asked size (~100 Neurons a square image). */
function cloudflareKlein(prompt: string, width: number, height: number): Promise<GeneratedImage> {
  const form = new FormData();
  form.append('prompt', prompt.trim());
  // The model wants sides in multiples of 16; 1080 becomes 1072.
  form.append('width', String(width - (width % 16)));
  form.append('height', String(height - (height % 16)));
  return cloudflareImage('@cf/black-forest-labs/flux-2-klein-4b', form);
}

async function huggingFaceImage(prompt: string, width: number, height: number): Promise<GeneratedImage> {
  const model = env('HF_IMAGE_MODEL') || 'stabilityai/stable-diffusion-3-medium-diffusers'; // FLUX.1-schnell left hf-inference
  const res = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('HF_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ inputs: prompt.trim(), parameters: { width, height } }),
    signal: AbortSignal.timeout(120_000),
  });
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.startsWith('image/'))
    throw new Error(`HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 160)}`);
  return { data: Buffer.from(await res.arrayBuffer()), mimetype: type };
}

/** Image providers a person can pick; 'Pollinations' also covers its retry after the wait. */
export const IMAGE_PROVIDER_CHOICES = [
  'Cloudflare FLUX.2 klein',
  'Cloudflare FLUX.1 schnell',
  'Pollinations',
  'Hugging Face',
] as const;
export type ImageProviderChoice = (typeof IMAGE_PROVIDER_CHOICES)[number];

export function imageProviders(prompt: string, width: number, height: number): Provider<GeneratedImage>[] {
  let limitedFor = 0; // set when keyless Pollinations says "wait N seconds"
  const cloudflareReady = () => !!(env('CLOUDFLARE_ACCOUNT_ID') && env('CLOUDFLARE_API_TOKEN'));
  return [
    // Cloudflare first when set up: free daily quota, steady quality. Klein looks better; schnell costs half.
    { name: 'Cloudflare FLUX.2 klein', ready: cloudflareReady, run: () => cloudflareKlein(prompt, width, height) },
    {
      name: 'Cloudflare FLUX.1 schnell',
      ready: cloudflareReady,
      run: () =>
        cloudflareImage('@cf/black-forest-labs/flux-1-schnell', JSON.stringify({ prompt: prompt.trim(), steps: 4 })),
    },
    {
      name: 'Pollinations',
      ready: () => true,
      run: () =>
        pollinationsImage(prompt, width, height).catch(err => {
          if (err instanceof RateLimited) limitedFor = err.waitSeconds;
          throw err;
        }),
    },
    { name: 'Hugging Face', ready: () => !!env('HF_TOKEN'), run: () => huggingFaceImage(prompt, width, height) },
    {
      // Last resort: everything else failed and Pollinations only asked us to wait a little.
      name: 'Pollinations (after waiting)',
      ready: () => limitedFor > 0 && limitedFor <= 60,
      run: async () => {
        await new Promise(r => setTimeout(r, (limitedFor + 1) * 1000));
        return pollinationsImage(prompt, width, height);
      },
    },
  ];
}
