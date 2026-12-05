import { CloudApiAdapter, RateLimitError } from './cloud-api.adapter';
import { EngineStatus } from '../interfaces/whatsapp-engine.interface';

describe('CloudApiAdapter under Meta rate limits (error 80008)', () => {
  const setup = (graph: jest.Mock) => {
    const adapter = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: 'PN1', wabaId: 'W1' });
    (adapter as unknown as { graphSend: jest.Mock }).graphSend = graph;
    return adapter;
  };
  const throttled = () => Promise.reject(new RateLimitError('Graph API error 80008: too many calls'));

  it('asks Meta for the template list once, not on every send', async () => {
    const graph = jest.fn(() => Promise.resolve({ data: [{ id: '1', name: 'intro', status: 'APPROVED' }] }));
    const adapter = setup(graph);
    await adapter.listMessageTemplates();
    const again = await adapter.listMessageTemplates();
    expect(again[0].name).toBe('intro');
    expect(graph).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failed fetch', async () => {
    const graph = jest.fn().mockImplementationOnce(throttled).mockResolvedValue({ data: [] });
    const adapter = setup(graph);
    await expect(adapter.listMessageTemplates()).rejects.toThrow('80008');
    await expect(adapter.listMessageTemplates()).resolves.toEqual([]);
    expect(graph).toHaveBeenCalledTimes(2);
  });

  it('stays connected while Meta throttles the account', async () => {
    const adapter = setup(jest.fn(throttled));
    const onReady = jest.fn();
    await adapter.initialize({ onReady });
    expect(adapter.getStatus()).toBe(EngineStatus.READY);
    expect(onReady).toHaveBeenCalled();
    await expect(adapter.probeLiveness()).resolves.toBe(true);
  });

  it('still reports a real failure', async () => {
    const adapter = setup(jest.fn(() => Promise.reject(new Error('Graph API error 100: bad id'))));
    const onError = jest.fn();
    await adapter.initialize({ onError });
    expect(adapter.getStatus()).toBe(EngineStatus.FAILED);
    expect(onError).toHaveBeenCalledWith('Graph API error 100: bad id');
  });
});
