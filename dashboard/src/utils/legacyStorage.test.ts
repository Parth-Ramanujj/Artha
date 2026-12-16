import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropPipelineCopy, migrateLegacyStorage } from './legacyStorage.ts';

function memoryStorage(initial: Record<string, string>) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

test('copies every openwa_ / openwa. key to its artha name', () => {
  const s = memoryStorage({
    openwa_api_key: 'k',
    openwa_sales_pipeline_deals: '[{"id":1}]',
    'openwa.messageStudio.sessionId': 's1',
    unrelated: 'x',
  });
  migrateLegacyStorage(s);
  assert.equal(s.map.get('artha_api_key'), 'k');
  assert.equal(s.map.get('artha_sales_pipeline_deals'), '[{"id":1}]');
  assert.equal(s.map.get('artha.messageStudio.sessionId'), 's1');
  assert.equal(s.map.get('openwa_api_key'), 'k', 'old key is kept');
  assert.equal(s.map.size, 7);
});

test('never overwrites a value already stored under the new name', () => {
  const s = memoryStorage({ openwa_theme: 'dark', artha_theme: 'light' });
  migrateLegacyStorage(s);
  assert.equal(s.map.get('artha_theme'), 'light');
});

test('does nothing when there are no old keys', () => {
  const s = memoryStorage({ artha_language: 'gu' });
  migrateLegacyStorage(s);
  assert.deepEqual([...s.map.entries()], [['artha_language', 'gu']]);
});

test('forgets the shared copy of the pipeline, but not deals that were never saved anywhere else', () => {
  const saved = JSON.stringify([{ id: 'deal-1' }, { id: '7d0f4f0e-3f0b-4c53-9a0e-6b1c1c9b2a11' }]);
  const s = memoryStorage({
    openwa_sales_pipeline_deals: saved,
    artha_sales_pipeline_deals: saved,
    artha_theme: 'dark',
  });
  dropPipelineCopy(s);
  assert.deepEqual([...s.map.keys()], ['artha_theme']);

  const unsaved = memoryStorage({
    artha_sales_pipeline_deals: JSON.stringify([{ id: 'deal-1765900000000' }, { id: 'saved' }]),
  });
  dropPipelineCopy(unsaved);
  assert.equal(unsaved.map.get('artha_sales_pipeline_deals'), '[{"id":"deal-1765900000000"}]');
});
