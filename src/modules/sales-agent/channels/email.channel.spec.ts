import { spawnSync } from 'node:child_process';

describe('reading replies', () => {
  // In its own process: the old parser overflowed the stack outside its promise, which ends the process.
  it('survives an email with thousands of nested address groups', () => {
    const script = `
      const raw = 'From: a@b.com\\r\\nTo: ' + 'a: '.repeat(5000) + 'x@y.com\\r\\nSubject: s\\r\\n\\r\\nhello';
      require('mailparser').simpleParser(Buffer.from(raw)).then(m => process.stdout.write(m.text.trim()));`;
    const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    expect(res.stderr).toBe('');
    expect(res.stdout).toBe('hello');
  });
});
