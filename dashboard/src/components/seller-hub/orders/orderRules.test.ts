import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byProblem, canMove, canReturn, columnsOf, fieldsOf, fitsKind, fixLink, timeLeft } from './orderRules.ts';
import { REASON_LABEL } from './labels.ts';
import type { ReturnReason } from './types';

const NOW = new Date('2026-12-30T06:00:00Z');
const at = (minutes: number) => timeLeft(new Date(NOW.getTime() + minutes * 60_000).toISOString(), NOW);

test('time left: minutes, then hours, then days, before and after the limit', () => {
  assert.deepEqual(at(59), { text: 'minutes', n: 59 });
  assert.deepEqual(at(60), { text: 'hours', n: 1 });
  assert.deepEqual(at(47 * 60 + 59), { text: 'hours', n: 47 });
  assert.deepEqual(at(48 * 60), { text: 'days', n: 2 });
  assert.deepEqual(at(-1), { text: 'lateMinutes', n: 1 });
  assert.deepEqual(at(-3 * 60), { text: 'lateHours', n: 3 });
  assert.deepEqual(at(-5 * 24 * 60), { text: 'lateDays', n: 5 });
});

test('an order only moves forward, and not after it ended', () => {
  assert.equal(canMove('new', 'delivered'), true);
  assert.equal(canMove('packed', 'packed'), false);
  assert.equal(canMove('shipped', 'packed'), false);
  assert.equal(canMove('returned', 'delivered'), false);
});

test('a return is recorded once, after the order left', () => {
  assert.equal(canReturn({ status: 'packed', returnRecord: null }), false);
  assert.equal(canReturn({ status: 'cancelled', returnRecord: null }), false);
  assert.equal(canReturn({ status: 'delivered', returnRecord: null }), true);
  assert.equal(canReturn({ status: 'rto', returnRecord: null }), true); // the marketplace said so, without a reason
});

test('every reason of the API can be chosen for a return or for an RTO', () => {
  const reasons = Object.keys(REASON_LABEL) as ReturnReason[];
  assert.deepEqual(
    reasons.filter(r => fitsKind(r, 'rto')),
    ['buyer_not_available', 'address_issue', 'refused_at_door', 'other'],
  );
  assert.deepEqual(
    reasons.filter(r => !fitsKind(r, 'return') && !fitsKind(r, 'rto')),
    [],
  );
});

test('the columns the API guessed go to the picker and back', () => {
  const columns = { orderId: 0, sku: 2 };
  const fields = fieldsOf(['Order', 'Colour', 'SKU'], columns);
  assert.deepEqual(fields, ['orderId', null, 'sku']);
  assert.deepEqual(columnsOf(fields), columns);
});

test('a problem that many orders have is listed once', () => {
  const gstin = 'Add your GSTIN in the business details.';
  assert.deepEqual(
    byProblem([
      { id: 'a', orderId: 'A', problems: [gstin, 'This order has no items.'] },
      { id: 'b', orderId: 'B', problems: [gstin] },
    ]).map(p => [p.problem, p.orders.map(o => o.orderId)]),
    [
      [gstin, ['A', 'B']],
      ['This order has no items.', ['A']],
    ],
  );
});

test('each problem leads to the tab that solves it', () => {
  assert.equal(fixLink('Add your GSTIN in the business details.')?.link, 'profile');
  assert.equal(fixLink('Add the legal name of your business in the business details.')?.link, 'profile');
  assert.equal(fixLink('Add the HSN code of KURTI & CO in the catalog.')?.link, 'catalog?q=KURTI%20%26%20CO');
  assert.equal(
    fixLink('The price of K-1 is not known. Add it in the catalog, then import this order again.')?.link,
    'catalog?q=K-1',
  );
  assert.equal(fixLink("Add the buyer's state to the order."), null);
});
