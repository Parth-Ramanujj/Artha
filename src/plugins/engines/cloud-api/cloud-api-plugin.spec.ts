import { CloudApiPlugin } from './index';
import { CloudApiAdapter } from '../../../engine/adapters/cloud-api.adapter';

jest.mock('../../../engine/adapters/cloud-api.adapter', () => ({
  CloudApiAdapter: jest.fn().mockImplementation((config: unknown) => ({ config })),
}));

describe('CloudApiPlugin.createEngine', () => {
  const adapter = CloudApiAdapter as unknown as jest.Mock;
  const global = {
    cloudApi: { accessToken: 'G-token', phoneNumberId: 'G-phone', wabaId: 'G-waba', appSecret: 'G-secret' },
  };
  const logger = { log: jest.fn() };

  beforeEach(() => adapter.mockClear());

  it("uses a session's own credentials over the server's, field by field", async () => {
    const plugin = new CloudApiPlugin();
    await plugin.onLoad({ config: global, logger } as never);
    plugin.createEngine({ sessionId: 's1', cloudApi: { accessToken: 'S-token', phoneNumberId: 'S-phone' } });
    expect(adapter).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        accessToken: 'S-token',
        phoneNumberId: 'S-phone',
        wabaId: 'G-waba',
        appSecret: 'G-secret',
      }),
    );
  });

  it('falls back to the server credentials, from the load context or the registered config', () => {
    new CloudApiPlugin(global).createEngine({ sessionId: 's2' });
    expect(adapter).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'G-token', phoneNumberId: 'G-phone' }));
  });

  it('refuses to make an engine without an access token or a phone number id', () => {
    const plugin = new CloudApiPlugin({});
    expect(() => plugin.createEngine({ sessionId: 's3', cloudApi: { phoneNumberId: 'p' } })).toThrow('access token');
    expect(() => plugin.createEngine({ sessionId: 's3', cloudApi: { accessToken: 't' } })).toThrow('phone number ID');
    expect(adapter).not.toHaveBeenCalled();
  });

  it('reports itself healthy and names its library', async () => {
    const plugin = new CloudApiPlugin();
    await expect(plugin.healthCheck()).resolves.toEqual({ healthy: true, message: 'Cloud API engine is available' });
    expect(plugin.getEngineLibrary().name).toBe('whatsapp-cloud-api');
    expect(plugin.getFeatures()).toContain('template-messages');
  });
});
