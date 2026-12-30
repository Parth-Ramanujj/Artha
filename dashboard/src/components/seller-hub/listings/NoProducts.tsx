import { useMt } from '../../../i18n/marketing';
import { useHub } from '../hub';

/** Without products there is nothing to list anywhere. */
export function NoProducts() {
  const mt = useMt();
  const { can, open } = useHub();
  return (
    <div className="sh-row">
      <p>{mt('There are no products yet. Add them in the catalog first.')}</p>
      {can('catalog') && (
        <button type="button" className="btn btn-primary sh-small" onClick={() => open('catalog')}>
          {mt('Open the catalog')}
        </button>
      )}
    </div>
  );
}
