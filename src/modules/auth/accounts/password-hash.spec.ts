import { hashPassword, verifyPassword } from './password-hash';

describe('password hash', () => {
  it('accepts the right password only, with a new salt every time', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse batterY', a)).toBe(false);
  });

  it('rejects malformed or tampered hashes without throwing', async () => {
    const good = await hashPassword('another password');
    for (const bad of ['', 'plain', 'bcrypt$x$y', good.replace('$32768$', '$1048576$'), `${good.slice(0, -8)}AAAA`])
      expect(await verifyPassword('another password', bad)).toBe(false);
  });
});
