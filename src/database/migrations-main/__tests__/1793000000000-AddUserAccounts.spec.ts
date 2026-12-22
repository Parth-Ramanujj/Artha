import { DataSource } from 'typeorm';
import { CreateAuthAuditTables1779900000000 } from '../1779900000000-CreateAuthAuditTables';
import { AddUserAccounts1793000000000 } from '../1793000000000-AddUserAccounts';

describe('AddUserAccounts migration', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [], synchronize: false });
    await ds.initialize();
    await new CreateAuthAuditTables1779900000000().up(ds.createQueryRunner());
  });
  afterEach(() => ds.destroy());

  it('adds the accounts table and the key link, runs twice safely, and reverts cleanly', async () => {
    const qr = ds.createQueryRunner();
    const migration = new AddUserAccounts1793000000000();
    await migration.up(qr);
    await migration.up(qr);

    await qr.query("INSERT INTO user_accounts (id, loginId, name, passwordHash) VALUES ('a', 'ramesh', 'R', 'h')");
    await expect(
      qr.query("INSERT INTO user_accounts (id, loginId, name, passwordHash) VALUES ('b', 'ramesh', 'X', 'h')"),
    ).rejects.toThrow(/UNIQUE/);
    expect(await qr.query("SELECT role, isActive, failedLogins FROM user_accounts WHERE id = 'a'")).toEqual([
      { role: 'operator', isActive: 1, failedLogins: 0 },
    ]);
    await qr.query("INSERT INTO api_keys (id, name, keyHash, keyPrefix) VALUES ('k1', 'key', 'h1', 'p')");
    await qr.query(
      "INSERT INTO api_keys (id, name, keyHash, keyPrefix, accountId) VALUES ('k2', 'login', 'h2', 'p', 'a')",
    );

    await migration.down(qr);
    expect(await qr.hasTable('user_accounts')).toBe(false);
    expect(await qr.hasColumn('api_keys', 'accountId')).toBe(false);
    // Ordinary keys survive; login sessions go with their accounts.
    expect(await qr.query('SELECT id FROM api_keys')).toEqual([{ id: 'k1' }]);
  });
});
