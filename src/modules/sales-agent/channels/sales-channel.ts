import { BadRequestException } from '@nestjs/common';
import type { SalesAgentConfig, SalesChannelName, SalesProspect } from '../entities/sales-agent.entity';

/** Injection token for the list of channels this build includes (email can be left out entirely). */
export const SALES_CHANNELS = Symbol('SALES_CHANNELS');

export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  /** Link that opts this person out; set on cold emails when the server has a public address. */
  unsubscribeUrl?: string;
  /** The lead's name, for a template's {{name}}. */
  name?: string;
  /** The first message of the sequence: the only one a template stands in for. */
  first?: boolean;
}

/** The person asked not to be messaged; thrown before anything goes out. */
export class OptedOutError extends BadRequestException {
  constructor() {
    super('This person asked not to be messaged');
  }
}

/** Refused before anything went out, so the message surely did not reach the person. */
export class NotSentError extends Error {}

export interface InboundReply {
  /** Phone digits / chat id (WhatsApp) or sender address (email). */
  from: string;
  text: string;
  subject?: string;
  ref: string;
  /** A person has to answer this one: it is recorded and stops the sequence, but the agent drafts nothing. */
  forPerson?: boolean;
}

/**
 * One way of reaching prospects. Each channel is self-contained so it can be switched off per business
 * (config) or removed from the build (SALES_AGENT_EMAIL_ENABLED=false) without touching the rest.
 */
export interface SalesChannel {
  readonly name: SalesChannelName;
  /** Enabled in config and has what it needs to send. */
  isReady(config: SalesAgentConfig): boolean;
  /** Whether a send can work right now; left out when the channel has no connection of its own to lose. */
  isConnected?(config: SalesAgentConfig): boolean;
  /** Where this prospect is reached on this channel, or null when they can't be. */
  recipientFor(prospect: SalesProspect): string | null;
  dailyCap(config: SalesAgentConfig): number;
  /** At most this many sends in any hour; 0 or left out: no hourly limit. */
  hourlyCap?(config: SalesAgentConfig): number;
  /** Text appended to cold (sequence step 1) messages so recipients know how to opt out. */
  footer(config: SalesAgentConfig, unsubscribeUrl: string): string | Promise<string>;
  /** Whether an answer sent to this channel's address reaches the agent; left out when it always does. */
  readsReplies?(config: SalesAgentConfig): Promise<boolean>;
  /** Whether replies could be read, also when the mailbox did not open yet. */
  mayReadReplies?(config: SalesAgentConfig): Promise<boolean>;
  /** `template`: what went out instead of the text. */
  send(config: SalesAgentConfig, msg: OutgoingMessage): Promise<{ messageId: string; template?: string }>;
  /** The template cold messages go out as instead of their text (WhatsApp's official API); null for the text. */
  firstTemplate?(config: SalesAgentConfig): string | null;
  /**
   * Pull-based channels (email) fetch replies received since `since` from senders `wanted` accepts, each
   * cycle; push-based ones (WhatsApp) leave this out. Must not change the mailbox (no marking as read).
   */
  pollReplies?(
    config: SalesAgentConfig,
    since: Date,
    wanted: (from: string) => Promise<boolean>,
  ): Promise<InboundReply[]>;
  /** Lets the rest of the app honour an opt-out (e.g. WhatsApp's DND tag that campaigns already skip). */
  onOptOut?(config: SalesAgentConfig, recipient: string): Promise<void>;
}
