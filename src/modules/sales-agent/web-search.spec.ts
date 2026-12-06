import { findContacts, inScope, parseExaText, scopedQuery, webSearch } from './web-search';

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

    const hits = await webSearch('dentist ahmedabad', 'linkedin', 5);

    expect(hits.map(h => [h.title, h.phones, h.emails])).toEqual([
      ['Dr. Shah Dental', ['+91 98250 12345'], ['clinic@shahdental.in']],
    ]);
    const sent = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as {
      params: { arguments: unknown };
    };
    expect(sent.params.arguments).toEqual({
      query: '(dentist ahmedabad) (site:linkedin.com/company/ OR site:linkedin.com/in/)',
      numResults: 10,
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
