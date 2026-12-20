import { createHash, randomUUID } from 'crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';

/** Every column read here is text; empty ones are null or ''. */
type Row = Record<string, string>;
type Patch = Record<string, string | null>;
type Details = Record<string, unknown>;

/** The plain leads made from a first message; leads for a named service may stand next to each other. */
const FRESH_LEAD = `"mainService" = 'general' AND "status" = 'new'`;
/** Furthest along first: the one kept of several. A "stop" always wins. */
const RANK = ['opted_out', 'lost', 'replied', 'contacted', 'queued', 'write_failed', 'new', 'found'];
const ENDED = ['opted_out', 'lost'];
const REACHED = [...ENDED, 'replied', 'contacted'];

/** JSON columns come back as text from SQLite and as a value from Postgres. Empty or broken text reads as null. */
const parsed = <T>(json: unknown): T | null => {
  if (typeof json !== 'string') return (json ?? null) as T | null;
  try {
    return json ? (JSON.parse(json) as T) : null;
  } catch {
    return null;
  }
};
const time = (value: string) => new Date(value).getTime() || 0;
const oldestFirst = (a: Row, b: Row) => time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : 1);
const groupsBy = (rows: Row[], key: (r: Row) => string): Row[][] => {
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups.values()].filter(g => g.length > 1);
};

/**
 * One fresh lead per chat and one sales prospect per phone (or per email, for those without a phone), kept so by the
 * database from now on. Duplicates already there become one row: it takes over what the others knew, and a copy of
 * each removed row stays in it (leads: `metadata.merged`; prospects: a `prospect_merged` activity whose id is the old
 * prospect id, so the unsubscribe links in emails they already got keep working).
 */
export class MergeDuplicatePeople1793100000000 implements MigrationInterface {
  name = 'MergeDuplicatePeople1793100000000';

  public async up(q: QueryRunner): Promise<void> {
    await this.mergeLeads(q);
    await this.mergeProspects(q);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_workflow_leads_fresh" ON "workflow_leads" ("businessId", "chatId") WHERE ${FRESH_LEAD}`,
    );
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_sales_prospects_phone" ON "sales_agent_prospects" ("businessId", "phone") WHERE "phone" <> ''`,
    );
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_sales_prospects_email" ON "sales_agent_prospects" ("businessId", "email") WHERE "phone" = '' AND "email" <> ''`,
    );
  }

  /** Only the rule goes. Merged rows stay merged: people may have worked on them since. Their copies are kept. */
  public async down(q: QueryRunner): Promise<void> {
    for (const name of ['UQ_workflow_leads_fresh', 'UQ_sales_prospects_phone', 'UQ_sales_prospects_email']) {
      await q.query(`DROP INDEX IF EXISTS "${name}"`);
    }
  }

  private run(q: QueryRunner, sql: string, values: unknown[] = []): Promise<Row[]> {
    let n = 0;
    const postgres = q.connection.options.type === 'postgres';
    return q.query(
      sql.replace(/\?/g, () => (postgres ? `$${++n}` : '?')),
      values,
    ) as Promise<Row[]>;
  }

  private async set(q: QueryRunner, table: string, id: string, patch: Patch): Promise<void> {
    const names = Object.keys(patch);
    if (!names.length) return;
    const values = [...Object.values(patch), id];
    await this.run(q, `UPDATE "${table}" SET ${names.map(n => `"${n}" = ?`).join(', ')} WHERE "id" = ?`, values);
  }

  private async mergeLeads(q: QueryRunner): Promise<void> {
    const rows = await this.run(q, `SELECT * FROM "workflow_leads" WHERE ${FRESH_LEAD}`);
    for (const group of groupsBy(rows, r => `${r.businessId} ${r.chatId}`)) {
      const [keep, ...rest] = group.sort(oldestFirst);
      const patch: Patch = {};
      const blanks = ['sessionId', 'customerPhone', 'customerName', 'pincode', 'city', 'state'];
      for (const field of [...blanks, 'conversationId', 'firstMessage', 'workflowId']) {
        const from = keep[field] ? undefined : rest.find(r => r[field]);
        if (from) patch[field] = from[field];
      }
      // What a person chose counts before what the AI guessed.
      const judged = group.find(r => r.classifiedBy === 'manual') ?? group.find(r => r.classifiedBy);
      if (judged && judged !== keep) {
        for (const f of ['temperature', 'interest', 'classifiedBy', 'classificationReason']) patch[f] = judged[f];
      }
      const merged = rest.map(r => ({ ...r, metadata: parsed<Details | null>(r.metadata) }));
      patch.metadata = JSON.stringify({ ...parsed<Details | null>(keep.metadata), merged });
      await this.set(q, 'workflow_leads', keep.id, patch);
      for (const { id } of rest) {
        await this.run(q, `UPDATE "ai_calls" SET "leadId" = ? WHERE "leadId" = ?`, [keep.id, id]);
        await this.run(q, `DELETE FROM "workflow_leads" WHERE "id" = ?`, [id]);
      }
    }
  }

  private async mergeProspects(q: QueryRunner): Promise<void> {
    const rows = await this.run(q, `SELECT * FROM "sales_agent_prospects" WHERE "phone" <> '' OR "email" <> ''`);
    rows.sort(oldestFirst);
    // One without a phone is the person with the same email. Two phones with one email stay two: branches share those.
    const phoneOf = new Map<string, string>();
    for (const r of rows) {
      const key = `${r.businessId} ${r.email}`;
      if (r.phone && r.email && !phoneOf.has(key)) phoneOf.set(key, r.phone);
    }
    const person = (r: Row) => `${r.businessId} ${r.phone || phoneOf.get(`${r.businessId} ${r.email}`) || r.email}`;
    for (const group of groupsBy(rows, person)) {
      group.sort((a, b) => RANK.indexOf(a.status) - RANK.indexOf(b.status) || oldestFirst(a, b));
      await this.mergePerson(q, group[0], group.slice(1));
    }
  }

  private async mergePerson(q: QueryRunner, keep: Row, rest: Row[]): Promise<void> {
    const patch: Patch = {};
    for (const field of ['companyId', 'name', 'companyName', 'title', 'phone', 'email', 'channel', 'dealId']) {
      const from = keep[field] ? undefined : rest.find(r => r[field]);
      if (from) patch[field] = from[field];
    }
    const email = patch.email ?? keep.email;
    const otherEmails = [...new Set(rest.map(r => r.email).filter(e => e && e !== email))];
    const notes = [
      ...new Set([keep, ...rest].map(r => r.notes).filter(Boolean)),
      ...otherEmails.map(e => `Also: ${e}`),
    ];
    patch.notes = notes.join('\n');

    const ids = [keep.id, ...rest.map(r => r.id)];
    const marks = ids.map(() => '?').join(', ');
    const sent = await this.run(
      q,
      `SELECT "id" FROM "sales_agent_outbox" WHERE "status" = 'sent' AND "kind" = 'sequence' AND "prospectId" IN (${marks})`,
      ids,
    );
    // One of them was written to already: the first message waiting for another would be a second first message.
    const alreadyReached = !!sent.length && !REACHED.includes(keep.status);
    if (alreadyReached) patch.status = 'contacted';
    const stopAll = alreadyReached || ENDED.includes(keep.status);
    await this.run(
      q,
      `UPDATE "sales_agent_outbox" SET "status" = 'cancelled', "error" = 'this lead was there twice'
       WHERE "status" IN ('pending_review', 'approved') AND "prospectId" IN (${marks})${stopAll ? '' : ' AND "prospectId" <> ?'}`,
      stopAll ? ids : [...ids, keep.id],
    );
    await this.mergeChats(q, keep, ids, marks);
    await this.moveActivity(q, keep, rest);

    for (const r of rest) {
      await this.run(q, `UPDATE "sales_agent_outbox" SET "prospectId" = ? WHERE "prospectId" = ?`, [keep.id, r.id]);
      await this.run(q, `DELETE FROM "sales_agent_prospects" WHERE "id" = ?`, [r.id]);
      await this.log(q, keep.businessId, 'prospect_merged', { prospectId: keep.id, row: r }, r.id);
    }
    if (keep.status === 'opted_out' && otherEmails.length) {
      const keys = otherEmails.map(e =>
        createHash('sha256').update(`${keep.businessId}:${e.trim().toLowerCase()}`).digest('hex'),
      );
      await this.log(q, keep.businessId, 'do_not_contact', { keys });
    }
    await this.set(q, 'sales_agent_prospects', keep.id, patch);
  }

  /** A prospect has one chat: the messages of all go into it in the order they were written. */
  private async mergeChats(q: QueryRunner, keep: Row, ids: string[], marks: string): Promise<void> {
    const chats = await this.run(q, `SELECT * FROM "sales_agent_conversations" WHERE "prospectId" IN (${marks})`, ids);
    if (!chats.length) return;
    const main = chats.find(c => c.prospectId === keep.id) ?? chats.sort(oldestFirst)[0];
    const thread = chats.flatMap(c => parsed<Row[]>(c.thread) ?? []).sort((a, b) => time(a.at) - time(b.at));
    for (const c of chats.filter(x => x !== main)) {
      await this.run(q, `DELETE FROM "sales_agent_conversations" WHERE "id" = ?`, [c.id]);
    }
    const patch: Patch = { prospectId: keep.id, thread: JSON.stringify(thread) };
    if (!ENDED.includes(keep.status) && chats.some(c => c.status === 'needs_human')) patch.status = 'needs_human';
    await this.set(q, 'sales_agent_conversations', main.id, patch);
  }

  private async moveActivity(q: QueryRunner, keep: Row, rest: Row[]): Promise<void> {
    const old = new Set(rest.map(r => r.id));
    const notes = await this.run(
      q,
      `SELECT "id", "details" FROM "sales_agent_activity" WHERE "businessId" = ? AND "type" IN ('opt_out', 'escalation')`,
      [keep.businessId],
    );
    for (const n of notes) {
      const details = parsed<Details>(n.details) ?? {};
      if (!old.has(details.prospectId as string)) continue;
      const moved = JSON.stringify({ ...details, prospectId: keep.id });
      await this.set(q, 'sales_agent_activity', n.id, { details: moved });
    }
  }

  private async log(q: QueryRunner, businessId: string, type: string, details: Details, id: string = randomUUID()) {
    await this.run(
      q,
      `INSERT INTO "sales_agent_activity" ("id", "businessId", "type", "details") VALUES (?, ?, ?, ?)`,
      [id, businessId, type, JSON.stringify(details)],
    );
  }
}
