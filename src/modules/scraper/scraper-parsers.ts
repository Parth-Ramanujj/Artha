import { docxToMarkdown, pdfToMarkdown } from './scraper-docs';
import { pageText, parseMarkdownPage, parsePage, tablePage } from './scraper-html';
import { recordsPage, recordsText } from './scraper-records';
import { parseSitemap } from './scraper-urls';

/** Everything that reads a stranger's file or page whole; only the parse worker should call these on such input. */
export const parsers = {
  parsePage,
  tablePage,
  recordsPage,
  recordsText,
  pageText,
  parseMarkdownPage,
  parseSitemap,
  pdfToMarkdown,
  // Bytes cross the process boundary as a plain Uint8Array.
  docxToMarkdown: (bytes: Uint8Array) => docxToMarkdown(Buffer.from(bytes)),
};
export type ParserName = keyof typeof parsers;
