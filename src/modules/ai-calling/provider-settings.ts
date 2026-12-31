import { TELEPHONY_NAMES, TELEPHONY_PRIORITY, type TelephonyName } from './telephony-types';

/** Which engine handles each part of an AI call. Stored in the database, changed from the dashboard. */
export type SttProvider = 'sarvam' | 'deepgram' | 'chariot';
export type TtsProvider = 'sarvam' | 'elevenlabs' | 'chariot';
export type LlmProvider = 'groq' | 'openai-compatible';
export type TwilioCallMode = 'auto' | 'stream' | 'gather';
/** auto: the first phone company whose keys are all set, in the order of TELEPHONY_PRIORITY. */
export type TelephonyChoice = 'auto' | TelephonyName;
/** Exotel's Mumbai (India) and Singapore API clusters; an account lives in one of them. */
export const EXOTEL_API_HOSTS = ['api.in.exotel.com', 'api.exotel.com'] as const;

export interface ProviderConfig {
  /** If true, outer engine choices (STT, Voices, LLM) override individual agent settings for all calls. */
  overrideAgentSettings: boolean;
  /** Which phone company places calls. */
  telephony: TelephonyChoice;
  /** auto: Speech Gather on Twilio Trial accounts, Live Media Stream on Full accounts. */
  twilioMode: TwilioCallMode;
  exotelApiHost: (typeof EXOTEL_API_HOSTS)[number];
  stt: SttProvider;
  /** Text-to-speech engine per language. Sarvam is the proven default for Gujarati and Hindi. */
  ttsGujarati: TtsProvider;
  ttsHindi: TtsProvider;
  ttsEnglish: TtsProvider;
  /** Chosen Sarvam voice for Gujarati when Sarvam is used (defaults to pooja_gu_customer). */
  sarvamGujaratiVoice: string;
  /** Chosen Sarvam voice for Hindi when Sarvam is used (defaults to ritu_hi_customer_warm). */
  sarvamHindiVoice: string;
  elevenVoiceId: string;
  elevenModel: string;
  /** Telephony audio. ulaw_8000 is what Twilio plays; change only if the engine needs something else. */
  elevenOutputFormat: string;
  /** Chariot voice id, used wherever Chariot is chosen for text-to-speech. */
  chariotVoiceId: string;
  llm: LlmProvider;
  /** Groq model name when Groq is used (e.g. openai/gpt-oss-120b or openai/gpt-oss-20b). */
  groqModel: string;
  /** OpenAI-compatible chat endpoint base, e.g. https://api.openai.com/v1 */
  llmBaseUrl: string;
  llmModel: string;
}

/**
 * The voices and model every agent uses while the global override is on, whatever the agent itself says: a Sarvam
 * voice id, or the name of another speech engine. Empty while the override is off.
 */
export function agentOverrides(
  config: ProviderConfig,
): Partial<Record<'gujaratiVoice' | 'hindiVoice' | 'model', string>> {
  if (!config.overrideAgentSettings) return {};
  const set = {
    gujaratiVoice: config.ttsGujarati === 'sarvam' ? config.sarvamGujaratiVoice : config.ttsGujarati,
    hindiVoice: config.ttsHindi === 'sarvam' ? config.sarvamHindiVoice : config.ttsHindi,
    model: config.llm === 'openai-compatible' ? config.llmModel : config.groqModel,
  };
  return Object.fromEntries(Object.entries(set).filter(([, value]) => value));
}

export const DEFAULT_PROVIDERS: ProviderConfig = {
  overrideAgentSettings: true,
  telephony: 'auto',
  twilioMode: 'auto',
  exotelApiHost: 'api.in.exotel.com',
  stt: 'sarvam',
  ttsGujarati: 'sarvam',
  ttsHindi: 'sarvam',
  ttsEnglish: 'sarvam',
  sarvamGujaratiVoice: 'pooja_gu_customer',
  sarvamHindiVoice: 'ritu_hi_customer_warm',
  elevenVoiceId: '',
  elevenModel: 'eleven_turbo_v2_5',
  elevenOutputFormat: 'ulaw_8000',
  chariotVoiceId: '',
  llm: 'groq',
  groqModel: 'openai/gpt-oss-120b',
  llmBaseUrl: '',
  llmModel: '',
};

const RETIRED_GROQ_MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'];

/** Secrets are encrypted at rest and never returned by the API. */
export const SECRET_NAMES = [
  'SARVAM_API_KEY',
  'DEEPGRAM_API_KEY',
  'ELEVENLABS_API_KEY',
  'CHARIOT_API_KEY',
  'LLM_API_KEY',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_PHONE_NUMBER',
  'PLIVO_AUTH_ID',
  'PLIVO_AUTH_TOKEN',
  'PLIVO_PHONE_NUMBER',
  'EXOTEL_ACCOUNT_SID',
  'EXOTEL_API_KEY',
  'EXOTEL_API_TOKEN',
  'EXOTEL_CALLER_ID',
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** Environment fallback for each secret, so existing Render env vars keep working. */
/** Where the public address is kept in the settings table. */
export const PUBLIC_URL_SETTING = 'publicUrl';

export const SECRET_ENV = Object.fromEntries(SECRET_NAMES.map(n => [n, n])) as Record<SecretName, string>;

const ENUMS: Record<
  'telephony' | 'twilioMode' | 'exotelApiHost' | 'stt' | 'ttsGujarati' | 'ttsHindi' | 'ttsEnglish' | 'llm',
  readonly string[]
> = {
  telephony: ['auto', ...TELEPHONY_NAMES],
  twilioMode: ['auto', 'stream', 'gather'],
  exotelApiHost: EXOTEL_API_HOSTS,
  stt: ['sarvam', 'deepgram', 'chariot'],
  ttsGujarati: ['sarvam', 'elevenlabs', 'chariot'],
  ttsHindi: ['sarvam', 'elevenlabs', 'chariot'],
  ttsEnglish: ['sarvam', 'elevenlabs', 'chariot'],
  llm: ['groq', 'openai-compatible'],
};

/** Keeps only known fields with valid values; anything else falls back to the default. */
export function sanitizeProviders(input: Partial<Record<keyof ProviderConfig, unknown>>): ProviderConfig {
  const out: ProviderConfig = { ...DEFAULT_PROVIDERS };
  if (input.overrideAgentSettings !== undefined) {
    out.overrideAgentSettings =
      typeof input.overrideAgentSettings === 'boolean'
        ? input.overrideAgentSettings
        : input.overrideAgentSettings === 'true';
  }
  for (const key of Object.keys(DEFAULT_PROVIDERS) as (keyof ProviderConfig)[]) {
    if (key === 'overrideAgentSettings') continue;
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (key in ENUMS) {
      const allowed = ENUMS[key as keyof typeof ENUMS];
      if (typeof value === 'string' && allowed.includes(value))
        (out as unknown as Record<string, unknown>)[key] = value;
      continue;
    }
    if (typeof value === 'string') (out as unknown as Record<string, unknown>)[key] = value.trim().slice(0, 500);
  }
  if (!out.elevenOutputFormat) out.elevenOutputFormat = DEFAULT_PROVIDERS.elevenOutputFormat;
  if (!out.elevenModel || out.elevenModel === 'eleven_v4_turbo' || out.elevenModel === 'eleven_v3') {
    out.elevenModel = DEFAULT_PROVIDERS.elevenModel;
  }
  if (!out.sarvamGujaratiVoice) out.sarvamGujaratiVoice = DEFAULT_PROVIDERS.sarvamGujaratiVoice;
  if (!out.sarvamHindiVoice) out.sarvamHindiVoice = DEFAULT_PROVIDERS.sarvamHindiVoice;
  // Groq took these down (404 model_not_found); a setting saved before that must not break every call.
  if (!out.groqModel || RETIRED_GROQ_MODELS.includes(out.groqModel)) out.groqModel = DEFAULT_PROVIDERS.groqModel;
  return out;
}

/** Which engine speaks a given language. Unknown languages use Sarvam. */
export function ttsProviderFor(config: ProviderConfig, languageCode: string): TtsProvider {
  if (languageCode === 'gu-IN') return config.ttsGujarati;
  if (languageCode === 'hi-IN') return config.ttsHindi;
  if (languageCode.startsWith('en')) return config.ttsEnglish;
  return 'sarvam';
}

/** Whether the server environment holds a Groq key (GROQ_API_KEY or GROQ_API_KEY_<n>). Groq keys are env-only. */
export function hasGroqEnvKey(env: NodeJS.ProcessEnv = process.env): boolean {
  return Object.keys(env).some(k => /^GROQ_API_KEY(_\d+)?$/.test(k) && env[k]?.trim());
}

export type EngineStatus = 'ready' | 'fallback' | 'missing';

export interface EngineRow {
  /** The engine that will really run, e.g. 'Sarvam', 'Deepgram', 'Groq', 'Twilio speech recognition'. */
  engine: string;
  /** Extra detail shown after the engine (a voice id or model name); '' when none. */
  detail: string;
  /** global: the Engines tab decides; agent: each agent's Agent tab decides; line: the phone line setting. */
  source: 'global' | 'agent' | 'line';
  status: EngineStatus;
  /** One plain sentence when something is off, else ''. */
  note: string;
  /** The key the admin must add to fix it, when adding it would fix it. */
  fixKey?: SecretName;
}

export interface EffectiveEngines {
  overrideOn: boolean;
  telephony: EngineRow;
  stt: EngineRow;
  ttsGujarati: EngineRow;
  ttsHindi: EngineRow;
  ttsEnglish: EngineRow;
  llm: EngineRow;
}

export const TELEPHONY_KEYS: Record<TelephonyName, SecretName[]> = {
  twilio: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'],
  plivo: ['PLIVO_AUTH_ID', 'PLIVO_AUTH_TOKEN', 'PLIVO_PHONE_NUMBER'],
  exotel: ['EXOTEL_ACCOUNT_SID', 'EXOTEL_API_KEY', 'EXOTEL_API_TOKEN', 'EXOTEL_CALLER_ID'],
};
const COMPANY: Record<TelephonyName, string> = { twilio: 'Twilio', plivo: 'Plivo', exotel: 'Exotel' };
const ENGINE: Record<string, string> = {
  sarvam: 'Sarvam',
  deepgram: 'Deepgram',
  elevenlabs: 'ElevenLabs',
  chariot: 'Chariot',
  groq: 'Groq',
  'openai-compatible': 'Custom LLM',
};
const ENGINE_KEY: Record<string, SecretName> = {
  deepgram: 'DEEPGRAM_API_KEY',
  elevenlabs: 'ELEVENLABS_API_KEY',
  chariot: 'CHARIOT_API_KEY',
};

/**
 * What the next call really uses, for the dashboard. Keep in step with speechFactoryFor, llmEndpointOf
 * (speech-router.ts), telephonyCredentials (telephony.ts) and call-runner's start check.
 */
export function effectiveEngines(
  config: ProviderConfig,
  has: Record<SecretName, boolean>,
  groqEnv: boolean,
  twilioGather: boolean,
): EffectiveEngines {
  const overrideOn = config.overrideAgentSettings ?? true;
  const sarvam = has.SARVAM_API_KEY;
  const keysOf = (name: TelephonyName) => TELEPHONY_KEYS[name].every(k => has[k]);
  const active =
    config.telephony === 'auto'
      ? (TELEPHONY_PRIORITY.find(keysOf) ?? null)
      : keysOf(config.telephony)
        ? config.telephony
        : null;
  const telephony: EngineRow = active
    ? {
        engine: COMPANY[active],
        detail: [
          config.telephony === 'auto' ? 'chosen automatically' : '',
          active === 'twilio' ? (twilioGather ? 'Gather mode' : 'Stream mode') : '',
        ]
          .filter(Boolean)
          .join(' · '),
        source: 'line',
        status: 'ready',
        note: '',
      }
    : {
        engine: 'None',
        detail: '',
        source: 'line',
        status: 'missing',
        note:
          config.telephony === 'auto'
            ? 'No phone company has all its keys saved.'
            : `${COMPANY[config.telephony]} is chosen but some of its keys are missing.`,
        ...(config.telephony !== 'auto' && { fixKey: TELEPHONY_KEYS[config.telephony].find(k => !has[k]) }),
      };

  const sarvamRow = (source: EngineRow['source'], detail: string, note = ''): EngineRow =>
    sarvam
      ? { engine: 'Sarvam', detail, source, status: 'ready', note }
      : {
          engine: 'Sarvam',
          detail,
          source,
          status: 'missing',
          note: [note, 'Sarvam key missing: calls will fail to start.'].filter(Boolean).join(' '),
          fixKey: 'SARVAM_API_KEY',
        };
  const unusedNote = (chosen: string) =>
    chosen !== 'sarvam' && chosen !== 'groq' ? `${ENGINE[chosen]} is chosen but not used while Global is OFF.` : '';
  /** A chosen engine that cannot run: Sarvam steps in, or nothing does. */
  const fallback = (chosen: string, why: 'key' | 'voice', detail: string): EngineRow => {
    const name = ENGINE[chosen];
    if (!sarvam) {
      return {
        engine: 'Sarvam',
        detail,
        source: 'global',
        status: 'missing',
        note:
          why === 'key'
            ? `${name} key and Sarvam key both missing: calls will fail to start.`
            : `${name} voice id empty and Sarvam key missing: calls will fail to start.`,
        fixKey: why === 'key' ? ENGINE_KEY[chosen] : 'SARVAM_API_KEY',
      };
    }
    return {
      engine: 'Sarvam',
      detail,
      source: 'global',
      status: 'fallback',
      note:
        why === 'key'
          ? `${name} chosen, key missing: falls back to Sarvam.`
          : `${name} chosen, voice id empty: falls back to Sarvam.`,
      ...(why === 'key' && { fixKey: ENGINE_KEY[chosen] }),
    };
  };

  let stt: EngineRow;
  let tts: Record<'gu-IN' | 'hi-IN' | 'en-IN', EngineRow>;
  let llm: EngineRow;
  const sarvamVoice = { 'gu-IN': config.sarvamGujaratiVoice, 'hi-IN': config.sarvamHindiVoice, 'en-IN': '' };
  const langs = ['gu-IN', 'hi-IN', 'en-IN'] as const;

  if (!overrideOn) {
    stt = sarvamRow('agent', '', unusedNote(config.stt));
    tts = Object.fromEntries(
      langs.map(l => [
        l,
        sarvamRow('agent', l === 'en-IN' ? '' : "agent's voice", unusedNote(ttsProviderFor(config, l))),
      ]),
    ) as typeof tts;
    const note = unusedNote(config.llm);
    llm = groqEnv
      ? { engine: 'Groq', detail: "agent's model", source: 'agent', status: 'ready', note }
      : {
          engine: 'Groq',
          detail: "agent's model",
          source: 'agent',
          status: 'missing',
          note: [note, 'No GROQ_API_KEY in the server environment.'].filter(Boolean).join(' '),
        };
  } else {
    if (config.stt === 'sarvam') stt = sarvamRow('global', '');
    else if (has[ENGINE_KEY[config.stt]])
      stt = { engine: ENGINE[config.stt], detail: '', source: 'global', status: 'ready', note: '' };
    else stt = fallback(config.stt, 'key', '');

    tts = Object.fromEntries(
      langs.map(l => {
        const chosen = ttsProviderFor(config, l);
        if (chosen === 'sarvam') return [l, sarvamRow('global', sarvamVoice[l])];
        const voiceId = chosen === 'elevenlabs' ? config.elevenVoiceId : config.chariotVoiceId;
        if (!has[ENGINE_KEY[chosen]]) return [l, fallback(chosen, 'key', sarvamVoice[l])];
        if (!voiceId) return [l, fallback(chosen, 'voice', sarvamVoice[l])];
        return [l, { engine: ENGINE[chosen], detail: voiceId, source: 'global', status: 'ready', note: '' }];
      }),
    ) as typeof tts;

    if (config.llm === 'openai-compatible' && config.llmBaseUrl && has.LLM_API_KEY) {
      llm = {
        engine: 'Custom LLM',
        detail: config.llmModel || "agent's model",
        source: 'global',
        status: 'ready',
        note: '',
      };
    } else if (config.llm === 'openai-compatible') {
      llm = {
        engine: 'Groq',
        detail: config.groqModel,
        source: 'global',
        status: groqEnv ? 'fallback' : 'missing',
        note: groqEnv
          ? 'Custom LLM address or key missing: falls back to Groq.'
          : 'Custom LLM address or key missing, and no GROQ_API_KEY in the server environment.',
        ...(!has.LLM_API_KEY && { fixKey: 'LLM_API_KEY' }),
      };
    } else {
      llm = groqEnv
        ? { engine: 'Groq', detail: config.groqModel, source: 'global', status: 'ready', note: '' }
        : {
            engine: 'Groq',
            detail: config.groqModel,
            source: 'global',
            status: 'missing',
            note: 'No GROQ_API_KEY in the server environment.',
          };
    }
  }

  if (active === 'twilio' && twilioGather) {
    stt = {
      engine: 'Twilio speech recognition',
      detail: '',
      source: 'line',
      status: 'ready',
      note: 'Twilio Gather mode uses Twilio’s own speech recognition.',
    };
  }

  return {
    overrideOn,
    telephony,
    stt,
    ttsGujarati: tts['gu-IN'],
    ttsHindi: tts['hi-IN'],
    ttsEnglish: tts['en-IN'],
    llm,
  };
}
