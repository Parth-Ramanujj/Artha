import { useMt } from '../../i18n/marketing';
import type { LibraryAutomation, LibraryRun } from '../../types/library';

/** The last 100 deliveries, scheduled or manual. */
export function HistoryTab({ runs, automations }: { runs: LibraryRun[]; automations: LibraryAutomation[] }) {
  const mt = useMt();
  if (!runs.length) return <p className="sa-help">{mt('Nothing posted yet.')}</p>;
  const nameOf = (id: string | null) =>
    id ? (automations.find(a => a.id === id)?.name ?? mt('Deleted automation')) : mt('Manual');
  return (
    <section className="sa-panel sa-table-wrap">
      <table className="sa-table">
        <thead>
          <tr>
            <th>{mt('When')}</th>
            <th>{mt('Post')}</th>
            <th>{mt('From')}</th>
            <th>{mt('Status')}</th>
            <th>{mt('Sent')}</th>
            <th>{mt('Skipped')}</th>
            <th>{mt('Failed')}</th>
            <th>{mt('Problems')}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map(r => (
            <tr key={r.id}>
              <td>{new Date(r.createdAt).toLocaleString()}</td>
              <td className="sa-ellipsis" title={r.itemTitle}>
                {r.itemTitle || '–'}
              </td>
              <td>{nameOf(r.automationId)}</td>
              <td>{r.postedToStatus ? mt('Posted') : '–'}</td>
              <td>{r.sent}</td>
              <td>{r.skipped}</td>
              <td>{r.failed}</td>
              <td className="lib-error-cell">{r.running ? mt('Still sending…') : (r.error ?? '')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
