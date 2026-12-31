import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CATALOG,
  DEFAULT_HIREABLE,
  TEAM_BUNDLE,
  WORKFORCE_AGENTS,
  addDays,
  applyCatalog,
  discountFor,
  suggestedPrice,
} from './agents.ts';
import { monthlyCost } from './costs.ts';

const plans = DEFAULT_CATALOG.plans;

test('suggestedPrice charges per day and applies the plan discount', () => {
  assert.equal(suggestedPrice(1000, 30, plans), 1000);
  assert.equal(suggestedPrice(1000, 15, plans), 500);
  assert.equal(suggestedPrice(1000, 90, plans), 2850); // 5% off
  assert.equal(suggestedPrice(1000, 180, plans), 5400); // 10% off
  assert.equal(suggestedPrice(140, 1, plans), 10); // never rounded down to free
  assert.equal(suggestedPrice(0, 30, plans), 0);
});

test('a custom length gets the discount of the longest plan it reaches', () => {
  assert.equal(discountFor(29, plans), 0);
  assert.equal(discountFor(200, plans), 0.1);
  assert.equal(discountFor(400, plans), 0.17);
  // Order of the saved plans does not matter.
  assert.equal(discountFor(100, [...plans].reverse()), 0.05);
});

test('applyCatalog uses saved prices and keeps defaults for agents not in the list', () => {
  const agents = applyCatalog({ ...DEFAULT_CATALOG, agents: [{ id: 'google', monthlyPrice: 1499 }] });
  assert.equal(agents.find(a => a.id === 'google')?.monthlyPrice, 1499);
  assert.equal(agents.find(a => a.id === 'sales')?.monthlyPrice, 2999);
  assert.equal(agents.length, DEFAULT_HIREABLE.length);
});

test('every agent sells at a profit', () => {
  for (const a of DEFAULT_HIREABLE) {
    assert.ok(monthlyCost(a.id) > 0 && a.monthlyPrice > monthlyCost(a.id) * 2, `${a.name} margin too thin`);
  }
  assert.equal(WORKFORCE_AGENTS.length, 6);
  assert.ok(TEAM_BUNDLE.monthlyPrice < WORKFORCE_AGENTS.reduce((s, a) => s + a.monthlyPrice, 0));
});

test('addDays crosses month ends', () => {
  assert.equal(addDays(new Date(2026, 0, 31), 1).toDateString(), new Date(2026, 1, 1).toDateString());
});
