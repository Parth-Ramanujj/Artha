import { CloudApiAdapter } from './cloud-api.adapter';

describe('CloudApiAdapter.listMessageTemplates', () => {
  const setup = (graph: jest.Mock) => {
    const adapter = new CloudApiAdapter({ sessionId: 's1', accessToken: 't', phoneNumberId: 'PN1', wabaId: 'W1' });
    (adapter as unknown as { graphSend: jest.Mock }).graphSend = graph;
    return adapter;
  };

  it('reads every page Meta has', async () => {
    const graph = jest
      .fn()
      .mockResolvedValueOnce({ data: [{ name: 'a' }], paging: { cursors: { after: 'x=1' }, next: 'https://next' } })
      .mockResolvedValueOnce({ data: [{ name: 'b' }], paging: { cursors: { after: 'y' } } });
    const list = await setup(graph).listMessageTemplates();
    expect(list.map(t => t.name)).toEqual(['a', 'b']);
    expect(graph).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(graph.mock.calls[1])).toContain('&after=x%3D1');
  });

  it('stops at a fixed number of pages', async () => {
    const graph = jest
      .fn()
      .mockResolvedValue({ data: [{ name: 'a' }], paging: { cursors: { after: 'x' }, next: 'n' } });
    await setup(graph).listMessageTemplates();
    expect(graph).toHaveBeenCalledTimes(10);
  });
});
