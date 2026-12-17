import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetQuestion, parseBudget, startQuestion } from './budget.ts';

const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;

test('parseBudget accepts plain amounts and refuses nonsense', () => {
  assert.equal(parseBudget(' 500 '), 500);
  assert.equal(parseBudget('1,500'), 1500);
  assert.equal(parseBudget('1,50,000'), 150000);
  assert.equal(parseBudget('500.50'), 500.5);
  for (const bad of ['', '0', '0.5', '-5', 'abc', '1e5', '0x10', '5,50', '500.999', '10000001', 'Infinity']) {
    assert.equal(parseBudget(bad), null, bad);
  }
});

test('budgetQuestion names both amounts and warns only on a big jump', () => {
  const jump = budgetQuestion('Diwali', 500, 5000, money);
  assert.match(jump, /Change the daily budget of "Diwali" from ₹500 to ₹5,000\?/);
  assert.match(jump, /WARNING: this is 10 times/);
  assert.doesNotMatch(budgetQuestion('Diwali', 500, 600, money), /WARNING/);
  assert.doesNotMatch(budgetQuestion('Diwali', 500, 100, money), /WARNING/);
});

test('startQuestion never shows a dash as an amount', () => {
  const q = (dailyBudget: number | null, lifetimeBudget: number | null) =>
    startQuestion({ name: 'X', dailyBudget, lifetimeBudget }, money);
  assert.match(q(500, null), /₹500 per day/);
  assert.match(q(null, 9000), /up to ₹9,000 in total/);
  assert.match(q(null, null), /ad sets/);
  assert.doesNotMatch(q(null, null), /–|null/);
});
