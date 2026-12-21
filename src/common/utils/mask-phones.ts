/** Phone numbers in a log line, cut to the country code and the last four digits. */
export function maskPhones(text: string): string {
  return text.replace(/(?<![\w+-])(\+\d{2})?\d{6,11}(\d{4})(?![\w-])/g, (_, code = '', last) => `${code}******${last}`);
}
