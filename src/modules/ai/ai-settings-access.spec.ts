import { ForbiddenException } from '@nestjs/common';
import { ApiKey } from '../auth/entities/api-key.entity';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiProvider } from './entities/ai-config.entity';

const customer = { id: 'k1', businessId: 'biz', role: 'operator', allowedFeatures: ['ai'] } as unknown as ApiKey;
const owner = { id: 'k0', businessId: null, role: 'admin', allowedFeatures: null } as unknown as ApiKey;

describe('who may change the AI settings', () => {
  const updateConfig = jest.fn().mockResolvedValue({});
  const controller = new AiController({
    getConfig: () => Promise.resolve({ provider: AiProvider.GROQ, apiEndpoint: null }),
    updateConfig,
  } as unknown as AiService);

  beforeEach(() => updateConfig.mockClear());

  it('lets a customer switch its AI off, also when the page sends the unchanged provider along', async () => {
    const dto = { enabled: false, provider: AiProvider.GROQ, apiEndpoint: '' };
    await controller.updateConfig(dto, customer);
    expect(updateConfig).toHaveBeenCalledWith('biz', dto, 'k1');
  });

  it.each([{ provider: AiProvider.CUSTOM }, { apiEndpoint: 'https://collects-keys.example' }])(
    'keeps %j for the owner of the server',
    async dto => {
      await expect(controller.updateConfig(dto, customer)).rejects.toThrow(ForbiddenException);
      expect(updateConfig).not.toHaveBeenCalled();
      await controller.updateConfig(dto, owner);
      expect(updateConfig).toHaveBeenCalledWith(null, dto, 'k0');
    },
  );
});

describe('custom AI address', () => {
  it('never reaches an internal server', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"reply":"internal"}'));
    const config = { enabled: true, provider: 'custom', apiEndpoint: 'http://127.0.0.1:9/admin', fallbackMessage: 'F' };
    const service = new AiService(
      { findOne: () => Promise.resolve(config) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const answer = await service.chat({ businessId: 'biz', sessionId: 's', chatId: 'c', message: 'hello' });
    expect(answer.reply).toBe('F');
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });
});
