import test from 'node:test';
import assert from 'node:assert/strict';
import { friendlyGoogleError } from './googleErrors.ts';

test('a used-up request limit is not mistaken for a full Drive', () => {
  assert.equal(friendlyGoogleError('Quota exceeded for quota metric Requests').title, 'Google request limit reached');
  assert.notEqual(
    friendlyGoogleError("The user's Drive storage quota has been exceeded.").title,
    'Google request limit reached',
  );
});
