import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SERVER_LABEL } from './labels.ts';
import { serverText } from './serverText.ts';

const shout = (text: string, vars?: Record<string, string>) => JSON.stringify([text, vars ?? {}]);

test('finds the sentence and what stands in its gaps', () => {
  assert.equal(serverText(shout, '26 SKUs have no photo'), shout('{{count}} SKUs have no photo', { count: '26' }));
  assert.equal(
    serverText(shout, 'New: Order OD.1 (2) on Flipkart. Hand it over by 1 Jan, 10:00 am.'),
    shout('New: Order {{order}} on {{name}}. Hand it over by {{time}}.', {
      order: 'OD.1 (2)',
      name: 'Flipkart',
      time: '1 Jan, 10:00 am',
    }),
  );
  assert.equal(
    serverText(shout, 'The price ₹1,200 is above the MRP ₹999'),
    shout('The price {{price}} is above the MRP {{mrp}}', { price: '₹1,200', mrp: '₹999' }),
  );
  assert.equal(
    serverText(shout, 'Product name: at most 120 characters (it has 130)'),
    shout('{{field}}: at most {{max}} characters (it has {{count}})', {
      field: 'Product name',
      max: '120',
      count: '130',
    }),
  );
  assert.equal(
    serverText(shout, 'New: Order D-000001. Hand it over by 1 Jan, 10:00 am.'), // a sale of your own
    shout('New: Order {{order}}. Hand it over by {{time}}.', { order: 'D-000001', time: '1 Jan, 10:00 am' }),
  );
  assert.equal(serverText(shout, 'Something new'), 'Something new');
});

test('finds the reason inside a sentence too', () => {
  assert.equal(
    serverText(shout, 'Row 7 (order OD-8): "abc" is not an amount'),
    shout('Row {{row}} (order {{order}}): {{reason}}', {
      row: '7',
      order: 'OD-8',
      reason: shout('"{{text}}" is not an amount', { text: 'abc' }),
    }),
  );
  assert.equal(
    serverText(shout, 'This order is already packed. A status only moves forward.'),
    shout('This order is already {{reason}}. A status only moves forward.', { reason: shout('packed') }),
  );
  assert.equal(
    serverText(shout, 'My shop does not work: Etsy refused it (400): bad (x).'),
    shout('{{name}} does not work: {{reason}}', {
      name: 'My shop',
      reason: shout('{{name}} refused it ({{status}}): {{reason}}', {
        name: 'Etsy',
        status: '400',
        reason: 'bad (x).',
      }),
    }),
  );
  assert.equal(
    serverText(shout, 'Etsy refused it (404).'),
    shout('{{name}} refused it ({{status}}).', { name: 'Etsy', status: '404' }),
  );
});

// The first words between two gaps: a sentence that was changed on the server is no longer found in its files.
test('every sentence is still written by the API', () => {
  const api = [
    'insights/seller-overview.service.ts',
    'insights/seller-alert-sender.service.ts',
    'insights/seller-stock-out.service.ts',
    'orders/order-alerts.ts',
    'orders/order-documents.ts',
    'orders/order-file.ts',
    'orders/order-rules.ts',
    'orders/seller-orders.service.ts',
    'orders/seller-orders.controller.ts',
    'orders/seller-order-documents.service.ts',
    'orders/seller-settlements.service.ts',
    'pricing/seller-prices.service.ts',
    'pricing/seller-settings.service.ts',
    'listings/own-file.ts',
    'listings/result-file.ts',
    'listings/seller-listings.service.ts',
    'sync/adapter.ts',
    'sync/adapters/amazon.ts',
    'sync/adapters/etsy.ts',
    'sync/adapters/flipkart.ts',
    'sync/adapters/sandbox.ts',
    'sync/seller-callback.controller.ts',
    'sync/seller-connections.service.ts',
    'sync/seller-http.service.ts',
    'sync/seller-jobs.service.ts',
    'sync/seller-sync.service.ts',
    'document-expiry.service.ts',
    'seller-documents.service.ts',
    'seller-documents.controller.ts',
    'seller-hub.service.ts',
    'seller-profile.service.ts',
    'team/seller-area.guard.ts',
    'team/seller-team.service.ts',
    'insights/insights.dto.ts',
    'assist/seller-assist.service.ts',
    'listings/validate.ts',
    'assist/clean.ts',
    'assist/llm-providers.ts',
    'catalog/catalog-fields.ts',
    'catalog/seller-catalog-writer.service.ts',
    'catalog/seller-copy.service.ts',
    'catalog/catalog.dto.ts',
    'catalog/seller-products.controller.ts',
    'catalog/seller-products.service.ts',
    'catalog/seller-stock.service.ts',
    'catalog/seller-warehouses.service.ts',
    'catalog/seller-photos.service.ts',
    'catalog/seller-product-files.service.ts',
  ]
    .map(f =>
      readFileSync(fileURLToPath(new URL(`../../../../../src/modules/seller-hub/${f}`, import.meta.url)), 'utf8'),
    )
    .join('\n');
  const partOf = (text: string) =>
    text
      .split(/\{\{\w+\}\}/)
      .flatMap(p =>
        p.split(
          /\b(?:paper|papers|SKU|SKUs|order|orders|listing|listings|job|jobs|photo|photos|update|updates|connection|connections|title|description|bullet points|expires|expired|business detail|business details)\b/,
        ),
      )
      .map(p =>
        p
          .replace(/^ (?:has no|have no|has|have|is|are|was|were|does|do|expires|expire|a) /, '')

          .trim(),
      )
      .sort((a, b) => b.length - a.length)[0];
  assert.deepEqual(
    SERVER_LABEL.filter(text => !api.includes(partOf(text))),
    [],
  );
});
