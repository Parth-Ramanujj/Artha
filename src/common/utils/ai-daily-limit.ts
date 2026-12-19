import { applyDecorators, CanActivate, ExecutionContext, HttpException, HttpStatus, UseGuards } from '@nestjs/common';

/** How often one business may use each kind of AI help in a day (UTC). `answer` is a live WhatsApp reply. */
export const AI_PER_DAY = { text: 100, image: 50, video: 10, voice: 200, chat: 500, answer: 500, test: 100 } as const;
/** AI answers one WhatsApp chat may get in an hour: two bots writing to each other would never stop. */
export const CHAT_ANSWERS_PER_HOUR = 30;
export type AiKind = keyof typeof AI_PER_DAY;

// shortcut: counted in memory, so a restart resets it and each server counts alone; move to the DB if that is abused.
let used = { day: '', counts: new Map<string, number>() };

/** Counts one use; false when today's are used up. All businesses share the server's AI keys. */
export function takeAiUse(businessId: string, kind: AiKind, now = new Date()): boolean {
  const day = now.toISOString().slice(0, 10);
  if (used.day !== day) used = { day, counts: new Map() };
  const key = `${kind}:${businessId}`;
  const count = used.counts.get(key) ?? 0;
  if (count >= AI_PER_DAY[kind]) return false;
  used.counts.set(key, count + 1);
  return true;
}

let answered = { hour: '', counts: new Map<string, number>() };

/** Counts one AI answer in a chat; false when the chat has had its answers for this hour. */
export function takeChatAnswer(chatKey: string, now = new Date()): boolean {
  const hour = now.toISOString().slice(0, 13);
  if (answered.hour !== hour) answered = { hour, counts: new Map() };
  const count = answered.counts.get(chatKey) ?? 0;
  if (count >= CHAT_ANSWERS_PER_HOUR) return false;
  answered.counts.set(chatKey, count + 1);
  return true;
}

/** Today's AI uses are used up: trying again cannot help, so a job must end with this message. */
export class AiLimitError extends Error {
  constructor(kind: AiKind) {
    super(
      `You have used all ${AI_PER_DAY[kind]} AI ${kind === 'text' ? 'texts' : `${kind}s`} for today. Try again tomorrow.`,
    );
  }
}

/** Holds customer keys on this route to the daily limit; the server's owner (a key without a business) has none. */
export function AiDailyLimit(kind: AiKind) {
  class AiDailyLimitGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
      const { apiKey } = context.switchToHttp().getRequest<{ apiKey?: { businessId?: string | null } }>();
      if (!apiKey?.businessId || takeAiUse(apiKey.businessId, kind)) return true;
      throw new HttpException(new AiLimitError(kind).message, HttpStatus.TOO_MANY_REQUESTS);
    }
  }
  return applyDecorators(UseGuards(AiDailyLimitGuard));
}
