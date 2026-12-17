import { RefreshCw } from 'lucide-react';
import { useMt } from '../i18n/marketing';

/** A load failed: says so, with a way to retry, instead of looking like "nothing here". */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const mt = useMt();
  return (
    <div
      role="alert"
      style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', margin: '0.75rem 0' }}
    >
      <span style={{ color: 'var(--error)' }}>{message}</span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
        <RefreshCw size={14} /> {mt('Try again')}
      </button>
    </div>
  );
}
