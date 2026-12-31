import { deflateRawSync } from 'zlib';
import { asksNotToBeCalled } from './opt-out';
import ExcelJS from 'exceljs';
import {
  fillTemplate,
  isBackchannel,
  parseAnalysis,
  pastCallNote,
  parseScriptDraft,
  scriptDraftPrompt,
  SentenceSplitter,
  speakable,
  systemPrompt,
  voiceStyle,
  DEFAULT_AGENT,
  STOCK_PHRASES,
  withNotice,
} from './call-brain';
import { AiCallOutcome } from './entities/ai-call.entity';
import { isValidTwilioSignature, streamTwiml, twilioSignature } from './twilio.client';
import { parseCsv } from '../../common/utils/csv';
import { contactsFromRows, listBriefing, parseContactsFile, toE164 } from './contacts';
import { CallTokens } from './transports';
import { permittedCallTime, withinCallingHours } from './dialer.service';

describe('call brain', () => {
  it('fills templates and drops an unknown name cleanly', () => {
    const v = { persona: 'Pooja', company: 'Artha' };
    expect(fillTemplate('નમસ્તે {name}, હું {persona} {company} માંથી.', { ...v, name: 'Ramesh' })).toBe(
      'નમસ્તે Ramesh, હું Pooja Artha માંથી.',
    );
    expect(fillTemplate('નમસ્તે {name}, હું {persona}.', { ...v, name: null })).toBe('નમસ્તે, હું Pooja.');
  });

  it('releases sentences as soon as they are complete', () => {
    const s = new SentenceSplitter();
    expect(s.push('જી, સરસ')).toEqual([]);
    expect(s.push('. તમારું નામ')).toEqual(['જી, સરસ.']);
    expect(s.push(' શું છે? હું')).toEqual(['તમારું નામ શું છે?']);
    expect(s.flush()).toBe('હું');
    expect(new SentenceSplitter().push('नमस्ते। आप कैसे हैं? ')).toEqual(['नमस्ते।', 'आप कैसे हैं?']);
  });

  it('breaks a long sentence at a comma so speech starts sooner', () => {
    const long = `${'શબ્દ '.repeat(12)}, ${'બીજો '.repeat(20)}`;
    const out = new SentenceSplitter().push(long);
    expect(out).toHaveLength(1);
    expect(out[0].endsWith(',')).toBe(true);
  });

  it('removes what a voice must not read', () => {
    expect(speakable('**જી** સરસ 😊 — ચાલો [[END_CALL]]')).toBe('જી સરસ, ચાલો');
    expect(speakable('[[TONE:Calm]] જી, બરાબર.')).toBe('જી, બરાબર.');
  });

  it('tells a listening "yes / hmm" apart from a real answer', () => {
    expect(isBackchannel('હા')).toBe(true);
    expect(isBackchannel('હમ્મ, ઓકે.')).toBe(true);
    expect(isBackchannel('हाँ जी')).toBe(true);
    expect(isBackchannel('ठीक है')).toBe(true);
    expect(isBackchannel('ના')).toBe(false);
    expect(isBackchannel('હા, પણ મારે ટર્મ પ્લાન જોઈએ છે')).toBe(false);
    expect(isBackchannel('')).toBe(false);
  });

  it('turns a tone into voice settings the engine accepts', () => {
    expect(voiceStyle('warm', 1)).toEqual({ pace: 1, temperature: 0.6 });
    expect(voiceStyle('calm', 1)).toEqual({ pace: 0.9, temperature: 0.45 });
    expect(voiceStyle('brisk', 1.9).pace).toBe(2);
    expect(voiceStyle('calm', 0.4).pace).toBe(0.5);
  });

  it('keeps the honesty and safety rules in every prompt', () => {
    const prompt = systemPrompt(DEFAULT_AGENT, 'Ramesh', 'gu-IN');
    expect(prompt).toContain('Never claim to be a human');
    expect(prompt).toContain('OTPs');
    expect(prompt).toContain('Gujarati script');
    expect(systemPrompt(DEFAULT_AGENT, null, 'hi-IN')).toContain('Devanagari');
  });

  it('reads the analysis JSON even with text around it', () => {
    const raw = `Here you go: {"summary":"Wants health cover for 4.","sentiment":"positive","outcome":"interested","isVerifiedLead":true,"temperature":"hot","extracted":{"name":"Ramesh","interest":"insurance","need":"family health","pincode":"380 015","city":"Ahmedabad","callbackTime":"tomorrow 5pm"}} thanks`;
    expect(parseAnalysis(raw, true)).toMatchObject({
      outcome: 'interested',
      isVerifiedLead: true,
      temperature: 'hot',
      extracted: { name: 'Ramesh', interest: 'insurance', pincode: '380015', callbackTime: 'tomorrow 5pm' },
    });
  });

  it('scores the lead and writes the next follow-up, except when there is nothing to follow up', () => {
    const hot =
      '{"outcome":"interested","temperature":"hot","extracted":{"score":"87.4","nextStep":"Send the price list and ask which day suits them."}}';
    expect(parseAnalysis(hot, true).extracted).toMatchObject({
      score: 87,
      nextStep: 'Send the price list and ask which day suits them.',
    });
    expect(
      parseAnalysis('{"outcome":"interested","temperature":"warm","extracted":{"score":250}}', true).extracted.score,
    ).toBe(100);
    // No score from the model: one from the temperature.
    expect(parseAnalysis('{"outcome":"callback","temperature":"warm"}', true).extracted.score).toBe(50);
    const dnc = parseAnalysis('{"outcome":"do_not_call","extracted":{"score":60,"nextStep":"Call again"}}', true);
    expect(dnc.extracted).toMatchObject({ score: 0, nextStep: null });
  });

  it('writes a script prompt that forbids invented prices, and reads the draft defensively', () => {
    const prompt = scriptDraftPrompt({
      companyName: 'Artha',
      sells: 'WhatsApp auto-reply for shops',
      language: 'gu-IN',
    });
    expect(prompt).toContain('Never invent prices');
    expect(prompt).toContain('Gujarati script');
    expect(
      parseScriptDraft('Sure: {"script":"Who we are...","greeting":"નમસ્તે","verifiedLeadCriteria":"Books a demo"} ok'),
    ).toEqual({
      script: 'Who we are...',
      greeting: 'નમસ્તે',
      verifiedLeadCriteria: 'Books a demo',
    });
    expect(parseScriptDraft('{"greeting":"Hi"}')).toBeNull();
    expect(parseScriptDraft('no json')).toBeNull();
    expect(parseScriptDraft(`{"script":"${'x'.repeat(5000)}"}`)?.script).toHaveLength(4000);
  });

  it('tells the agent about the last call with the same number', () => {
    expect(pastCallNote(null)).toBeNull();
    expect(pastCallNote({ createdAt: new Date('2026-12-30T10:00:00Z'), summary: null, extracted: null })).toBeNull();
    const note = pastCallNote({
      createdAt: new Date('2026-12-30T10:00:00Z'),
      summary: 'Wants a shop listing.',
      extracted: { nextStep: 'Ask for the shop photo.' },
    });
    expect(note).toContain('2026-12-30: Wants a shop listing.');
    expect(note).toContain('Planned for this call: Ask for the shop photo.');
  });

  it('never trusts a verified flag the call cannot support', () => {
    const dnc = '{"outcome":"do_not_call","isVerifiedLead":true}';
    expect(parseAnalysis(dnc, true).isVerifiedLead).toBe(false);
    expect(parseAnalysis('{"outcome":"interested","isVerifiedLead":true}', false).isVerifiedLead).toBe(false);
    expect(parseAnalysis('not json', false)).toMatchObject({
      outcome: AiCallOutcome.NO_CONVERSATION,
      isVerifiedLead: false,
    });
    expect(parseAnalysis('{"outcome":"maybe","sentiment":"angry","extracted":{"pincode":"12"}}', true)).toMatchObject({
      outcome: AiCallOutcome.NOT_INTERESTED,
      sentiment: 'neutral',
      extracted: { pincode: null },
    });
  });
});

describe('Twilio helpers', () => {
  const params = { CallSid: 'CA123', CallStatus: 'ringing', To: '+919876543210' };

  it('accepts its own signature and rejects tampering', () => {
    const url = 'https://abc.trycloudflare.com/api/ai-calling/twilio/status';
    const sig = twilioSignature('token', url, params);
    expect(isValidTwilioSignature('token', url, params, sig)).toBe(true);
    expect(isValidTwilioSignature('token', url, { ...params, CallStatus: 'completed' }, sig)).toBe(false);
    expect(isValidTwilioSignature('other', url, params, sig)).toBe(false);
    expect(isValidTwilioSignature('token', url, params, undefined)).toBe(false);
  });

  it('matches the documented algorithm (URL + params sorted by name)', () => {
    // Order of the object must not matter.
    const a = twilioSignature('t', 'https://x/y', { b: '2', a: '1' });
    const b = twilioSignature('t', 'https://x/y', { a: '1', b: '2' });
    expect(a).toBe(b);
  });

  it('escapes the stream URL and parameters in TwiML', () => {
    const xml = streamTwiml('wss://h/api/ai-calling/stream', { token: 'a"b<c' });
    expect(xml).toContain('<Connect><Stream url="wss://h/api/ai-calling/stream">');
    expect(xml).toContain('value="a&quot;b&lt;c"');
  });
});

describe('call tokens', () => {
  it('verifies its own tokens only, and only until they expire', () => {
    const tokens = new CallTokens();
    const token = tokens.issue('call-1');
    expect(tokens.verify(token)).toBe('call-1');
    expect(new CallTokens().verify(token)).toBeNull();
    expect(tokens.verify(token.replace('call-1', 'call-2'))).toBeNull();
    expect(tokens.verify(tokens.issue('call-1', -1))).toBeNull();
    expect(tokens.verify(undefined)).toBeNull();
  });
});

describe('calling hours', () => {
  const agent = { callingStart: '09:00', callingEnd: '21:00', callingTimezone: 'Asia/Kolkata' };
  it('uses the local time of the agent', () => {
    expect(withinCallingHours(agent, new Date('2026-10-19T04:00:00Z'))).toBe(true); // 09:30 IST
    expect(withinCallingHours(agent, new Date('2026-10-19T03:00:00Z'))).toBe(false); // 08:30 IST
    expect(withinCallingHours(agent, new Date('2026-10-19T15:45:00Z'))).toBe(false); // 21:15 IST
  });
});

describe('asking not to be called', () => {
  const said = (text: string, role: 'customer' | 'agent' = 'customer') => [{ role, text, at: '' }];
  it.each([
    "Please don't call me.",
    'Never call this number again',
    'Remove my number from your list',
    "I'm busy now and don't call me again",
    'મને ફોન ના કરો',
    'મને કોલ ના કરશો',
    'ફરી કૉલ કરતા નહીં',
    'આજ પછી ફોન ના કરતા',
    'મારો નંબર કાઢી નાખો',
    'मुझे फोन मत करो',
    'दोबारा कॉल मत कीजिएगा',
    'मेरा नंबर हटा दो',
    'mane call na karo',
  ])('hears it in %j', text => {
    expect(asksNotToBeCalled(said(text))).toBe(true);
  });
  it.each([
    "Don't call me now, call tomorrow",
    'Call me later',
    'હમણાં ફોન ના કરો, ફરી કાલે કરજો',
    'મેં તમને કોલ નહીં કર્યો',
    'હું ફોન ના કરી શક્યો',
    'अभी फोन मत करो, शाम को करना',
    'आप कॉल नहीं कर रहे थे',
    'ના, મારે વીમો નથી જોઈતો',
  ])('leaves %j to the summary', text => {
    expect(asksNotToBeCalled(said(text))).toBe(false);
  });
  it('only listens to the customer', () => {
    expect(asksNotToBeCalled(said("We will not call you again. Don't call me.", 'agent'))).toBe(false);
  });
});

describe('permitted calling hours', () => {
  it('is 09:00 to 21:00 in India for Indian numbers, whatever time zone the agent has', () => {
    const at = (utc: string) => permittedCallTime('+919876543210', 'America/New_York', new Date(utc));
    expect(at('2026-10-19T03:29:00Z')).toBe(false); // 08:59 IST
    expect(at('2026-10-19T03:30:00Z')).toBe(true); // 09:00 IST
    expect(at('2026-10-19T15:29:00Z')).toBe(true); // 20:59 IST
    expect(at('2026-10-19T15:30:00Z')).toBe(false); // 21:00 IST
  });
  it('uses the agent time zone for other countries', () => {
    expect(permittedCallTime('+12025550123', 'America/New_York', new Date('2026-10-19T14:00:00Z'))).toBe(true);
    expect(permittedCallTime('+12025550123', 'America/New_York', new Date('2026-10-19T04:00:00Z'))).toBe(false);
  });
});

describe('the notice at the start of a call', () => {
  it('comes right after the greeting sentence, once', () => {
    const greeting = 'નમસ્તે, હું પૂજા બોલું છું. બે મિનિટ વાત થઈ શકે?';
    const opening = withNotice(greeting, 'gu-IN');
    expect(opening).toBe(`નમસ્તે, હું પૂજા બોલું છું. ${STOCK_PHRASES['gu-IN'].notice} બે મિનિટ વાત થઈ શકે?`);
    expect(withNotice(opening, 'gu-IN')).toBe(opening);
    expect(withNotice('नमस्ते', 'hi-IN')).toBe(`नमस्ते. ${STOCK_PHRASES['hi-IN'].notice}`);
  });
  it('no longer claims that people asked us for information', () => {
    expect(DEFAULT_AGENT.greeting).not.toContain('માંગી હતી');
  });
});

describe('contact lists', () => {
  it.each([
    ['98765 43210', '+919876543210'],
    ['098765-43210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['9876543210.0', '+919876543210'],
    ['12345', null],
    ['', null],
  ])('%j → %j', (raw, expected) => {
    expect(toE164(raw)).toBe(expected);
  });

  it('parses CSV with quotes, semicolons and a Gujarati header', () => {
    expect(parseCsv('a,"b, c","d ""q"""\n1,2,3')).toEqual([
      ['a', 'b, c', 'd "q"'],
      ['1', '2', '3'],
    ]);
    const parsed = contactsFromRows(parseCsv('નામ;મોબાઇલ\nરમેશ;98765 43210\nસીમા;9876543210\nખોટો;123'));
    expect(parsed).toEqual({
      contacts: [{ phone: '+919876543210', name: 'રમેશ' }],
      invalid: 1,
      duplicates: 1,
      notRead: 0,
    });
  });

  it.each([
    'Contact Name,Phone\nRamesh,9876543210',
    'Contact Person Name,Contact Number\nRamesh,9876543210',
    'Phone,Name,Mobile\n,Ramesh,9876543210',
    'Number,Name,Contact\n1,Ramesh,9876543210',
  ])('finds the phone and name columns in %j', csv => {
    expect(contactsFromRows(parseCsv(csv)).contacts).toEqual([{ phone: '+919876543210', name: 'Ramesh' }]);
  });

  it.each([
    ['Mobile,Name,Business,Description\n9876543210,Ramesh,Hardware shop,Sells tools in Bhavnagar', 'Ramesh'],
    ['Business Name,Owner Name,Phone,About\nHardware shop,Ramesh,9876543210,Sells tools in Bhavnagar', 'Ramesh'],
    ['નામ,મોબાઇલ,ધંધો,વિગત\nRamesh,9876543210,Hardware shop,Sells tools in Bhavnagar', 'Ramesh'],
  ])('reads the business and its description in %j', (csv, name) => {
    expect(contactsFromRows(parseCsv(csv)).contacts).toEqual([
      { phone: '+919876543210', name, company: 'Hardware shop', about: 'Sells tools in Bhavnagar' },
    ]);
  });

  it('keeps a business column without a description, and tells the agent only what it has', () => {
    expect(contactsFromRows(parseCsv('Phone,Shop\n9876543210,')).contacts).toEqual([
      { phone: '+919876543210', name: null, company: null },
    ]);
    expect(listBriefing(null, ' ')).toBeNull();
    expect(listBriefing('Hardware shop', null)).toBe(
      'This person runs: Hardware shop. Talk about how we can help this kind of business, in words that fit it.',
    );
    expect(listBriefing(null, 'Sells tools')).toContain('About their business: Sells tools.');
  });

  it('reads a number Excel wrote as 9.1987654321E+11, but not one that lost digits', () => {
    expect(toE164('9.19876543210E+11')).toBe('+919876543210');
    expect(toE164('9.87654321E+9')).toBe('+919876543210');
    expect(toE164('9.19E+11')).toBeNull();
  });

  it('says how many rows over the limit were not read', async () => {
    const rows = Array.from({ length: 10_003 }, (_, i) => [String(9000000000 + i)]);
    expect(contactsFromRows([['Phone'], ...rows])).toMatchObject({ notRead: 3 });
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('L').addRows([['Phone'], ...rows]);
    const parsed = await parseContactsFile('l.xlsx', Buffer.from(await wb.xlsx.writeBuffer()));
    expect(parsed.contacts).toHaveLength(10_000);
    expect(parsed.notRead).toBe(3);
  });

  it('finds the phone column when the sheet has no header', () => {
    const parsed = contactsFromRows([
      ['Ramesh', 'Ahmedabad', '9876543210'],
      ['Sima', 'Surat', '9123456789'],
    ]);
    expect(parsed.contacts).toEqual([
      { phone: '+919876543210', name: 'Ramesh' },
      { phone: '+919123456789', name: 'Sima' },
    ]);
  });

  it('reads an Excel workbook', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Leads');
    sheet.addRow(['Name', 'Mobile No', 'City']);
    sheet.addRow(['Ramesh', 9876543210, 'Ahmedabad']);
    sheet.addRow(['Sima', '+91 91234 56789', 'Surat']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseContactsFile('leads.xlsx', buffer);
    expect(parsed.contacts).toEqual([
      { phone: '+919876543210', name: 'Ramesh' },
      { phone: '+919123456789', name: 'Sima' },
    ]);
    await expect(parseContactsFile('leads.pdf', buffer)).rejects.toThrow(/xlsx or \.csv/);
  });

  it('refuses a small workbook that unpacks to a huge one, whatever size it declares', async () => {
    const part = deflateRawSync(Buffer.alloc(40 * 1024 * 1024, 'a'));
    const name = Buffer.from('xl/worksheets/sheet1.xml');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(part.length, 18);
    local.writeUInt32LE(100, 22); // a lie: it claims to unpack to 100 bytes
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(part.length, 20);
    central.writeUInt32LE(100, 24);
    central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    end.writeUInt32LE(local.length + name.length + part.length, 16);
    const bomb = Buffer.concat([local, name, part, central, name, end]);
    expect(bomb.length).toBeLessThan(100_000);
    await expect(parseContactsFile('bomb.xlsx', bomb)).rejects.toThrow(/too large/);
    await expect(parseContactsFile('broken.xlsx', Buffer.from('not a zip'))).rejects.toThrow(/not a readable/);
  });
});
