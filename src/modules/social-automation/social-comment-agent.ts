/**
 * Comment agent rules, kept pure so each is tested directly: what kind of comment it is, and the per-account
 * settings (reply mode, knowledge base, lead replies). English, Hindi and Gujarati, also in Latin letters.
 */
import { needsHuman } from './social-safety.service';

export type CommentCategory = 'abusive' | 'spam' | 'complaint' | 'lead' | 'question' | 'compliment' | 'other';

const ABUSIVE =
  /\b(fuck\w*|f\*+k|bitch|bastard|asshole|idiot|stupid|moron|chutiy[ae]|chutia|bhen ?chod|madar ?chod|gandu|harami|kutt[ae]|kamina|bewak(oo|u)f)\b|हरामी|कमीना|चूतिया|ગધેડા|હરામી/iu;
const SPAM =
  /(https?:\/\/|www\.|bit\.ly|\b(follow (me|back)|check (out )?my (profile|page|bio)|dm (me )?for (promo|promotion|collab|shoutout)|promote (your|ur) (page|account)|earn \d+|work from home|crypto|bitcoin|forex|investment plan|click (the )?link|f4f|l4l|sub4sub)\b)/i;
const COMPLAINT =
  /\b(worst|bad (service|quality|experience)|not (received|delivered)|never (received|arrived|came)|late delivery|cheat(ed|er|ing)?|fraud|scam|refund|broken|damaged|disappointed|complain(t)?|kharab|bekar|bakwas|dhok[ho]a?)\b|ખરાબ|बकवास|धोखा|ખરાબ/iu;
const LEAD =
  /\b(price|prize|rate|cost|kitn[aei]|ketl[aui]|kimm?at|bhav|charges?|fees?|how much|order|buy|purchase|available|availability|in stock|stock|deliver(y)?|booking|book|interested|details|ship(ping)?|cod)\b|कितने|कीमत|दाम|કેટલા|કિંમત|ભાવ/iu;
const QUESTION = /\?|\b(how|what|where|when|which|why|can i|do you|is it|kya|kaise|kab|kahan|kem|shu|su|kyare|kyan)\b/i;
const COMPLIMENT =
  /\b(nice|wow|love(ly)?|awesome|amazing|beautiful|great|super(b)?|mast|jordar|saras|sundar|khub|badhiya|zabardast|congrats|congratulations)\b|👍|❤|😍|🔥|👏|💯|🙌|😘|🥰/iu;

/** What kind of comment this is; the first match wins, from most to least serious. */
export function classifyComment(text: string): CommentCategory {
  if (ABUSIVE.test(text)) return 'abusive';
  if (SPAM.test(text)) return 'spam';
  if (needsHuman(text) || COMPLAINT.test(text)) return 'complaint';
  if (LEAD.test(text)) return 'lead';
  if (QUESTION.test(text)) return 'question';
  if (COMPLIMENT.test(text)) return 'compliment';
  return 'other';
}

export interface AgentSettings {
  /** Instagram/Facebook: the comment agent handles comments instead of the auto-reply rules. */
  commentAgent?: boolean;
  /** auto: safe replies go out by themselves; approval (default): every reply waits for a person. */
  replyMode?: 'auto' | 'approval';
  /** The only facts the AI may use: products, prices, timings, policies, contact. */
  knowledgeBase?: string;
  /** Public reply to a price or order question. {username} is filled in. */
  leadReply?: string;
  /** The one private reply Meta allows per comment, inviting them to DM. */
  leadDm?: string;
  /** Hide spam and abusive comments (never deleted). Default on. */
  hideSpam?: boolean;
  /** Instagram/Facebook: the DM agent answers DMs from the knowledge base and collects lead details. */
  dmAgent?: boolean;
  /** Up to 4 questions shown before a customer's first message (Meta ice breakers). */
  iceBreakers?: string[];
  /** Optional Google Sheet (spreadsheet id) a row is added to for each lead with a phone number. */
  leadsSheetId?: string;
}

export const DEFAULT_LEAD_REPLY = 'Thanks {username}! We have sent you the details in DM 📩';
export const DEFAULT_LEAD_DM =
  'Hi {username}! Thanks for your interest. Tell us what you are looking for and a person from our team will reply here.';

export function readAgentSettings(raw: string | null | undefined): AgentSettings {
  try {
    const s = JSON.parse(raw || '{}') as AgentSettings;
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

export function cleanAgentSettings(input: AgentSettings): AgentSettings {
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  return {
    commentAgent: input.commentAgent === true,
    replyMode: input.replyMode === 'auto' ? 'auto' : 'approval',
    knowledgeBase: text(input.knowledgeBase, 8000),
    leadReply: text(input.leadReply, 300),
    leadDm: text(input.leadDm, 900),
    hideSpam: input.hideSpam !== false,
    dmAgent: input.dmAgent === true,
    iceBreakers: (Array.isArray(input.iceBreakers) ? input.iceBreakers : [])
      .map(q => (typeof q === 'string' ? q.trim().slice(0, 80) : ''))
      .filter(Boolean)
      .slice(0, 4),
    leadsSheetId: /^[\w-]{10,100}$/.test(input.leadsSheetId?.trim() ?? '') ? input.leadsSheetId!.trim() : undefined,
  };
}

/** Numbers the knowledge base allows, read with thousands separators removed ("1,500" is 1500). */
export const kbForNumberCheck = (kb: string): string => kb.replace(/(\d),(?=\d)/g, '$1');
