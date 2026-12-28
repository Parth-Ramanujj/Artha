import { exaSearch, findContacts, inPlace, inScope, parseExaText, scopedQuery, webSearch } from './web-search';

const EXA_TEXT = [
  'Title: Dr. Shah Dental',
  'URL: https://linkedin.com/in/dr-shah',
  'Published: 2026-11-02T16:10:59.000Z',
  'Author: N/A',
  'Highlights:',
  'Dentist in Ahmedabad. Call +91 98250 12345 or mail clinic@shahdental.in',
  '',
  '---',
  '',
  'Title: Some Blog',
  'URL: https://blog.example/post',
  'Published: N/A',
  'Author: Someone',
  'Highlights:',
  'Not on LinkedIn.',
].join('\n');

function exaAnswer(text: string, extra: Record<string, unknown> = {}) {
  const body = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] }, ...extra })}\n`;
  return { ok: true, status: 200, text: () => Promise.resolve(body) };
}

describe('web search', () => {
  afterEach(() => jest.restoreAllMocks());

  it('splits Exa text into hits', () => {
    expect(parseExaText(EXA_TEXT)).toEqual([
      {
        title: 'Dr. Shah Dental',
        url: 'https://linkedin.com/in/dr-shah',
        publishedAt: '2026-11-02T16:10:59.000Z',
        snippet: 'Dentist in Ahmedabad. Call +91 98250 12345 or mail clinic@shahdental.in',
      },
      { title: 'Some Blog', url: 'https://blog.example/post', publishedAt: '', snippet: 'Not on LinkedIn.' },
    ]);
  });

  it('keeps a hit whose title runs over several lines, as the title of a post does', () => {
    const post =
      'Title: Before you buy a plan\n\nlook at your debts.\n#Term\nURL: https://x.com/a/status/1\nPublished: N/A';
    expect(
      parseExaText(`${post}\nHighlights:\nBefore you buy a plan look at your debts.\n\n---\n\n${EXA_TEXT}`),
    ).toMatchObject([
      {
        title: 'Before you buy a plan',
        url: 'https://x.com/a/status/1',
        snippet: 'Before you buy a plan look at your debts.',
      },
      { title: 'Dr. Shah Dental' },
      { title: 'Some Blog' },
    ]);
  });

  it('scopes a platform with site: and keeps only its pages', () => {
    expect(scopedQuery('dentist ahmedabad', 'x')).toBe('(dentist ahmedabad) (site:x.com/ OR site:twitter.com/)');
    expect(scopedQuery('dentist', 'web')).toBe('dentist');
    expect(inScope('https://in.linkedin.com/company/smile', 'linkedin')).toBe(true);
    expect(inScope('https://linkedin.com/jobs/view/1', 'linkedin')).toBe(false);
    expect(inScope('https://notlinkedin.com/in/x', 'linkedin')).toBe(false);
    expect(inScope('https://www.reddit.com/r/india/comments/1', 'reddit')).toBe(true);
  });

  it('finds phones and emails written in a hit, not image names or dates', () => {
    expect(findContacts('Call +91 98250 12345, 98250-67890 or info@clinic.in. logo@2x.png 2026-11-02')).toEqual({
      phones: ['+91 98250 12345', '98250 67890'],
      emails: ['info@clinic.in'],
    });
  });

  it('returns in-scope web hits with their contacts, dropping other sites and non-web links', async () => {
    const text = `${EXA_TEXT}\n\n---\n\nTitle: Bad\nURL: javascript:alert(1)//linkedin.com/in/x\nHighlights:\nx`;
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(exaAnswer(text) as unknown as Response);

    const hits = await webSearch('dentist', 'linkedin', 5, 'Ahmedabad');

    expect(hits.map(h => [h.title, h.phones, h.emails])).toEqual([
      ['Dr. Shah Dental', ['+91 98250 12345'], ['clinic@shahdental.in']],
    ]);
    const sent = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as {
      params: { arguments: unknown };
    };
    expect(sent.params.arguments).toEqual({
      query: '(dentist in Ahmedabad, India) (site:linkedin.com/company/ OR site:linkedin.com/in/)',
      numResults: 100,
      objective: 'Pages of people or businesses located in Ahmedabad, India. Exclude anything outside India.',
    });
  });

  it('keeps only hits in the place asked for, or in India when no place is given', () => {
    const hit = (snippet: string, url = 'https://instagram.com/x') => ({ title: 'Clinic', snippet, url });
    expect(inPlace(hit('Dental clinic, Bopal, Ahmedabad'), 'Bopal, Ahmedabad')).toBe(true);
    expect(inPlace(hit('Dental clinic in Ahmedabad'), 'Bopal, Ahmedabad')).toBe(true); // the city part is enough
    expect(inPlace(hit('Dental clinic in Mumbai'), 'Ahmedabad')).toBe(false);
    expect(inPlace(hit('Goal-driven clinic'), 'Goa')).toBe(false); // whole words only
    expect(inPlace(hit('Best dentist in Pune, India'), '')).toBe(true);
    expect(inPlace(hit('Call +91 98250 12345'), '')).toBe(true);
    expect(inPlace(hit('A clinic', 'https://smile.co.in/about'), '')).toBe(true);
    expect(inPlace(hit('Dentist in Toronto, Canada', 'https://smile.ca'), '')).toBe(false);
  });

  it('drops phone numbers of other countries', async () => {
    const text = 'Title: Clinic\nURL: https://smile.in/\nHighlights:\nIndia +91 98250 12345, London +44 20 7946 0958';
    jest.spyOn(global, 'fetch').mockResolvedValue(exaAnswer(text) as unknown as Response);
    const [hit] = await webSearch('dentist', 'web');
    expect(hit.phones).toEqual(['+91 98250 12345']);
  });

  describe('when the free search has nothing left', () => {
    const before = process.env.EXA_API_KEY;
    afterEach(() => {
      if (before === undefined) delete process.env.EXA_API_KEY;
      else process.env.EXA_API_KEY = before;
    });
    // As Exa answered on 2026-12-28: HTTP 200, no error, only this mark.
    const usedUp = exaAnswer('', {
      result: { _meta: { 'ai.exa/rateLimited': true }, content: [{ type: 'text', text: "You've hit Exa's limit" }] },
    }) as unknown as Response;

    it('says so instead of "nothing found"', async () => {
      delete process.env.EXA_API_KEY;
      jest.spyOn(global, 'fetch').mockResolvedValue(usedUp);
      await expect(exaSearch('dentist')).rejects.toThrow('out of its daily allowance');
    });

    it('goes on with the key, for no more hits than needed', async () => {
      process.env.EXA_API_KEY = 'test-key';
      const fetchMock = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(usedUp)
        .mockResolvedValueOnce(exaAnswer(EXA_TEXT) as unknown as Response);
      expect((await exaSearch('dentist', undefined, 10)).length).toBeGreaterThan(0);
      const sent = fetchMock.mock.calls.map(([, init]) => ({
        key: (init!.headers as Record<string, string>)['x-api-key'],
        hits: (JSON.parse(init!.body as string) as { params: { arguments: { numResults: number } } }).params.arguments
          .numResults,
      }));
      expect(sent).toEqual([
        { key: undefined, hits: 100 },
        { key: 'test-key', hits: 10 },
      ]);
    });

    it('does not spend the key while the free search answers', async () => {
      process.env.EXA_API_KEY = 'test-key';
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(exaAnswer(EXA_TEXT) as unknown as Response);
      await exaSearch('dentist');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it('says plainly when the free search is out of allowance', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        exaAnswer('', { error: { code: 429, message: 'Rate limit exceeded' } }) as unknown as Response,
      );
    await expect(webSearch('x', 'web')).rejects.toThrow('busy or out of its daily allowance');
  });
});
