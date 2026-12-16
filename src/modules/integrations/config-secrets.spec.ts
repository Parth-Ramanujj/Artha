import { DataSource } from 'typeorm';
import { Business } from '../business/entities/business.entity';
import { SECRET_MASK } from './config-secrets';
import { Integration } from './entities/integration.entity';
import { IntegrationController } from './integration.controller';
import { IntegrationService } from './integration.service';

describe('saved passwords and keys of an integration', () => {
  const caller = { businessId: 'biz' };
  const smtp = { host: 'smtp.example.com', username: 'u@example.com', password: 'pa55', fromAddress: 'u@example.com' };
  const oldKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  let ds: DataSource;
  let service: IntegrationService;
  let controller: IntegrationController;
  const stored = async (id: string) => {
    const rows: { config: string }[] = await ds.query('select config from integrations where id = ?', [id]);
    return rows[0].config;
  };

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-only-key';
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Integration, Business],
      synchronize: true,
    });
    await ds.initialize();
    service = new IntegrationService(ds.getRepository(Integration));
    controller = new IntegrationController(service);
  });
  afterEach(async () => {
    await ds.destroy();
    if (oldKey === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = oldKey;
  });

  it('never leave the server in any answer', async () => {
    const made = await controller.create(caller, { type: 'email_smtp', name: 'Mail', config: smtp });
    await service.create('biz', { type: 'email_brevo', name: 'Brevo', config: { apiKey: 'xkeysib-1' } });
    const answers = [
      made,
      await controller.findAll(caller),
      await controller.findOne(caller, made.id),
      await controller.update(caller, made.id, { name: 'Mail 2' }),
      await controller.disconnect(caller, made.id),
    ];
    expect(JSON.stringify(answers)).not.toMatch(/pa55|xkeysib-1|v1\./);
    expect(made.config).toEqual({ ...smtp, password: SECRET_MASK });
  });

  it('stay usable on the server and are encrypted in the database', async () => {
    const { id } = await service.create('biz', { type: 'email_smtp', name: 'Mail', config: smtp });
    expect(await stored(id)).not.toContain('pa55');
    expect((await service.findOne(id, 'biz')).config?.password).toBe('pa55');
  });

  it('are kept when the form sends the mask back, and replaced when it sends a new one', async () => {
    const { id } = await service.create('biz', { type: 'email_smtp', name: 'Mail', config: smtp });
    const save = (password: string) =>
      controller.update(caller, id, { config: { ...smtp, host: 'smtp2.example.com', password } });
    await save(SECRET_MASK);
    expect((await service.findOne(id, 'biz')).config).toMatchObject({ host: 'smtp2.example.com', password: 'pa55' });
    await save('new-one');
    expect((await service.findOne(id, 'biz')).config?.password).toBe('new-one');
    await expect(save(`${SECRET_MASK}x`)).rejects.toThrow('Type the whole password again');
  });

  it('saved in plain text before are still read', async () => {
    const { id } = await service.create('biz', { type: 'email_smtp', name: 'Mail', config: smtp });
    await ds.query('update integrations set config = ? where id = ?', [JSON.stringify(smtp), id]);
    expect((await service.findOne(id, 'biz')).config?.password).toBe('pa55');
  });
});
