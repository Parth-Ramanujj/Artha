import {
  CloudApiAdapter,
  GraphApiError,
  RateLimitError,
  retryLater,
  TEMPLATE_COOLDOWN_MS,
  TokenExpiredError,
} from './cloud-api.adapter';
import { EngineStatus } from '../interfaces/whatsapp-engine.interface';

describe('CloudApiAdapter under Meta rate limits (error 80008)', () => {
  const setup = (graph: jest.Mock) => {
    const adapter = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: 'PN1', wabaId: 'W1' });
    (adapter as unknown as { graphSend: jest.Mock }).graphSend = graph;
    adapter.retryDelayMs = 0;
    return adapter;
  };
  const ready = (graph: jest.Mock) => {
    const adapter = setup(graph);
    (adapter as unknown as { status: EngineStatus }).status = EngineStatus.READY;
    return adapter;
  };
  const throttled = () => Promise.reject(new RateLimitError('Graph API error 80008: too many calls', 80008));

  it('asks Meta for the template list once, not on every send', async () => {
    const graph = jest.fn(() => Promise.resolve({ data: [{ id: '1', name: 'intro', status: 'APPROVED' }] }));
    const adapter = setup(graph);
    await adapter.listMessageTemplates();
    const again = await adapter.listMessageTemplates();
    expect(again[0].name).toBe('intro');
    expect(graph).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failed fetch', async () => {
    const graph = jest
      .fn()
      .mockRejectedValueOnce(new GraphApiError('Graph API error 100: bad request', 100))
      .mockResolvedValue({ data: [] });
    const adapter = setup(graph);
    await expect(adapter.listMessageTemplates()).rejects.toThrow('100');
    await expect(adapter.listMessageTemplates()).resolves.toEqual([]);
    expect(graph).toHaveBeenCalledTimes(2);
  });

  describe('after Meta throttles template calls', () => {
    afterEach(() => jest.useRealTimers());

    it('asks Meta nothing until the cool-down ends, then asks again', async () => {
      jest.useFakeTimers({ now: 0 });
      const graph = jest.fn().mockImplementationOnce(throttled).mockResolvedValue({ data: [] });
      const adapter = setup(graph);
      await expect(adapter.listMessageTemplates()).rejects.toThrow('80008');
      await expect(adapter.listMessageTemplates()).rejects.toThrow('try again after');
      await expect(adapter.createMessageTemplate({ name: 'x' })).rejects.toThrow('try again after');
      expect(graph).toHaveBeenCalledTimes(1);
      jest.setSystemTime(TEMPLATE_COOLDOWN_MS + 1);
      await expect(adapter.listMessageTemplates()).resolves.toEqual([]);
      expect(graph).toHaveBeenCalledTimes(2);
    });

    it('keeps serving the last list it had', async () => {
      jest.useFakeTimers({ now: 0 });
      const graph = jest.fn().mockResolvedValueOnce({ data: [{ id: '1', name: 'intro', status: 'APPROVED' }] });
      const adapter = setup(graph);
      await adapter.listMessageTemplates();
      jest.setSystemTime(10 * 60_000); // past the list cache
      graph.mockImplementationOnce(throttled);
      await expect(adapter.listMessageTemplates()).rejects.toThrow('80008');
      const again = await adapter.listMessageTemplates();
      expect(again[0].name).toBe('intro');
      expect(graph).toHaveBeenCalledTimes(2);
    });
  });

  it('stays connected while Meta throttles the account', async () => {
    const adapter = setup(jest.fn(throttled));
    const onReady = jest.fn();
    await adapter.initialize({ onReady });
    expect(adapter.getStatus()).toBe(EngineStatus.READY);
    expect(onReady).toHaveBeenCalled();
    await expect(adapter.probeLiveness()).resolves.toBe(true);
  });

  it.each([
    ['the network drops', new Error('Graph API request timed out after 30s')],
    ['Meta is briefly down', new Error('Graph API HTTP 503: <html>')],
    ['Meta reports a temporary error', new GraphApiError('Graph API error 2: Service temporarily unavailable', 2)],
  ])('stays up when %s', async (_why, error) => {
    const adapter = setup(jest.fn(() => Promise.reject(error)));
    await adapter.initialize({});
    expect(adapter.getStatus()).toBe(EngineStatus.READY);
    await expect(adapter.probeLiveness()).resolves.toBe(true);
  });

  it.each([
    ['a wrong number id', new GraphApiError('Graph API error 100: bad id', 100)],
    ['a missing permission', new GraphApiError('Graph API error 200: no permission', 200)],
    ['a dead token', new TokenExpiredError('Access token expired.')],
  ])('stops and says why on %s', async (_why, error) => {
    const adapter = setup(jest.fn(() => Promise.reject(error)));
    const onError = jest.fn();
    await adapter.initialize({ onError });
    expect(adapter.getStatus()).toBe(EngineStatus.FAILED);
    expect(onError).toHaveBeenCalled();
  });

  it('tries again when Meta was only busy, but never repeats a send that lost its connection', async () => {
    const busy = new GraphApiError('Graph API error 2: Service temporarily unavailable', 2);
    const graph = jest
      .fn()
      .mockRejectedValueOnce(busy)
      .mockResolvedValue({ messages: [{ id: 'wamid.1' }] });
    const adapter = ready(graph);
    await expect(adapter.sendTextMessage('919800000000@c.us', 'Hi')).resolves.toMatchObject({ id: 'wamid.1' });
    expect(graph).toHaveBeenCalledTimes(2);

    const dropped = jest.fn().mockRejectedValue(new Error('socket hang up'));
    await expect(ready(dropped).sendTextMessage('919800000000@c.us', 'Hi')).rejects.toThrow('socket hang up');
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it('gives up after three tries and says Meta may be retried later', async () => {
    const busy = new GraphApiError('Graph API error 131000: Something went wrong', 131000);
    const graph = jest.fn().mockRejectedValue(busy);
    await expect(ready(graph).sendTextMessage('919800000000@c.us', 'Hi')).rejects.toBe(busy);
    expect(graph).toHaveBeenCalledTimes(3);
    expect(retryLater(busy)).toBe(true);
    expect(retryLater(new GraphApiError('Graph API error 131026: undeliverable', 131026))).toBe(false);
  });

  it.each([
    [131047, 400, 'More than 24 hours passed'],
    [132001, 400, 'This template does not exist in that language'],
    [100, 400, '(#100) Invalid parameter. Look up error 100'],
    [133010, 400, 'not registered with the WhatsApp Cloud API'],
    [130429, 429, 'Meta is limiting this WhatsApp account'],
    [131000, 503, 'temporary problem at Meta'],
  ])('answers refusal %i with HTTP %i in plain words, and keeps Meta’s text for the logs', (code, status, text) => {
    const raw = `Graph API error ${code}: (#${code}) Invalid parameter`;
    const error = new GraphApiError(raw, code);
    expect(error.getStatus()).toBe(status);
    expect((error.getResponse() as { message: string }).message).toContain(text);
    expect(error.message).toBe(raw);
  });

  it('does not answer an expired Meta token with a 401, which would look like a bad API key', () => {
    const error = new TokenExpiredError('Access token expired. Set CLOUD_API_APP_ID');
    expect(error.getStatus()).toBe(409);
    expect(JSON.stringify(error.getResponse())).not.toContain('CLOUD_API');
  });

  it('lets the watchdog act only on a problem a person must fix', async () => {
    const graph = jest.fn().mockResolvedValueOnce({ id: 'PN1' });
    const adapter = setup(graph);
    await adapter.initialize({});
    graph.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(adapter.probeLiveness()).resolves.toBe(true);
    graph.mockRejectedValueOnce(new GraphApiError('Graph API error 100: bad id', 100));
    await expect(adapter.probeLiveness()).resolves.toBe(false);
  });

  it('registers the number once with the PIN, never retrying (Meta allows 10 tries in 72 hours)', async () => {
    const busy = new GraphApiError('Graph API error 133004: server unavailable', 133004);
    const graph = jest.fn().mockRejectedValueOnce(busy).mockResolvedValue({ success: true });
    const adapter = setup(graph);
    await expect(adapter.registerNumber('123456')).rejects.toBe(busy);
    expect(graph).toHaveBeenCalledTimes(1);
    await expect(adapter.registerNumber('123456')).resolves.toBe(true);
    const [method, path, , body] = graph.mock.calls[1] as [string, string, unknown, string];
    expect([method, path]).toEqual(['POST', '/PN1/register']);
    expect(JSON.parse(body)).toEqual({ messaging_product: 'whatsapp', pin: '123456' });
  });
});
