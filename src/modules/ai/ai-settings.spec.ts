import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AiService } from './ai.service';
import { UpdateAiConfigDto } from './dto/ai.dto';

describe('AI settings do what the page says', () => {
  let row: Record<string, unknown> | null;
  let service: AiService;
  let complete: jest.SpyInstance;
  const options = () => (complete.mock.calls[0] as [unknown, Record<string, unknown>])[1];
  const ask = () => service.chat({ businessId: 'b', sessionId: 's', chatId: 'c', message: 'hello' });

  beforeEach(() => {
    row = { businessId: 'b', enabled: true, provider: 'groq', model: 'openai/gpt-oss-20b', metadata: null };
    const repo = {
      findOne: () => Promise.resolve(row),
      create: (r: Record<string, unknown>) => r,
      save: (r: Record<string, unknown>) => Promise.resolve((row = r)),
    };
    const business = { nameOf: () => Promise.resolve('Mehta Footwear') };
    service = new AiService(repo as never, {} as never, {} as never, business as never, {} as never);
    complete = jest.spyOn(service, 'complete').mockResolvedValue({ content: 'ok' });
  });

  it('uses the saved temperature and keeps other metadata', async () => {
    await ask();
    expect(options()).toMatchObject({ temperature: 0.7, model: 'openai/gpt-oss-20b' });
    complete.mockClear();
    row!.metadata = { other: 1 };
    await service.updateConfig('b', { temperature: 0 });
    await ask();
    expect(options().temperature).toBe(0);
    expect(row!.metadata).toEqual({ other: 1, temperature: 0 });
  });

  it.each(['openai', 'anthropic'])('runs a saved "%s" setting on Groq with a Groq model', async provider => {
    Object.assign(row!, { provider, model: 'gpt-4o' });
    await ask();
    expect(options().model).toBe('openai/gpt-oss-120b');
    expect(await service.getConfig('b')).toMatchObject({ provider: 'groq' });
  });

  it('refuses a custom provider without an address, but lets that business change something else', async () => {
    await expect(service.updateConfig('b', { provider: 'custom' as never })).rejects.toThrow(/address/);
    Object.assign(row!, { provider: 'custom', model: 'my-model', apiEndpoint: null });
    await expect(service.updateConfig('b', { enabled: false })).resolves.toMatchObject({ enabled: false });
    row!.enabled = true;
    await ask();
    expect(options().model).toBeUndefined();
  });

  it('offers only chat models, and only providers that exist', async () => {
    expect(JSON.stringify(service.getAvailableModels())).not.toContain('orpheus');
    const errors = async (body: object) => (await validate(plainToInstance(UpdateAiConfigDto, body))).length;
    expect(await errors({ provider: 'openai' })).toBe(1);
    expect(await errors({ temperature: 2 })).toBe(1);
    expect(await errors({ provider: 'custom', temperature: 1.5 })).toBe(0);
  });

  it('starts a new business with neutral instructions that name it, switched off', async () => {
    row = null;
    const config = await service.getConfig('new');
    expect(config.enabled).toBe(false);
    expect(config.systemPrompt).toContain('assistant of Mehta Footwear');
    expect(config.systemPrompt).not.toMatch(/insurance|investment|padosi/i);
  });
});
