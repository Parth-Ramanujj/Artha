import { DataSource, EntityMetadata, QueryRunner } from 'typeorm';
import { DateUtils } from 'typeorm/util/DateUtils';
import { isMissingTableError } from '../../common/utils/db-errors';
import { isSafeSessionName } from '../../common/utils/path-safety';

export type BackupRow = Record<string, unknown>;
/** Rows per table. The first tables ever exported kept a key of their own; every other one goes by its table name. */
export type BackupTables = Record<string, BackupRow[] | undefined>;

const KEY_OF: Record<string, string> = {
  message_batches: 'messageBatches',
  baileys_stored_messages: 'baileysStoredMessages',
  lid_mappings: 'lidMappings',
  plugin_instances: 'pluginInstances',
  conversation_mappings: 'conversationMappings',
  ingress_events: 'ingressEvents',
  webhook_delivery_failures: 'webhookDeliveryFailures',
  integration_delivery_failures: 'integrationDeliveryFailures',
  status_updates: 'statusUpdates',
};
/** In every backup ever made, so one of these missing from a file means it was empty. */
const ALWAYS = ['sessions', 'webhooks', 'messages', 'templates', ...Object.keys(KEY_OF)];
const keyOf = (table: string) => KEY_OF[table] ?? table;

/** Every table of the data database, each after the tables it refers to. */
function tablesOf(db: DataSource): string[] {
  const order = new Set<string>();
  const add = (entity: EntityMetadata) => {
    if (order.has(entity.tableName)) return;
    for (const { referencedEntityMetadata: parent } of entity.foreignKeys) if (parent !== entity) add(parent);
    order.add(entity.tableName);
  };
  db.entityMetadatas.forEach(add);
  return [...order];
}

/** Reads every table. One that does not exist yet (older schema) is named in `skipped`; any other error is thrown. */
export async function exportTables(
  db: DataSource,
): Promise<{ tables: Record<string, BackupRow[]>; counts: Record<string, number>; skipped: string[] }> {
  const tables: Record<string, BackupRow[]> = {};
  const skipped: string[] = [];
  // Children first: a row added meanwhile can then not refer to a parent that was read too early to hold it.
  for (const table of tablesOf(db).reverse()) {
    try {
      tables[keyOf(table)] = await db.query<BackupRow[]>(`SELECT * FROM "${table}"`);
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      skipped.push(table);
      tables[keyOf(table)] = [];
    }
  }
  // Postgres keeps its search index in a column of this table; the server makes it again.
  for (const row of tables.messages ?? []) delete row.body_ts;
  const counts = Object.fromEntries(Object.entries(tables).map(([key, rows]) => [key, rows.length]));
  return { tables, counts, skipped };
}

/**
 * Replaces the tables with those of the backup, inside the caller's transaction. Any entry in `warnings` means
 * something could not be restored, and the caller must roll back. Tables an older backup does not know stay as they
 * are, named in `notices`.
 */
export async function importTables(
  runner: QueryRunner,
  backup: BackupTables,
): Promise<{ counts: Record<string, number>; warnings: string[]; notices: string[] }> {
  const warnings: string[] = [];
  const notices: string[] = [];
  const counts: Record<string, number> = {};
  const postgres = runner.connection.options.type === 'postgres';
  const all = tablesOf(runner.connection);
  const known = new Set(all.map(keyOf));
  for (const [key, rows] of Object.entries(backup)) {
    if (rows?.length && !known.has(key)) warnings.push(`This version has no table for "${key}" (${rows.length} rows)`);
  }

  const columnsOf = new Map<string, Map<string, string>>();
  for (const table of all) {
    const found = (await runner.query(
      // Not runner.getTable(): on Postgres it needs a table of TypeORM's own for generated columns, which is not made here.
      postgres
        ? `SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`
        : `SELECT name, type FROM pragma_table_info(?)`,
      [table],
    )) as { name: string; type: string }[];
    if (found.length) columnsOf.set(table, new Map(found.map(c => [c.name, c.type])));
    else if (backup[keyOf(table)]?.length) warnings.push(`This database has no table "${table}" yet`);
  }
  const replaced = all.filter(t => columnsOf.has(t) && (backup[keyOf(t)] || ALWAYS.includes(t)));
  const left = all.filter(t => columnsOf.has(t) && !replaced.includes(t));
  if (left.length) notices.push(`Not in this backup, so left as they are: ${left.join(', ')}`);
  for (const table of [...replaced].reverse()) await runner.query(`DELETE FROM "${table}"`);

  const unknown = new Set<string>();
  for (const table of replaced) {
    const columns = columnsOf.get(table)!;
    const key = keyOf(table);
    counts[key] = 0;
    for (const row of backup[key] ?? []) {
      // The name becomes a folder of the WhatsApp engine, so an unchecked one could leave its place on the disk.
      if (table === 'sessions' && !isSafeSessionName(row.name)) {
        warnings.push(`Skipped session ${String(row.id)}: unsafe name ${JSON.stringify(row.name)}`);
        continue;
      }
      // A column the file does not have takes the default of the database.
      const names = Object.keys(row).filter(name => {
        if (columns.has(name) && columns.get(name) !== 'tsvector') return true;
        if (row[name] != null && name !== 'body_ts') unknown.add(`${table}.${name}`);
        return false;
      });
      const values = names.map(name => toDriver(row[name], columns.get(name)!, postgres));
      const marks = names.map((_, i) => (postgres ? `$${i + 1}` : '?')).join(', ');
      try {
        await runner.query(`INSERT INTO "${table}" (${names.map(n => `"${n}"`).join(', ')}) VALUES (${marks})`, values);
        counts[key]++;
      } catch (err) {
        warnings.push(`Failed to import ${table} ${JSON.stringify(row.id)}: ${String(err)}`);
        // Postgres refuses everything after the first error of a transaction: more lines would only repeat this one.
        if (postgres) return { counts, warnings, notices };
      }
    }
  }
  if (unknown.size) notices.push(`This version has no such columns, so they were left out: ${[...unknown].join(', ')}`);
  return { counts, warnings, notices };
}

/** A value from a backup of either database, in the form this one takes. Times without a zone are UTC (SQLite). */
function toDriver(value: unknown, type: string, postgres: boolean): unknown {
  if (value == null) return null;
  if (typeof value === 'string' && /^(datetime|timestamp)/i.test(type)) {
    const iso = value.includes('T');
    if (postgres) return new Date(iso ? value : `${value.replace(' ', 'T')}Z`);
    return iso ? DateUtils.mixedDateToUtcDatetimeString(value) : value;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return typeof value === 'boolean' && !postgres ? Number(value) : value;
}
