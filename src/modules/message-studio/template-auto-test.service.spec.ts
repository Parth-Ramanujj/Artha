import { DataSource, Repository } from 'typeorm';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { Message } from '../message/entities/message.entity';
import { StudioSetting } from './entities/studio-setting.entity';
import { TemplateAutoTestService } from './template-auto-test.service';

describe('TemplateAutoTestService (real SQLite)', () => {
  let ds: DataSource;
  let settings: Repository<StudioSetting>;
  let service: TemplateAutoTestService;
  const listMessageTemplates = jest.fn();
  const sendTextMessage = jest.fn(() => Promise.resolve());

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [StudioSetting], synchronize: true });
    await ds.initialize();
    settings = ds.getRepository(StudioSetting);
    sendTextMessage.mockClear();
    service = new TemplateAutoTestService(
      settings,
      { count: () => Promise.resolve(1) } as unknown as Repository<Message>,
      { get: () => ({ listMessageTemplates, sendTextMessage }) } as unknown as EngineRegistry,
    );
    await service.watch('b1', 's1', 'intro', 'en', '919876543210');
  });

  afterEach(() => ds.destroy());

  const approved = { name: 'intro', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [] };

  it('keeps what was saved while it waited for Meta', async () => {
    listMessageTemplates.mockImplementation(async () => {
      await service.watch('b1', 's1', 'offer', 'en', '919876543210');
      await settings.update({ businessId: 'b1' }, { metaCatalogId: '42' });
      return [approved];
    });
    await service.tick();

    const row = await settings.findOneByOrFail({ businessId: 'b1' });
    expect(row.metaCatalogId).toBe('42');
    expect(row.autoTests?.map(t => [t.name, t.state])).toEqual([
      ['intro', 'sent'],
      ['offer', 'waiting'],
    ]);
  });

  it('leaves a test waiting when it was asked for again meanwhile', async () => {
    listMessageTemplates.mockImplementation(async () => {
      const row = await settings.findOneByOrFail({ businessId: 'b1' });
      row.autoTests![0].createdAt = new Date(Date.now() + 1000).toISOString();
      await settings.save(row);
      return [approved];
    });
    await service.tick();
    expect((await settings.findOneByOrFail({ businessId: 'b1' })).autoTests?.[0].state).toBe('waiting');
  });
});
