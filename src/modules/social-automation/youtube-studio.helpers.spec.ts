import {
  DEFAULT_YOUTUBE_SETTINGS,
  parseAiMetadata,
  partSchedule,
  partTitle,
  readYoutubeSettings,
  spamReason,
  splitArgs,
  toChatId,
  whatsappLink,
} from './youtube-studio.helpers';

const mod = { ...DEFAULT_YOUTUBE_SETTINGS.moderation, enabled: true };

describe('youtube studio helpers', () => {
  it('merges saved settings over the defaults', () => {
    const s = readYoutubeSettings(JSON.stringify({ youtube: { footer: 'hi', moderation: { blockPhones: true } } }));
    expect(s.footer).toBe('hi');
    expect(s.moderation.blockPhones).toBe(true);
    expect(s.moderation.blockLinks).toBe(true);
    expect(readYoutubeSettings('not json').defaults.privacy).toBe('public');
  });

  it('flags links, scams and blocked words but not normal questions', () => {
    expect(spamReason('Great video! What is the price?', mod)).toBeNull();
    expect(spamReason('what is your whatsapp number?', mod)).toBeNull();
    expect(spamReason('check www.freemoney.xyz now', mod)).toBe('contains a link');
    expect(spamReason('Contact Telegram: @richguy99 for profits', mod)).toBe('looks like a scam');
    expect(spamReason('I earned $5000 weekly with bitcoin trading', mod)).toBe('looks like a scam');
    expect(spamReason('you are an idiot', { ...mod, blockedWords: ['idiot'] })).toBe('blocked word "idiot"');
    expect(spamReason('call 98765 43210', mod)).toBeNull();
    expect(spamReason('call 98765 43210', { ...mod, blockPhones: true })).toBe('contains a phone number');
  });

  it('builds part titles and a schedule', () => {
    expect(partTitle('{title} | Part {part}/{total}', 'Recipe', 2, 5)).toBe('Recipe | Part 2/5');
    expect(partTitle('{title} | {part}', "Save $& and $'", 1, 2)).toBe("Save $& and $' | 1");
    expect(partTitle('', 'x'.repeat(120), 1, 1)).toHaveLength(100);
    const times = partSchedule(new Date('2026-12-01T12:00:00Z'), 24, 3).map(d => d.toISOString());
    expect(times).toEqual(['2026-12-01T12:00:00.000Z', '2026-12-02T12:00:00.000Z', '2026-12-03T12:00:00.000Z']);
  });

  it('copies streams for a plain split and re-encodes with exact keyframes for vertical', () => {
    const plain = splitArgs('in.mp4', 'out/part-%03d.mp4', 60, false);
    expect(plain).toEqual(expect.arrayContaining(['-c', 'copy', '-segment_time', '60']));
    const vertical = splitArgs('in.mp4', 'out/part-%03d.mp4', 60, true);
    expect(vertical).toContain('libx264');
    expect(vertical).toContain('expr:gte(t,n_forced*60)');
    expect(vertical.at(-1)).toBe('out/part-%03d.mp4');
  });

  it('makes WhatsApp links and chat ids', () => {
    expect(whatsappLink('+91 98765-43210', 'abc')).toBe(
      'https://wa.me/919876543210?text=' + encodeURIComponent('Hi! I came from your YouTube video (ref YT-abc)'),
    );
    expect(whatsappLink('', 'abc')).toBe('');
    expect(toChatId('+91 98765 43210')).toBe('919876543210@c.us');
    expect(toChatId('120363@g.us')).toBe('120363@g.us');
    expect(toChatId('123')).toBeNull();
  });

  it('reads AI metadata inside a code fence', () => {
    const out = parseAiMetadata('```json\n{"title":"T","description":"D","tags":["a",""," b "]}\n```');
    expect(out).toEqual({ title: 'T', description: 'D', tags: ['a', 'b'] });
    expect(() => parseAiMetadata('sorry')).toThrow();
  });
});
