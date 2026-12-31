/** Replies are matched to this exact text: after a change, replies to questions sent before it no longer count. */
export const RATING_QUESTION = [
  '⭐ *How was your experience?*',
  '',
  'Please rate your consultation:',
  '1️⃣ - Poor',
  '2️⃣ - Below Average',
  '3️⃣ - Average',
  '4️⃣ - Good',
  '5️⃣ - Excellent',
  '',
  'Reply with a number (1-5) and optionally add your feedback after it.',
  'Example: "5 Great service!"',
].join('\n');

export const RATING_REPLY_DAYS = 7;

/** "5", "5️⃣", "5/5" or "5 Great service!"; not "10", "4.5" or "1-2 days". */
const RATING = /^([1-5])\uFE0F?\u20E3?(?:\s*\/\s*5)?(?:[\s,.:;!\u2013-]+([^\s\d,.:;!\u2013-][\s\S]*)?)?$/u;

export function parseRating(text: string | null | undefined): { rating: number; comment: string | null } | null {
  const match = RATING.exec((text ?? '').trim());
  return match && { rating: Number(match[1]), comment: match[2]?.slice(0, 2000) ?? null };
}
