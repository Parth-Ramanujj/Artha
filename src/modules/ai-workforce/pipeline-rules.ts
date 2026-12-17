/**
 * Pure rules of the lead pipeline ("autopilot"): how the hired agents hand one lead to each other, how
 * a lead is rated, and when its next touch is due. No I/O, so every rule is unit-tested.
 *
 * One channel at a time: WhatsApp first, a call when WhatsApp stays silent, then email. A lead that
 * replied is followed up until it says no.
 */
import type { ConversationStage, ProspectStatus, ThreadEntry } from '../sales-agent/entities/sales-agent.entity';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type Temperature = 'hot' | 'warm' | 'cold';
export type LeadStage = 'found' | 'contacted' | 'called' | 'engaged' | 'qualified' | 'stopped';

export interface PipelineSettings {
  enabled: boolean;
  /** What to look for and where: one pair a day, in rotation. */
  queries: string[];
  locations: string[];
  leadsPerDay: number;
  /** Hours of WhatsApp silence before the calling agent rings; 0 = never call. */
  callAfterHours: number;
  maxCallsPerDay: number;
  /** Days of silence after the last WhatsApp message before email takes over; 0 = never. */
  emailAfterDays: number;
  /** Days between follow-ups to a lead that replied and then went quiet. */
  followUpDays: { hot: number; warm: number };
  maxFollowUps: number;
  /** Autopilot agents the owner switched off one by one; the others keep working. */
  paused: PausableAgent[];
  /** Bookkeeping written by the engine, never by a caller. */
  lastDiscoveryDay: string;
  lastRunAt: string;
  /** Steps that failed on their last try, shown to the owner until they work again. */
  problems: Problems;
}

/** Autopilot steps that report a failure to the owner; `engine` is the whole pass. */
export const PIPELINE_STEPS = ['search', 'closing', 'calling', 'email', 'followUps', 'crm', 'engine'] as const;
export type PipelineStep = (typeof PIPELINE_STEPS)[number];
export type Problems = Partial<Record<PipelineStep, { text: string; since: string }>>;

/** Agents switched in the autopilot itself; WhatsApp and email are switched on their own channel. */
export const PAUSABLE = ['sales', 'calling', 'crm'] as const;
export type PausableAgent = (typeof PAUSABLE)[number];

export const DEFAULT_PIPELINE: PipelineSettings = {
  enabled: false,
  queries: [],
  locations: [],
  leadsPerDay: 25,
  callAfterHours: 24,
  maxCallsPerDay: 20,
  emailAfterDays: 2,
  followUpDays: { hot: 1, warm: 3 },
  maxFollowUps: 3,
  paused: [],
  lastDiscoveryDay: '',
  lastRunAt: '',
  problems: {},
};

const int = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return v !== null && v !== '' && Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : fallback;
};
const texts = (v: unknown, fallback: string[]) =>
  Array.isArray(v)
    ? [...new Set(v.map(x => (typeof x === 'string' ? x.trim().slice(0, 100) : '')).filter(Boolean))].slice(0, 20)
    : fallback;
const pausedOf = (v: unknown, fallback: PausableAgent[]) =>
  Array.isArray(v) ? PAUSABLE.filter(a => v.includes(a)) : fallback;
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const problemsOf = (v: unknown): Problems => {
  const out: Problems = {};
  for (const step of PIPELINE_STEPS) {
    const p = obj(obj(v)[step]);
    if (typeof p.text === 'string' && p.text) {
      out[step] = { text: p.text.slice(0, 200), since: typeof p.since === 'string' ? p.since.slice(0, 30) : '' };
    }
  }
  return out;
};

/**
 * Problems after a pass: a step that failed is listed (since its first failure in a row), a step that
 * worked is cleared, and a step that did not run this pass keeps what it had.
 */
export function nextProblems(saved: Problems, outcome: Partial<Record<PipelineStep, string | null>>, now: Date) {
  const out: Problems = { ...saved };
  for (const step of PIPELINE_STEPS) {
    const text = outcome[step];
    if (text === null) delete out[step];
    else if (text) out[step] = { text, since: saved[step]?.since || now.toISOString() };
  }
  return out;
}

/** Stored or submitted settings → valid settings. Anything missing or out of range keeps `current`. */
export function cleanPipeline(input: unknown, current?: unknown): PipelineSettings {
  const saved = obj(current);
  const savedDays = obj(saved.followUpDays);
  const cur: PipelineSettings = {
    enabled: saved.enabled === true,
    queries: texts(saved.queries, []),
    locations: texts(saved.locations, []),
    leadsPerDay: int(saved.leadsPerDay, 1, 500, DEFAULT_PIPELINE.leadsPerDay),
    callAfterHours: int(saved.callAfterHours, 0, 720, DEFAULT_PIPELINE.callAfterHours),
    maxCallsPerDay: int(saved.maxCallsPerDay, 0, 500, DEFAULT_PIPELINE.maxCallsPerDay),
    emailAfterDays: int(saved.emailAfterDays, 0, 60, DEFAULT_PIPELINE.emailAfterDays),
    followUpDays: {
      hot: int(savedDays.hot, 1, 30, DEFAULT_PIPELINE.followUpDays.hot),
      warm: int(savedDays.warm, 1, 60, DEFAULT_PIPELINE.followUpDays.warm),
    },
    maxFollowUps: int(saved.maxFollowUps, 0, 10, DEFAULT_PIPELINE.maxFollowUps),
    paused: pausedOf(saved.paused, []),
    lastDiscoveryDay: typeof saved.lastDiscoveryDay === 'string' ? saved.lastDiscoveryDay.slice(0, 10) : '',
    lastRunAt: typeof saved.lastRunAt === 'string' ? saved.lastRunAt.slice(0, 30) : '',
    problems: problemsOf(saved.problems),
  };
  const raw = obj(input);
  const days = obj(raw.followUpDays);
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : cur.enabled,
    queries: texts(raw.queries, cur.queries),
    locations: texts(raw.locations, cur.locations),
    leadsPerDay: int(raw.leadsPerDay, 1, 500, cur.leadsPerDay),
    callAfterHours: int(raw.callAfterHours, 0, 720, cur.callAfterHours),
    maxCallsPerDay: int(raw.maxCallsPerDay, 0, 500, cur.maxCallsPerDay),
    emailAfterDays: int(raw.emailAfterDays, 0, 60, cur.emailAfterDays),
    followUpDays: {
      hot: int(days.hot, 1, 30, cur.followUpDays.hot),
      warm: int(days.warm, 1, 60, cur.followUpDays.warm),
    },
    maxFollowUps: int(raw.maxFollowUps, 0, 10, cur.maxFollowUps),
    paused: pausedOf(raw.paused, cur.paused),
    lastDiscoveryDay: cur.lastDiscoveryDay,
    lastRunAt: cur.lastRunAt,
    problems: cur.problems,
  };
}

/** Calendar day (YYYY-MM-DD) of `at` in `timezone`; UTC when the zone name is unknown. */
export function localDay(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'UTC' }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** The midnight that started the current day in `timezone` (off by the shift on a clock-change day). */
export function localDayStart(at: Date, timezone: string): Date {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
    const get = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0);
    const sinceMidnight = (get('hour') * 3600 + get('minute') * 60 + get('second')) * 1000 + at.getMilliseconds();
    return new Date(at.getTime() - sinceMidnight);
  } catch {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  }
}

/** The search to run today, or null when today's is done or nothing is set up. */
export function discoveryFor(
  settings: PipelineSettings,
  now: Date,
  timezone: string,
): { query: string; location: string; day: string } | null {
  const day = localDay(now, timezone);
  if (!settings.enabled || !settings.queries.length || settings.lastDiscoveryDay === day) return null;
  // Every "what" in every "where" before any pair repeats.
  const places = Math.max(settings.locations.length, 1);
  const turn = Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS) % (settings.queries.length * places);
  return {
    query: settings.queries[turn % settings.queries.length],
    location: settings.locations[Math.floor(turn / settings.queries.length)] ?? '',
    day,
  };
}

export interface LeadSignals {
  status: ProspectStatus;
  /** The sales conversation, when one exists. */
  intent: string;
  stage: ConversationStage | '';
  /** The latest AI call to this number, when one exists. */
  callOutcome: string | null;
  callTemperature: string | null;
  hasCall: boolean;
}

/** A call that ended in a refusal ends the lead on every channel. */
export const CALL_REFUSALS = new Set(['not_interested', 'do_not_call']);
const HOT_STAGES = new Set<string>(['presenting', 'negotiating', 'closing', 'closed_won']);

/** The lead said no (in writing or on a call): nothing more is ever sent. */
export function isStopped(s: LeadSignals): boolean {
  return (
    s.status === 'lost' ||
    s.status === 'opted_out' ||
    s.stage === 'closed_lost' ||
    CALL_REFUSALS.has(s.callOutcome ?? '')
  );
}

/** HOT: said they are interested, or talks price or a meeting. WARM: answered at all. COLD: silent. */
export function temperatureOf(s: LeadSignals): Temperature {
  if (isStopped(s)) return 'cold';
  if (
    s.intent === 'interested' ||
    HOT_STAGES.has(s.stage) ||
    s.callOutcome === 'interested' ||
    s.callTemperature === 'hot'
  ) {
    return 'hot';
  }
  if (s.status === 'replied' || s.callOutcome === 'callback' || s.callTemperature === 'warm') return 'warm';
  return 'cold';
}

export function stageOf(s: LeadSignals): LeadStage {
  if (isStopped(s)) return 'stopped';
  if (temperatureOf(s) === 'hot') return 'qualified';
  if (s.status === 'replied') return 'engaged';
  if (s.hasCall) return 'called';
  return s.status === 'contacted' ? 'contacted' : 'found';
}

export interface LeadTiming {
  status: ProspectStatus;
  channel: string | null;
  phone: string;
  email: string;
  firstWhatsAppAt: Date | null;
  lastWhatsAppAt: Date | null;
  /** WhatsApp messages still waiting to go out. */
  pendingWhatsApp: number;
  /** Messages on any channel still waiting to go out. */
  pending: number;
  hasCall: boolean;
  /** A call is queued or in progress. */
  callOpen: boolean;
  conversationStatus: string;
  thread: ThreadEntry[];
  /** The owner marked the linked deal won or lost: no outreach of ours fits any more. */
  dealClosed: boolean;
  /** When one of the owner's own follow-up rules last wrote to this chat. */
  lastRuleNudgeAt: Date | null;
}

/** When the calling agent should ring: WhatsApp went out, nobody answered, and no call was made yet. */
export function callAt(l: LeadTiming, settings: PipelineSettings): Date | null {
  if (
    settings.callAfterHours <= 0 ||
    l.status !== 'contacted' ||
    l.dealClosed ||
    !l.phone ||
    l.hasCall ||
    !l.firstWhatsAppAt
  ) {
    return null;
  }
  return new Date(l.firstWhatsAppAt.getTime() + settings.callAfterHours * HOUR_MS);
}

/** When email takes over from WhatsApp: the WhatsApp sequence is finished and still unanswered. */
export function emailAt(l: LeadTiming, settings: PipelineSettings): Date | null {
  if (
    settings.emailAfterDays <= 0 ||
    l.status !== 'contacted' ||
    l.dealClosed ||
    l.channel !== 'whatsapp' ||
    !l.email ||
    l.pendingWhatsApp > 0 ||
    l.callOpen ||
    !l.lastWhatsAppAt
  ) {
    return null;
  }
  return new Date(l.lastWhatsAppAt.getTime() + settings.emailAfterDays * DAY_MS);
}

/**
 * When a lead that replied and went quiet gets its next follow-up. Only after our own last message:
 * while theirs is the last one, answering it is the reply handler's job. A nudge from a follow-up rule counts
 * as our last message too, so the lead does not get two reminders at once.
 */
export function followUpAt(l: LeadTiming, temperature: Temperature, settings: PipelineSettings): Date | null {
  if (l.status !== 'replied' || l.conversationStatus !== 'open' || l.pending > 0 || temperature === 'cold') {
    return null;
  }
  if (l.dealClosed) return null;
  let ours = 0;
  for (let i = l.thread.length - 1; i >= 0 && l.thread[i].from === 'agent'; i--) ours++;
  // The first of our trailing messages answered their reply; the rest were follow-ups.
  if (ours === 0 || ours - 1 >= settings.maxFollowUps) return null;
  const last = Math.max(Date.parse(l.thread[l.thread.length - 1].at), l.lastRuleNudgeAt?.getTime() ?? 0);
  return Number.isFinite(last) ? new Date(last + settings.followUpDays[temperature] * DAY_MS) : null;
}
