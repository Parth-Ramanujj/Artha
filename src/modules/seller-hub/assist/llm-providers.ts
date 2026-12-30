import { parseJson } from '../../sales-agent/sales-rules';
import type { ChatMessage, Provider } from '../../social-automation/social-ai-providers';

const CLAUDE = 'claude-opus-5-6';
/** One answer, and all tries together: the browser is waiting. */
const ANSWER_MS = 60_000;
const TOTAL_MS = 95_000;

interface Service {
  name: string;
  /** Variables that hold a key; the first one is named when it is missing. */
  keys: string[];
  model: string;
  url: string;
}

const env = (name: string): string => process.env[name]?.trim() ?? '';

/** All but Anthropic speak OpenAI's chat format. Variables the rest of Artha already reads keep their names. */
const services = (): Map<string, Service> =>
  new Map(
    Object.entries({
      anthropic: {
        name: 'Anthropic',
        keys: ['ANTHROPIC_API_KEY'],
        model: 'ANTHROPIC_MODEL',
        url: 'https://api.anthropic.com/v1',
      },
      xai: { name: 'xAI', keys: ['XAI_API_KEY'], model: 'XAI_MODEL', url: 'https://api.x.ai/v1' },
      openai: { name: 'OpenAI', keys: ['OPENAI_API_KEY'], model: 'OPENAI_MODEL', url: 'https://api.openai.com/v1' },
      gemini: {
        name: 'Gemini',
        keys: ['GEMINI_API_KEY'],
        model: 'GEMINI_MODEL',
        url: 'https://generativelanguage.googleapis.com/v1beta/openai',
      },
      groq: {
        name: 'Groq',
        keys: ['GROQ_API_KEY', ...[1, 2, 3, 4, 5, 6].map(n => `GROQ_API_KEY_${n}`)],
        model: 'GROQ_DEFAULT_MODEL',
        url: 'https://api.groq.com/openai/v1',
      },
      openrouter: {
        name: 'OpenRouter',
        keys: ['OPENROUTER_API_KEY'],
        model: 'OPENROUTER_MODEL',
        url: 'https://openrouter.ai/api/v1',
      },
      deepseek: {
        name: 'DeepSeek',
        keys: ['DEEPSEEK_API_KEY'],
        model: 'DEEPSEEK_MODEL',
        url: 'https://api.deepseek.com/v1',
      },
      mistral: { name: 'Mistral', keys: ['MISTRAL_API_KEY'], model: 'MISTRAL_MODEL', url: 'https://api.mistral.ai/v1' },
      together: {
        name: 'Together',
        keys: ['TOGETHER_API_KEY'],
        model: 'TOGETHER_MODEL',
        url: 'https://api.together.xyz/v1',
      },
      custom: { name: 'Own AI server', keys: ['LLM_API_KEY'], model: 'LLM_MODEL', url: env('LLM_BASE_URL') },
      ollama: {
        name: 'Ollama',
        keys: [],
        model: 'OLLAMA_MODEL',
        url: env('OLLAMA_BASE_URL') || 'http://localhost:11434/v1',
      },
    }),
  );

/** The services to try, in order, and what is missing from the server's settings. */
function chosen(): { ready: Array<{ id: string; service: Service }>; problems: string[] } {
  const all = services();
  const named = env('LLM_PROVIDER')
    .toLowerCase()
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
  const ready: Array<{ id: string; service: Service }> = [];
  const problems: string[] = [];
  for (const id of named.length ? new Set(named) : all.keys()) {
    const service = all.get(id);
    if (!service) {
      problems.push(`LLM_PROVIDER has an unknown name. Use: ${[...all.keys()].join(', ')}.`);
      continue;
    }
    // Ollama has no key that shows it is wanted, so it runs only when it is named.
    const on = id === 'ollama' ? named.length > 0 : id === 'custom' ? !!service.url : service.keys.some(env);
    if (!on) {
      if (named.length) problems.push(`${service.name}: set ${id === 'custom' ? 'LLM_BASE_URL' : service.keys[0]}.`);
    } else if (id !== 'anthropic' && !env(service.model)) {
      problems.push(`${service.name}: set ${service.model} to the model to use.`);
    } else ready.push({ id, service });
  }
  return { ready, problems };
}

/** Names only, never a key or an address. `message` says what the owner of the server has to set. */
export function assistStatus(): { ready: boolean; providers: string[]; message: string | null } {
  const { ready, problems } = chosen();
  const missing = [...new Set(problems)].join(' ');
  const off = missing
    ? `AI drafts are off. Everything else works. ${missing}`
    : 'No AI key is set on this server, so AI drafts are off. Everything else works. Set ANTHROPIC_API_KEY, or another AI key from .env.example.';
  return {
    ready: ready.length > 0,
    providers: ready.map(r => r.service.name),
    message: ready.length ? missing || null : off,
  };
}

/** For firstWorking: `read` throws on an answer it cannot use, so the next provider is tried. */
export function draftProviders<T>(messages: ChatMessage[], schema: object, read: (text: string) => T): Provider<T>[] {
  const end = Date.now() + TOTAL_MS;
  return chosen().ready.flatMap(({ id, service }) => {
    const keys = service.keys.map(env).filter(Boolean);
    return (keys.length ? keys : ['']).map(key => ({
      name: service.name,
      ready: () => Date.now() < end,
      run: async () => {
        const signal = AbortSignal.timeout(Math.max(1, Math.min(ANSWER_MS, end - Date.now())));
        const ask = id === 'anthropic' ? askClaude : askCompatible;
        return read(await ask(service, key, messages, signal, schema));
      },
    }));
  });
}

/** Plain HTTP: the project does not have Anthropic's package. */
async function askClaude(
  service: Service,
  key: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  schema: object,
): Promise<string> {
  const model = env(service.model) || CLAUDE;
  const answer = await post<{ stop_reason?: string; content?: Array<{ type: string; text?: string }> }>(
    `${service.url}/messages`,
    {
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      ...(model === CLAUDE && { 'anthropic-beta': 'server-side-fallback-2026-07-01' }),
    },
    {
      model,
      max_tokens: 16_000,
      system: messages.flatMap(m => (m.role === 'system' ? m.content : [])).join('\n'),
      messages: messages.filter(m => m.role !== 'system'),
      output_config: { format: { type: 'json_schema', schema } },
      // Another Claude model answers when this one wrongly refuses; not every model takes this.
      ...(model === CLAUDE && { fallbacks: 'default' }),
    },
    key,
    signal,
  );
  if (answer.stop_reason !== 'end_turn') throw new Error(`stopped early (${answer.stop_reason ?? 'no reason'})`);
  return answer.content?.findLast(b => b.type === 'text')?.text ?? '';
}

async function askCompatible(
  service: Service,
  key: string,
  messages: ChatMessage[],
  signal: AbortSignal,
): Promise<string> {
  const base = service.url.replace(/\/+$/, '');
  const answer = await post<{ choices?: Array<{ message?: { content?: string | null } }> }>(
    base.endsWith('/chat/completions') ? base : `${base}/chat/completions`,
    key ? { Authorization: `Bearer ${key}` } : {},
    // No temperature or token limit: newer models refuse them, and Groq counts the limit against its free quota.
    { model: env(service.model), messages },
    key,
    signal,
  );
  // Reasoning models sometimes leak their thinking in <think> tags.
  return (answer.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '');
}

const REASONS: Record<number, string> = {
  401: 'the key was refused',
  402: 'the account has no credit',
  403: 'the key was refused',
  429: 'its limit is reached',
};

/** The errors go to the log and to the user: never the key, and never the address, which can hold a password. */
async function post<T>(
  url: string,
  headers: Record<string, string>,
  body: object,
  key: string,
  signal: AbortSignal,
): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
    text = await res.text();
  } catch {
    throw new Error(signal.aborted ? 'no answer in time' : 'could not be reached');
  }
  if (!res.ok) {
    const detail = key ? text.replaceAll(key, '***') : text;
    throw new Error(REASONS[res.status] ?? `HTTP ${res.status} ${detail.slice(0, 160)}`.trim());
  }
  const answer = parseJson<T>(text);
  if (!answer) throw new Error('its answer was not readable');
  return answer;
}
