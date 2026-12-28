import type { ScrapeJob } from '../../types/scraping';

/** The rows of a table read; says when some may be missing. */
export function TableResult({ result, running }: { result: NonNullable<ScrapeJob['result']>; running: boolean }) {
  const { headers = [], rows = [], total = 0, pages = 0, repeated = 0, note } = result;
  return (
    <>
      {!running && (
        <p className="sa-muted" role="status">
          {total.toLocaleString()} rows from {pages} page{pages === 1 ? '' : 's'}
          {repeated > 0 && `; ${repeated.toLocaleString()} rows that came up again on a later page were kept once`}
          {total > rows.length && `. The first ${rows.length} are shown; the download has all`}
        </p>
      )}
      {note && (
        <p className="sa-error" role="alert">
          {note}
        </p>
      )}
      {rows.length > 0 && (
        <div className="sa-table-wrap sc-grid" role="region" aria-label="Rows read" tabIndex={0}>
          <table className="sa-table">
            <thead>
              <tr>
                {headers.map((h, i) => (
                  <th key={i} className={h === 'Name' ? 'sc-name' : undefined}>
                    {h || `Column ${i + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
