#!/usr/bin/env node
/**
 * AI Workforce test setup: creates (or reuses) a test partner and a test customer, tops up the test
 * partner's wallet with test credit, hires every agent for the customer, checks each key, and saves all
 * keys to workforce-test-credentials.json (git-ignored). Run again any time: it reuses the partner and
 * customer, issues a fresh partner key and hires a fresh set of agents.
 *
 *   ARTHA_URL=http://localhost:2785 ADMIN_KEY=<your admin key> node scripts/workforce-test-setup.mjs
 *
 * Needs Node 18+. Nothing secret is printed; the keys only go into the output file.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = (process.env.ARTHA_URL || 'http://localhost:2785').replace(/\/+$/, '') + '/api';
const ADMIN_KEY = process.env.ADMIN_KEY;
const PARTNER_NAME = process.env.TEST_PARTNER_NAME || 'Test Partner';
const CUSTOMER_REF = 'test-customer-1';
const TEST_CREDIT_INR = 100_000;
const DAYS = 30;
const OUT = resolve(process.cwd(), 'workforce-test-credentials.json');

if (!ADMIN_KEY) {
  console.error('Set ADMIN_KEY to your super admin API key (and ARTHA_URL if not local).');
  process.exit(1);
}

async function call(method, path, key, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'X-API-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
    throw Object.assign(new Error(`${method} ${path} → ${res.status} ${msg ?? text}`), { status: res.status, data });
  }
  return data;
}

const step = msg => console.log(`• ${msg}`);

// 1. Partner: reuse by name, always with a fresh key (old keys are only shown once).
let partner = (await call('GET', '/ai-workforce/partners', ADMIN_KEY)).find(p => p.name === PARTNER_NAME);
let partnerKey;
if (partner) {
  partnerKey = (await call('POST', `/ai-workforce/partners/${partner.id}/keys`, ADMIN_KEY)).key;
  step(`Reusing partner "${PARTNER_NAME}", issued a new partner key`);
} else {
  const created = await call('POST', '/ai-workforce/partners', ADMIN_KEY, {
    name: PARTNER_NAME,
    contact: 'test setup script',
    maxCustomers: 10,
    discountPct: 40,
  });
  partner = created.partner;
  partnerKey = created.apiKey.key;
  step(`Created partner "${PARTNER_NAME}"`);
}
if (!partner.isActive) await call('PUT', `/ai-workforce/partners/${partner.id}`, ADMIN_KEY, { isActive: true });

// 2. Test credit, so hires work whether pricing is ON or OFF.
const billing = await call('GET', '/ai-workforce/billing', ADMIN_KEY);
await call('POST', `/wallet/admin/wallets/${partner.businessId}/adjust`, ADMIN_KEY, {
  amountInr: TEST_CREDIT_INR,
  note: 'Test credit (workforce-test-setup)',
});
step(`Added ₹${TEST_CREDIT_INR.toLocaleString('en-IN')} test credit. Pricing is ${billing.enabled ? 'ON' : 'OFF (test mode)'}`);

// 3. Everything below uses the partner key, exactly as a real partner would.
const me = await call('GET', '/ai-workforce/partner/me', partnerKey);
let customer = (await call('GET', '/ai-workforce/partner/customers', partnerKey)).find(c => c.externalId === CUSTOMER_REF);
if (!customer) {
  customer = await call('POST', '/ai-workforce/partner/customers', partnerKey, {
    name: 'Test Customer',
    externalId: CUSTOMER_REF,
  });
  step('Created customer "Test Customer"');
} else {
  step('Reusing customer "Test Customer"');
}

const agents = [];
for (const a of me.agents) {
  const body = { customerId: customer.businessId, agentId: a.id, days: DAYS, source: 'admin' };
  const { hire, apiKey } = await call('POST', '/ai-workforce/partner/hires', partnerKey, body).catch(async err => {
    // Already running from an earlier run: stop it and hire again, so every run hands out fresh keys.
    if (err.status !== 409 || !err.data?.hireId) throw err;
    await call('POST', `/ai-workforce/partner/hires/${err.data.hireId}/stop`, partnerKey);
    return call('POST', '/ai-workforce/partner/hires', partnerKey, body);
  });
  const check = await call('POST', '/auth/validate', apiKey);
  if (!check.valid) throw new Error(`The new ${a.name} key did not validate`);
  agents.push({
    agentId: a.id,
    name: a.name,
    role: a.role,
    apiKey,
    hireId: hire.id,
    validUntil: hire.endsAt,
    charged: hire.wholesaleCharged,
    features: check.allowedFeatures,
  });
  step(`Hired ${a.name} (${a.role}) for ${DAYS} days — key works, ${check.allowedFeatures.length} features`);
}

const wallet = (await call('GET', '/ai-workforce/partner/me', partnerKey)).walletBalance;
writeFileSync(
  OUT,
  JSON.stringify(
    {
      createdAt: new Date().toISOString(),
      apiBase: BASE,
      header: 'X-API-Key',
      pricing: billing.enabled ? 'on' : 'off (test mode)',
      partner: { id: partner.id, name: PARTNER_NAME, apiKey: partnerKey, walletBalance: wallet },
      customer: { id: customer.businessId, name: customer.name, externalId: CUSTOMER_REF },
      agents,
    },
    null,
    2,
  ) + '\n',
);
console.log(`\nDone. All keys saved to ${OUT} (git-ignored — keep it private).`);
