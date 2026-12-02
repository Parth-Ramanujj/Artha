import { MigrationInterface, QueryRunner, TableColumnOptions, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

const createdAt: TableColumnOptions = { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' };
const updatedAt: TableColumnOptions = { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' };
const uuidRef = (name: string, nullable = false): TableColumnOptions => ({
  name,
  type: 'varchar',
  length: '36',
  isNullable: nullable,
});

interface OldHire {
  id?: string;
  agentId?: string;
  keyPrefix?: string;
  days?: number;
  months?: number;
  price?: number;
  setupFee?: number;
  startsAt?: string;
  endsAt?: string;
}

/**
 * AI Workforce resellers: partners, the customers they create, and every agent hire. Hires the
 * dashboard used to keep in each business's settings.agentHires are copied into the new table.
 */
export class AddWorkforcePartners1790700000000 implements MigrationInterface {
  name = 'AddWorkforcePartners1790700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'workforce_partners',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          uuidRef('businessId'),
          { name: 'name', type: 'varchar', length: '100' },
          { name: 'contact', type: 'varchar', length: '150', isNullable: true },
          { name: 'maxCustomers', type: 'integer', default: 10 },
          { name: 'discountPct', type: 'integer', default: 40 },
          { name: 'agentPrices', type: 'text', isNullable: true },
          { name: 'allowedAgents', type: 'text', isNullable: true },
          { name: 'isActive', type: 'boolean', default: true },
          createdAt,
          updatedAt,
        ],
        indices: [{ name: 'UQ_workforce_partners_business', columnNames: ['businessId'], isUnique: true }],
      }),
      true,
    );

    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'workforce_customers',
        columns: [
          { ...uuidRef('businessId'), isPrimary: true },
          uuidRef('partnerId'),
          { name: 'name', type: 'varchar', length: '100' },
          { name: 'externalId', type: 'varchar', length: '100', isNullable: true },
          createdAt,
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'workforce_customers',
      new TableIndex({ name: 'IDX_workforce_customers_partner', columnNames: ['partnerId'] }),
    );
    await queryRunner.createIndex(
      'workforce_customers',
      new TableIndex({
        name: 'UQ_workforce_customers_partner_external',
        columnNames: ['partnerId', 'externalId'],
        isUnique: true,
      }),
    );

    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'workforce_hires',
        columns: [
          { ...uuidRef('id'), isPrimary: true },
          uuidRef('partnerId', true),
          uuidRef('customerBusinessId'),
          { name: 'agentId', type: 'varchar', length: '20' },
          { name: 'keyPrefix', type: 'varchar', length: '12' },
          { name: 'days', type: 'integer' },
          { name: 'price', type: 'integer', default: 0 },
          { name: 'setupFee', type: 'integer', default: 0 },
          { name: 'wholesaleCharged', type: 'integer', default: 0 },
          { name: 'startsAt', type: 'datetime' },
          { name: 'endsAt', type: 'datetime' },
          { name: 'stoppedAt', type: 'datetime', isNullable: true },
          createdAt,
          updatedAt,
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'workforce_hires',
      new TableIndex({ name: 'IDX_workforce_hires_partner', columnNames: ['partnerId'] }),
    );
    await queryRunner.createIndex(
      'workforce_hires',
      new TableIndex({ name: 'IDX_workforce_hires_customer', columnNames: ['customerBusinessId'] }),
    );

    await this.copyOldHires(queryRunner);
  }

  private async copyOldHires(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('businesses'))) return;
    const isPg = queryRunner.connection.options.type === 'postgres';
    const rows = (await queryRunner.query('SELECT id, settings FROM businesses')) as {
      id: string;
      settings: string | Record<string, unknown> | null;
    }[];
    for (const row of rows) {
      let settings: Record<string, unknown> | null;
      try {
        settings = (typeof row.settings === 'string' ? JSON.parse(row.settings) : row.settings) as Record<
          string,
          unknown
        > | null;
      } catch {
        continue; // unreadable settings: nothing to copy
      }
      const hires = Array.isArray(settings?.agentHires) ? (settings.agentHires as OldHire[]) : [];
      for (const h of hires) {
        if (!h.id || !h.agentId || !h.startsAt || !h.endsAt) continue;
        const exists = (await queryRunner.query(`SELECT id FROM workforce_hires WHERE id = ${isPg ? '$1' : '?'}`, [
          h.id,
        ])) as unknown[];
        if (exists.length) continue;
        const date = (v: string) => (isPg ? new Date(v) : new Date(v).toISOString());
        // Plain SQL with only the columns this migration created: going through the entity would also
        // write columns that later migrations add, which do not exist yet when this one runs.
        const values: Record<string, unknown> = {
          id: h.id,
          partnerId: null,
          customerBusinessId: row.id,
          agentId: h.agentId.slice(0, 20),
          keyPrefix: (h.keyPrefix ?? '').slice(0, 12),
          days: h.days || (h.months ?? 1) * 30,
          price: Math.round(h.price ?? 0),
          setupFee: Math.round(h.setupFee ?? 0),
          wholesaleCharged: 0,
          startsAt: date(h.startsAt),
          endsAt: date(h.endsAt),
        };
        const cols = Object.keys(values);
        const names = cols.map(c => (isPg ? `"${c}"` : c)).join(', ');
        const marks = cols.map((_, n) => (isPg ? `$${n + 1}` : '?')).join(', ');
        await queryRunner.query(`INSERT INTO workforce_hires (${names}) VALUES (${marks})`, Object.values(values));
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('workforce_hires', true);
    await queryRunner.dropTable('workforce_customers', true);
    await queryRunner.dropTable('workforce_partners', true);
  }
}
