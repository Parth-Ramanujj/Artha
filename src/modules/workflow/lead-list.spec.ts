import { DataSource } from 'typeorm';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { Agent } from './entities/agent.entity';
import { Lead, LeadStatus, LeadTemperature } from './entities/lead.entity';
import { LeadService } from './lead.service';
import { WorkflowController } from './workflow.controller';

describe('lead list paging, filters and counts (real queries)', () => {
  let ds: DataSource;
  let controller: WorkflowController;
  const key = { businessId: 'biz' } as ApiKey;

  beforeAll(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Lead, Agent, FollowupAttempt],
      synchronize: true,
    }).initialize();
    const service = new LeadService(ds.getRepository(Lead), ds.getRepository(Agent), ds.getRepository(FollowupAttempt));
    controller = new WorkflowController({} as never, {} as never, undefined, service);
    const row = (i: number, extra: Partial<Lead> = {}) =>
      ds.getRepository(Lead).create({
        leadNumber: `LD-${i}`,
        businessId: 'biz',
        sessionId: i % 2 ? 'num-1' : 'num-2',
        chatId: `9190000${String(i).padStart(5, '0')}@c.us`,
        customerPhone: `9190000${String(i).padStart(5, '0')}`,
        customerName: `Customer ${i}`,
        mainService: 'general',
        selectedService: 'whatsapp_enquiry',
        pincode: '',
        status: LeadStatus.NEW,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        ...extra,
      });
    await ds
      .getRepository(Lead)
      .save(
        [
          ...Array.from({ length: 600 }, (_, i) => row(i)),
          row(600, { customerName: 'Ravi 100%', status: LeadStatus.LOST, temperature: LeadTemperature.HOT }),
          row(601, { createdAt: new Date('2026-12-01T00:00:00Z'), temperature: LeadTemperature.HOT }),
          row(602, { businessId: 'other', customerName: 'Ravi Other' }),
        ],
        { chunk: 50 },
      );
    const attempt = { ruleId: 'r', conversationId: 'c', sessionId: 'num-2', chatId: '919000000600@c.us' };
    await ds.getRepository(FollowupAttempt).save([
      { ...attempt, businessId: 'biz', sentAt: new Date() },
      { ...attempt, businessId: 'other', sentAt: new Date(), chatId: '919000000001@c.us' },
    ]);
  });
  afterAll(() => ds.destroy());

  const page = async (limit: string, offset: string, search?: string, status?: string, temperature?: string) =>
    (await controller.listLeads(key, status, temperature, search, limit, offset)) as { data: Lead[]; total: number };

  it('still answers a plain array of at most 500 when no paging is asked for', async () => {
    const all = await controller.listLeads(key);
    expect(Array.isArray(all)).toBe(true);
    expect(all).toHaveLength(500);
  });

  it('pages through every lead once', async () => {
    const pages = await Promise.all(['0', '250', '500'].map(offset => page('250', offset)));
    expect(pages.map(p => p.total)).toEqual([602, 602, 602]);
    expect(new Set(pages.flatMap(p => p.data.map(l => l.id))).size).toBe(602);
    expect(pages[0].data[0].leadNumber).toBe('LD-601');
  });

  it('filters on the server, and takes % in a search as text', async () => {
    expect((await page('10', '0', 'RAVI')).data).toMatchObject([{ leadNumber: 'LD-600' }]);
    expect((await page('10', '0', '0%')).total).toBe(1);
    expect((await page('10', '0', '919000000599')).total).toBe(1);
    expect((await page('10', '0', 'ld-60', 'new', 'hot')).data).toMatchObject([{ leadNumber: 'LD-601' }]);
    await expect(page('10', '0', undefined, undefined, 'boiling')).rejects.toThrow('Invalid lead temperature');
  });

  it('counts all leads of the business', async () => {
    expect(await controller.leadStats(key, '2026-12-01T00:00:00Z')).toEqual({
      total: 602,
      byStatus: { new: 601, lost: 1 },
      byTemperature: { hot: 2 },
      newSince: 1,
      followupSent: 1,
    });
    await expect(controller.leadStats(key, 'abc')).rejects.toThrow('since must be a date');
  });
});
