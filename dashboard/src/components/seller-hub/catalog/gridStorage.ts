import { useState } from 'react';

const COLUMNS_KEY = 'seller-hub-catalog-hidden';
export const viewsKey = (business: string) => `seller-hub-catalog-views:${business}`;

/** A list that this browser keeps; empty when there is none, or it cannot be read. */
export function readList<T>(key: string): T[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? (list as T[]) : [];
  } catch {
    return [];
  }
}
export function keepList(key: string, list: unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(list));
    return true;
  } catch {
    return false; // storage is full or switched off
  }
}

/** The keys of the columns that are not shown, remembered on this computer. */
export function useHiddenColumns() {
  const [hidden, setHidden] = useState(() => readList<string>(COLUMNS_KEY));
  const hide = (keys: string[]) => {
    setHidden(keys);
    keepList(COLUMNS_KEY, keys);
  };
  return [hidden, hide] as const;
}
