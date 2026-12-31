import { DataSource } from 'typeorm';
import { Deal } from '../../../modules/conversation/entities/deal.entity';
import { AddBusinesses1786000000000 } from '../1786000000000-AddBusinesses';
import { AddConversationsAndContacts1786200000001 } from '../1786200000001-AddConversationsAndContacts';
import { AddConversationFeatures1786700000000 } from '../1786700000000-AddConversationFeatures';
import { AddDealsAndAiAgents1786970000000 } from '../1786970000000-AddDealsAndAiAgents';
import { ClearInventedDealOwner1792900000000 } from '../1792900000000-ClearInventedDealOwner';

describe('ClearInventedDealOwner migration', () => {
  let ds: DataSource;
  const migration = new ClearInventedDealOwner1792900000000();

  beforeEach(async () => {
    // With the entity, as in the app: TypeORM then sets updatedAt by itself on an update.
    ds = await new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Deal] }).initialize();
    const runner = ds.createQueryRunner();
    await new AddBusinesses1786000000000().up(runner);
    await new AddConversationsAndContacts1786200000001().up(runner);
    await new AddConversationFeatures1786700000000().up(runner);
    await new AddDealsAndAiAgents1786970000000().up(runner);
    await ds.query(`INSERT INTO "businesses" ("id","name","slug") VALUES ('main','Default','default')`);
  });

  afterEach(() => ds.destroy());

  const deal = (id: string, businessId: string, assignedTo: string) =>
    ds.query(
      `INSERT INTO "deals" ("id","businessId","title","contactName","contactPhone","assignedTo","updatedAt") VALUES (?,?,'t','n','1',?,'2026-01-01')`,
      [id, businessId, assignedTo],
    );
  const rule = (businessId: string, agents: string[]) =>
    ds.query(`INSERT INTO "assignment_rules" ("id","businessId","name","agents") VALUES (?,?,'r',?)`, [
      businessId,
      businessId,
      JSON.stringify(agents),
    ]);
  const owners = async () => {
    const rows = await ds.query<{ id: string; assignedTo: string }[]>(`SELECT "id", "assignedTo" FROM "deals"`);
    return Object.fromEntries(rows.map(r => [r.id, r.assignedTo]));
  };

  it('clears only the exact invented name, only where no one on the staff has it, and leaves updatedAt', async () => {
    await deal('invented', 'a', 'Amit Shah');
    await deal('other', 'a', 'Amit Shah Jr');
    await deal('by-rule', 'b', 'Amit Shah');
    await deal('by-chat', 'c', 'Amit Shah');
    await deal('by-key', 'd', 'Amit Shah');
    await rule('a', ['Priya']);
    await rule('b', ['Priya', 'Amit Shah']);
    await ds.query(
      `INSERT INTO "conversations" ("id","businessId","sessionId","chatId","assignedName") VALUES ('c','c','s','1@c.us','Amit Shah')`,
    );
    await ds.query(`CREATE TABLE "api_keys" ("name" varchar, "businessId" varchar)`);
    await ds.query(`INSERT INTO "api_keys" VALUES ('Amit Shah (Sales)', 'd')`);

    const runner = ds.createQueryRunner();
    await migration.up(runner);
    await migration.up(runner);
    await migration.down();

    expect(await owners()).toEqual({
      invented: 'Unassigned',
      other: 'Amit Shah Jr',
      'by-rule': 'Amit Shah',
      'by-chat': 'Amit Shah',
      'by-key': 'Amit Shah',
    });
    expect(await ds.query(`SELECT DISTINCT "updatedAt" FROM "deals"`)).toEqual([{ updatedAt: '2026-01-01' }]);
  });

  it("treats the platform admin's three business ids as one", async () => {
    await deal('old', '', 'Amit Shah');
    await deal('new', 'main', 'Amit Shah');
    await deal('customer', 'a', 'Amit Shah');
    await rule('main', ['Amit Shah']);
    await migration.up(ds.createQueryRunner());
    expect(await owners()).toEqual({ old: 'Amit Shah', new: 'Amit Shah', customer: 'Unassigned' });
  });
});
