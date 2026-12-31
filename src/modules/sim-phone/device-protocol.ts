import { z } from 'zod';
import { SIM_CALL_OUTCOMES } from './entities/sim-call.entity';
import type { SimSlot } from './entities/sim-phone.entity';

/** The messages between the Android app and this server. Described for the app in docs/sim-phone-protocol.md. */
export const DEVICE_SOCKET_PATH = '/api/sim-phone/device';
export const PROTOCOL_VERSION = 1;

export const CALL_ACTIONS = ['answer', 'reject', 'end', 'hold', 'unhold', 'mute', 'unmute', 'dtmf', 'route'] as const;
export type CallAction = (typeof CALL_ACTIONS)[number];
export const AUDIO_ROUTES = ['earpiece', 'speaker', 'bluetooth', 'wired'] as const;
export type AudioRoute = (typeof AUDIO_ROUTES)[number];

const eventId = z.string().min(1).max(64);
const slot = z.number().int().min(0).max(3);

// Unknown extra fields are dropped, not refused, so a newer app can talk to an older server.
const hello = z.object({
  type: z.literal('hello'),
  appVersion: z.string().max(20),
  androidVersion: z.string().max(20),
  model: z.string().max(80),
  sims: z.array(z.object({ slot, label: z.string().max(40) })).max(4),
  /** The app is the phone's default dialer. */
  canControlCalls: z.boolean(),
  canSendSms: z.boolean(),
  /** The call sound helper runs on the phone, so Artha can talk on its calls. */
  canCarrySound: z.boolean().default(false),
  /** Calls still going on, or with events this server has not acknowledged. */
  openCalls: z.array(z.string().max(64)).max(10),
  /** The phone's clock right now, to correct the times it reports. */
  at: z.number(),
});

const call = z.object({
  type: z.literal('call'),
  eventId,
  deviceCallId: z.string().min(1).max(64),
  /** The `dial` that caused this call. */
  commandId: z.uuid().optional(),
  direction: z.enum(['in', 'out']),
  number: z.string().max(30),
  simSlot: slot.optional(),
  state: z.enum(['dialing', 'ringing', 'active', 'holding', 'ended']),
  at: z.number(),
  muted: z.boolean().optional(),
  route: z.enum(AUDIO_ROUTES).optional(),
  endReason: z.enum(['local', 'remote', 'missed', 'rejected', 'busy', 'canceled', 'error', 'unknown']).optional(),
});

const sms = z.object({
  type: z.literal('sms'),
  eventId,
  commandId: z.uuid(),
  state: z.enum(['sent', 'delivered', 'failed']),
  error: z.string().max(200).optional(),
});

/** The phone could not do a command. */
const refused = z.object({ type: z.literal('refused'), commandId: z.uuid(), error: z.string().max(200) });

/** The person on the phone starts an AI call with one of the agents that use this phone. */
const aiCall = z.object({
  type: z.literal('aiCall'),
  requestId: eventId,
  agentId: z.uuid(),
  number: z
    .string()
    .min(3)
    .max(20)
    .regex(/^\+?[0-9 ()-]+$/),
  name: z.string().max(120).optional(),
  /** Said first instead of the agent's greeting; the notice that an AI speaks is still added. */
  greeting: z.string().max(300).optional(),
  /** Notes for this one call, on top of the agent's script. */
  briefing: z.string().max(1000).optional(),
});

/** Part of the phone's own call history, oldest first. `id` is Android's row id, which only grows. */
const history = z.object({
  type: z.literal('history'),
  entries: z
    .array(
      z.object({
        id: z.string().regex(/^\d{1,19}$/),
        number: z.string().min(1).max(20),
        name: z.string().max(200).optional(),
        direction: z.enum(['in', 'out']),
        outcome: z.enum(SIM_CALL_OUTCOMES),
        at: z.number().int().positive(),
        seconds: z.number().int().min(0).max(86_400),
        slot: slot.optional(),
      }),
    )
    .min(1)
    .max(100),
});

/** The AI call tab asks for its list of AI calls, or for one call with its whole conversation. */
const aiCalls = z.object({ type: z.literal('aiCalls') });
const aiCallDetail = z.object({ type: z.literal('aiCallDetail'), id: z.uuid() });

/** A call is ringing or being dialled: what Artha knows of the last talk with this number. */
const brief = z.object({ type: z.literal('brief'), number: z.string().min(1).max(30) });

/** After a call a person talked on: how it went, in their words. Becomes a lead when it went well. */
const callNote = z.object({
  type: z.literal('callNote'),
  eventId,
  deviceCallId: z.string().min(1).max(64),
  reply: z.enum(['interested', 'callback', 'not_interested', 'wrong_number', 'do_not_call']),
  note: z.string().max(1000).optional(),
});

/** Call lists (plan 030): the phone asks for its lists, a page of one list, changes a person, or AI-calls a list. */
const LIST_STATUS = z.enum([
  'new',
  'calling',
  'no_answer',
  'interested',
  'callback',
  'not_interested',
  'wrong_number',
  'do_not_call',
]);
const lists = z.object({ type: z.literal('lists') });
const listContacts = z.object({
  type: z.literal('listContacts'),
  listId: z.uuid(),
  status: LIST_STATUS.optional(),
  page: z.number().int().min(1).max(1000),
});
const contactUpdate = z.object({
  type: z.literal('contactUpdate'),
  eventId,
  listId: z.uuid(),
  contactId: z.uuid(),
  status: LIST_STATUS.optional(),
  notes: z.string().max(1000).optional(),
});
const listCall = z.object({
  type: z.literal('listCall'),
  requestId: eventId,
  listId: z.uuid(),
  agentId: z.uuid(),
  consentConfirmed: z.literal(true),
  only: z.enum(['new', 'not_done']),
});

const deviceMessage = z.discriminatedUnion('type', [
  hello,
  call,
  sms,
  refused,
  aiCall,
  history,
  aiCalls,
  aiCallDetail,
  brief,
  callNote,
  lists,
  listContacts,
  contactUpdate,
  listCall,
]);
export type DeviceMessage = z.infer<typeof deviceMessage>;
export type DeviceHello = z.infer<typeof hello>;
export type DeviceCallEvent = z.infer<typeof call>;
export type DeviceSmsEvent = z.infer<typeof sms>;
export type DeviceRefusal = z.infer<typeof refused>;
export type DeviceAiCall = z.infer<typeof aiCall>;
export type DeviceHistory = z.infer<typeof history>;
export type DeviceCallNote = z.infer<typeof callNote>;
export type DeviceListContacts = z.infer<typeof listContacts>;
export type DeviceContactUpdate = z.infer<typeof contactUpdate>;
export type DeviceListCall = z.infer<typeof listCall>;
/** One AI call on this phone, as its list shows it. */
export type PhoneAiCall = {
  id: string;
  number: string;
  name: string | null;
  at: number;
  seconds: number;
  incoming: boolean;
  status: string;
  outcome: string | null;
  temperature: string | null;
  score: number | null;
  lead: boolean;
  summary: string | null;
  nextStep: string | null;
  need: string | null;
  callbackTime: string | null;
};
/** The last talk with a number, for the call screen. `lastBy`: the AI agent or the person on this phone. */
export type PhoneBrief = {
  name: string | null;
  temperature: string | null;
  score: number | null;
  lastAt: number;
  lastBy: 'ai' | 'you';
  /** The AI's summary, or what the person wrote after their call. */
  last: string | null;
  /** How the last talk went (an AI call outcome). */
  reply: string | null;
  /** What to talk about now; only when the last talk was an AI call. */
  nextStep: string | null;
  callbackTime: string | null;
  /** From a call list: the person's business and what it does. */
  company?: string | null;
  about?: string | null;
};
export type PhoneList = { id: string; name: string; total: number; counts: Record<string, number> };
export type PhoneListContact = {
  id: string;
  phone: string;
  name: string | null;
  company: string | null;
  about: string | null;
  status: string;
  score: number | null;
  temperature: string | null;
  lastSummary: string | null;
  nextStep: string | null;
  notes: string | null;
  lastCallAt: number | null;
};
export type PhoneAiTurn = { who: 'ai' | 'person'; text: string };
export type PhoneAgent = { id: string; name: string; language: string; greeting: string };

export type ServerMessage =
  | { type: 'ready'; v: number }
  | { type: 'unpaired' }
  /** `sound`: Artha talks on this call. Once it is answered, the app connects its sound to this path. */
  | { type: 'dial'; commandId: string; number: string; simSlot?: SimSlot['slot']; sound?: string }
  /** `sound` with 'answer': Artha answers the call and talks on it, like `sound` of 'dial'. */
  | { type: 'call-action'; commandId: string; deviceCallId: string; action: CallAction; value?: string; sound?: string }
  | { type: 'send-sms'; commandId: string; number: string; body: string; simSlot?: SimSlot['slot'] }
  | { type: 'ack'; eventId: string }
  /** What the key that paired this phone allows; sent after each hello. */
  | { type: 'access'; aiCalling: boolean }
  /** The agents that call from this phone. */
  | { type: 'agents'; agents: PhoneAgent[] }
  | { type: 'aiCallReply'; requestId: string; ok: boolean; callId?: string; error?: string }
  /** The history up to this row id is stored; the next part can come. */
  | { type: 'historyAck'; upTo: string }
  /** The newest AI calls of the agents that use this phone. */
  | { type: 'aiCalls'; calls: PhoneAiCall[] }
  | { type: 'aiCallDetail'; call: (PhoneAiCall & { turns: PhoneAiTurn[] }) | null; id: string }
  | { type: 'brief'; number: string; brief: PhoneBrief | null }
  | { type: 'lists'; lists: PhoneList[] }
  | { type: 'listContacts'; listId: string; page: number; total: number; contacts: PhoneListContact[] }
  | { type: 'listCallReply'; requestId: string; ok: boolean; queued?: number; skipped?: number; error?: string }
  | { type: 'invalid'; eventId?: string };

/** A checked message from a phone, or why it was refused: `eventId` when at least that could be read. */
export function parseDeviceMessage(text: string): { ok: DeviceMessage } | { ok: null; eventId?: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: null };
  }
  const parsed = deviceMessage.safeParse(raw);
  if (parsed.success) return { ok: parsed.data };
  const id = eventId.safeParse((raw as { eventId?: unknown } | null)?.eventId);
  return { ok: null, eventId: id.data };
}
