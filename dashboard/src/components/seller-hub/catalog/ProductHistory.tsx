import { useMutation, useQuery } from '@tanstack/react-query';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { serverText } from '../texts/serverText';
import { FORM, formApi } from './form/api';
import { textOf } from './form/draft';
import { REASON_LABEL, STATUS_LABEL } from './form/labels';
import type { CatalogField, FieldValue, FormProduct } from './form/types';

/** The last changes of a product, each with a way back to how it was before. */
export function ProductHistory({
  productId,
  fields,
  dirty,
  onRestored,
}: {
  productId: string;
  fields: CatalogField[];
  /** Something in the form is not saved, and going back throws it away. */
  dirty: boolean;
  onRestored: (product: FormProduct) => void;
}) {
  const mt = useMt();
  const toast = useToast();
  const versions = useQuery({
    queryKey: [...FORM, 'versions', productId],
    queryFn: () => formApi.versions(productId),
  });
  const restore = useMutation({
    mutationFn: (versionId: string) => formApi.restore(productId, versionId),
    onSuccess: product => {
      toast.success(mt('The product is as it was before that change'));
      onRestored(product);
    },
    onError: e => toast.error(mt('Could not go back'), e.message),
  });
  const show = (key: string, value: FieldValue) => {
    if (value === null) return <span className="sh-muted">{mt('empty')}</span>;
    if (key === 'status') return mt(STATUS_LABEL[value]);
    const field = fields.find(f => f.key === key);
    if (field?.type === 'money') return rupees(Number(value));
    return field ? textOf(field, value) : value;
  };

  if (!versions.data)
    return versions.error ? (
      <LoadError
        message={mt('Could not load the history: {{reason}}', { reason: serverText(mt, versions.error.message) })}
        onRetry={() => void versions.refetch()}
      />
    ) : (
      <p role="status">{mt('Loading…')}</p>
    );
  const { items } = versions.data;
  if (!items.length)
    return <p className="sh-muted">{mt('No changes yet. Each change is kept here, so you can go back.')}</p>;
  return (
    <div className="sh-form-versions">
      {items.map((v, n) => {
        const when = new Date(v.createdAt).toLocaleString('en-IN', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'Asia/Kolkata',
        });
        return (
          <details key={v.id} open={n === 0}>
            <summary>{[when, v.changedBy, mt(REASON_LABEL[v.reason])].filter(Boolean).join(' · ')}</summary>
            {v.changes.length > 0 && (
              <div className="sh-table-wrap" role="region" aria-label={when} tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{mt('What changed')}</th>
                      <th scope="col">{mt('Before')}</th>
                      <th scope="col">{mt('After')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.changes.map(c => (
                      <tr key={`${c.sku} ${c.field}`}>
                        <th scope="row">
                          {mt(c.label)}
                          {c.sku && c.field !== 'sku' && `: ${c.sku}`}
                        </th>
                        <td className="sh-text">{show(c.field, c.before)}</td>
                        <td className="sh-text">{show(c.field, c.after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-label={`${mt('Go back to before this change')}: ${when}`}
              aria-disabled={restore.isPending} // `disabled` would take the keyboard focus away
              onClick={() => {
                if (restore.isPending) return;
                const question = [
                  mt('Go back to how the product was before this change? The changes after it are undone too.'),
                  mt(
                    'The stock stays as it is now. Deleted SKUs and deleted photo files do not come back, new SKUs stay.',
                  ),
                  dirty && mt('What you typed and did not save is lost.'),
                ];
                if (window.confirm(question.filter(Boolean).join('\n\n'))) restore.mutate(v.id);
              }}
            >
              {restore.isPending && restore.variables === v.id
                ? mt('Going back…')
                : mt('Go back to before this change')}
            </button>
          </details>
        );
      })}
    </div>
  );
}
