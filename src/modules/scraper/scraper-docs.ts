import AdmZip from 'adm-zip';

export type DocKind = 'pdf' | 'docx';

const MAX_DOCX_XML_BYTES = 30_000_000;

/** Whether a response is a PDF or Word file, from its type header, or from its address when the header says nothing useful. */
export function docKind(contentType: string, url: string): DocKind | null {
  const vague = !contentType || /octet-stream|application\/zip/i.test(contentType);
  const path = url.split(/[?#]/)[0];
  if (/application\/pdf/i.test(contentType) || (vague && /\.pdf$/i.test(path))) return 'pdf';
  if (/wordprocessingml/i.test(contentType) || (vague && /\.docx$/i.test(path))) return 'docx';
  return null;
}

const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** A Word file as text: one paragraph per block, its headings as markdown headings. */
export function docxToMarkdown(bytes: Buffer): string {
  const entry = new AdmZip(bytes).getEntry('word/document.xml');
  // Checked before unpacking, against a zip bomb. A declared size of 0 is refused too: adm-zip only caps
  // the unpacked bytes at the declared size when that size is positive.
  const size = entry?.header.size ?? 0;
  if (!entry || size <= 0 || size > MAX_DOCX_XML_BYTES) throw new Error('Not a readable Word document');
  return entry
    .getData()
    .toString('utf8')
    .split('</w:p>')
    .map(p => {
      const text = unescapeXml(
        [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)\b[^>]*\/>/g)]
          .map(m => m[1] ?? (m[2] === 'tab' ? '\t' : '\n'))
          .join(''),
      ).trim();
      const level = /<w:pStyle w:val="Heading([1-6])"/.exec(p)?.[1];
      return text && level ? `${'#'.repeat(Number(level))} ${text}` : text;
    })
    .filter(Boolean)
    .join('\n\n');
}

/** A PDF's text, page after page. */
export async function pdfToMarkdown(bytes: Uint8Array): Promise<string> {
  // unpdf is an ES module; this build is CommonJS, where only a dynamic import can load it.
  const { extractText, getDocumentProxy } = await import('unpdf');
  const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: false });
  return text
    .map(page => page.trim())
    .filter(Boolean)
    .join('\n\n');
}
