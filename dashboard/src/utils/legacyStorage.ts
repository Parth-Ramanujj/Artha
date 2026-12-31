// Browser storage keys were renamed from `openwa…` to `artha…`. Copy each old value to its new key once,
// so an upgrade keeps users logged in and keeps data the dashboard stores locally (sales pipeline deals,
// team members, AI credits, theme, language…). An existing new key always wins; old keys are left in place.
export function migrateLegacyStorage(storage: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem'>): void {
  const oldKeys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && /^openwa[._]/.test(key)) oldKeys.push(key);
  }
  for (const oldKey of oldKeys) {
    const newKey = `artha${oldKey.slice('openwa'.length)}`;
    const value = storage.getItem(oldKey);
    if (value !== null && storage.getItem(newKey) === null) storage.setItem(newKey, value);
  }
}

// The sales pipeline used to keep a copy of the deals here, under one key for every account and left behind by
// logout. Deals now come only from the server, so the copy goes. Only deals typed here that the server never
// accepted (their id is the browser's own timestamp) stay on disk, unread: they exist nowhere else.
export function dropPipelineCopy(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): void {
  for (const key of ['openwa_sales_pipeline_deals', 'artha_sales_pipeline_deals']) {
    let unsaved: unknown[] = [];
    try {
      const deals = JSON.parse(storage.getItem(key) ?? '[]') as { id?: unknown }[];
      unsaved = deals.filter(d => /^deal-\d{10,}$/.test(String(d?.id)));
    } catch {
      // not a list of deals: nothing worth keeping
    }
    if (unsaved.length) storage.setItem(key, JSON.stringify(unsaved));
    else storage.removeItem(key);
  }
}

for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
  try {
    if (!storage) continue;
    migrateLegacyStorage(storage);
    dropPipelineCopy(storage);
  } catch {
    // storage blocked (private mode / sandboxed frame): nothing to migrate
  }
}
