import type { TranscriptTurn } from './entities/ai-call.entity';

const GU_CALL = '(?:ફોન|કોલ|કૉલ|call|phone)';
const HI_CALL = '(?:फोन|फ़ोन|कॉल|कोल|call|phone)';

/** "Do not call me" in the three languages, as people say it on the phone. */
const REFUSALS = [
  /\b(?:do not|don['’]?t|never|stop)\s+(?:ever\s+)?(?:call|phone)(?:ing)?\b/iu,
  /\b(?:remove|delete)\s+my\s+(?:number|name)\b|\btake\s+me\s+off\b/iu,
  new RegExp(`${GU_CALL}\\s*(?:ના|ન|નહીં|નહિ|નહી)\\s*કર(?:ો|શો|તા|વો|જો)(?!\\p{M})`, 'iu'),
  new RegExp(`${GU_CALL}\\s*કર(?:ો|શો|તા|વો|જો)\\s*(?:નહીં|નહિ|નહી|ના)(?!\\p{L})`, 'iu'),
  /નંબર\s*(?:કાઢી|ડિલીટ|હટાવી)/u,
  new RegExp(`${HI_CALL}\\s*(?:मत|ना|न|नहीं)\\s*(?:किया\\s*)?(?:करो|करें|करना|करिए|कीजिए|करिएगा|कीजिएगा)`, 'iu'),
  /नंबर\s*(?:हटा|डिलीट|निकाल)/u,
  /\b(?:call|phone)\s+(?:mat|na|nahi)\s+kar(?:o|na|sho|ta|jo)\b/iu,
];

/** "Not now": they may want the call at another time, so the summary decides. */
const ANOTHER_TIME =
  /\b(?:now|today|tomorrow|later|after|before|busy)\b|હમણાં|અત્યારે|આજે|કાલે|પછી|સાંજ|સવાર|अभी|आज|कल|बाद|शाम|सुबह/iu;

/** Said in the same breath, these mean never, whatever else the sentence says. */
const FOR_GOOD = /\b(?:again|ever|never|any\s?more)\b|ફરી|કદી|ક્યારેય|આજ\s*પછી|दोबारा|कभी|फिर|आज\s*के\s*बाद/iu;

/**
 * Whether the customer clearly asked not to be called. Works without any AI service, so an outage can never
 * lose an opt-out; anything less clear is left to the call summary.
 */
export function asksNotToBeCalled(transcript: TranscriptTurn[]): boolean {
  return transcript.some(
    turn =>
      turn.role === 'customer' &&
      turn.text
        .split(/[.,!?।]/)
        .some(part => REFUSALS.some(r => r.test(part)) && (FOR_GOOD.test(part) || !ANOTHER_TIME.test(turn.text))),
  );
}
