export type Mt = (text: string, vars?: Record<string, string | number>) => string;

/** The English text itself: what useMt() returns without a translation. For tests and code outside React. */
export const plainMt: Mt = (text, vars = {}) =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (token, name: string) => (name in vars ? String(vars[name]) : token));
