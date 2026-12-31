import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPS_SCRIPT_UPSERT_TEMPLATE,
  buildIntegrationPayloads,
  buildShopifyConnectInput,
  buildSyncPayload,
  parseHeadersText,
  SYNC_DIRECTIONS,
  WEBHOOK_AVAILABLE_EVENTS,
  type IntegrationFormInput,
} from './integrationsHelpers.ts';

const baseForm: IntegrationFormInput = {
  type: 'email_brevo',
  name: 'Transactional Brevo',
  webhookUrl: '',
  apiKey: '',
  environment: 'production',
  smtpHost: '',
  smtpPort: '587',
  smtpSecure: false,
  smtpUser: '',
  smtpPassword: '',
  brevoApiKey: 'xkeysib-123',
  fromAddress: 'hello@example.com',
  fromName: 'Artha Team',
  replyTo: 'support@example.com',
};

test('Integrations edit payload omits type and includes Brevo fields (FUNC-01, FUNC-06)', () => {
  const { createBody, updateBody } = buildIntegrationPayloads(baseForm, []);
  assert.equal(createBody.type, 'email_brevo');
  assert.equal('type' in updateBody, false);
  assert.deepEqual(updateBody.config, {
    apiKey: 'xkeysib-123',
    fromAddress: 'hello@example.com',
    fromName: 'Artha Team',
    replyTo: 'support@example.com',
  });
});

test('Integrations SMTP payload parses port as number and omits blank fromName', () => {
  const { createBody } = buildIntegrationPayloads(
    {
      ...baseForm,
      type: 'email_smtp',
      name: '',
      smtpHost: 'smtp.example.com',
      smtpPort: '465',
      smtpSecure: true,
      smtpUser: 'user@example.com',
      smtpPassword: 'secret',
      fromName: '  ',
    },
    [{ type: 'email_smtp', label: 'Email (SMTP)' }],
  );
  assert.equal(createBody.name, 'Email (SMTP)');
  assert.equal(createBody.config.port, 465);
  assert.equal(createBody.config.secure, true);
  assert.equal(createBody.config.fromName, undefined);
});

test('Webhooks headers parser, custom events, and direction checks (FUNC-08, FUNC-10)', () => {
  assert.equal(parseHeadersText('  \n  '), undefined);
  assert.deepEqual(parseHeadersText('X-Token: abc\nAuthorization: Bearer 123:456'), {
    'X-Token': 'abc',
    Authorization: 'Bearer 123:456',
  });
  assert.throws(() => parseHeadersText('MissingColonLine'), /Invalid header/);
  assert.ok(WEBHOOK_AVAILABLE_EVENTS.includes('social.comment.received'));
  assert.deepEqual(SYNC_DIRECTIONS, ['push']);
});

test('Sync payload and Apps Script template upsert by key (FUNC-07, FUNC-08)', () => {
  const payload = buildSyncPayload({
    provider: 'google_sheets',
    name: '  VIP Leads  ',
    direction: 'push',
    dataType: 'contacts',
    webhookUrl: ' https://script.google.com/macros/s/abc/exec ',
    apiKey: ' secret ',
  });
  assert.equal(payload.name, 'VIP Leads');
  assert.equal(payload.config.sheetUrl, 'https://script.google.com/macros/s/abc/exec');
  assert.equal(payload.config.apiKey, 'secret');
  assert.ok(APPS_SCRIPT_UPSERT_TEMPLATE.includes('rowByKey[key]'));
  assert.ok(APPS_SCRIPT_UPSERT_TEMPLATE.includes('setValues'));
});

test('Shopify connect payload keeps omitted legacy tokens and sends clearAccessToken only when checked (FUNC-12)', () => {
  const kept = buildShopifyConnectInput({
    shopDomain: 'shop.myshopify.com',
    clientId: 'cid',
    clientSecret: '',
    accessToken: '',
    clearAccessToken: false,
  });
  assert.equal(kept.accessToken, undefined);
  assert.equal('clearAccessToken' in kept, false);

  const cleared = buildShopifyConnectInput({
    shopDomain: 'shop.myshopify.com',
    clientId: 'cid',
    clientSecret: '',
    accessToken: 'shpat_ignored',
    clearAccessToken: true,
  });
  assert.equal(cleared.accessToken, undefined);
  assert.equal(cleared.clearAccessToken, true);
});
