import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseContacts } from './reviewContacts.ts';

test('nobody is asked twice, and lines without a usable number are kept for correction', () => {
  const { contacts, unread } = parseContacts(
    'Ravi Shah, 919876543210\n\n+91 98765 43210, Ravi again\n919812345678\nMeena, 98765\nTwo 919876543210 919812345678',
  );
  assert.deepEqual(
    contacts.map(c => [c.name, c.phone]),
    [
      ['Ravi Shah', '919876543210'],
      ['', '919812345678'],
    ],
  );
  assert.deepEqual(unread, ['Meena, 98765', 'Two 919876543210 919812345678']);
});
