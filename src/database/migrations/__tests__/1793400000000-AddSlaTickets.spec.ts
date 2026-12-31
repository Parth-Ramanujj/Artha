import { DataSource } from 'typeorm';
import { AddSlaTickets1793400000000 } from '../1793400000000-AddSlaTickets';

describe('AddSlaTickets1793400000000', () => {
  it('adds the tickets table and the event columns, and removes them again', async () => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
    await ds.query(
      'CREATE TABLE sla_events (id varchar PRIMARY KEY, businessId varchar NOT NULL, conversationId varchar NOT NULL)',
    );
    const qr = ds.createQueryRunner();
    const migration = new AddSlaTickets1793400000000();
    await migration.up(qr);
    await migration.up(qr); // a second run changes nothing
    const tickets = await qr.getTable('sla_tickets');
    expect(tickets?.indices.find(i => i.name === 'UQ_sla_tickets_openKey')?.isUnique).toBe(true);
    expect(await qr.hasColumn('sla_events', 'sessionId')).toBe(true);
    expect(await qr.hasColumn('sla_events', 'ticketId')).toBe(true);
    await migration.down(qr);
    expect(await qr.hasTable('sla_tickets')).toBe(false);
    expect(await qr.hasColumn('sla_events', 'ticketId')).toBe(false);
    await qr.release();
    await ds.destroy();
  });
});
