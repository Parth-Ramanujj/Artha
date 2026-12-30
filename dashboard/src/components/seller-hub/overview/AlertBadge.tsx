import { useQuery } from '@tanstack/react-query';
import { useMt } from '../../../i18n/marketing';
import { ALERTS, overviewApi } from './api';

/** How many alerts of the Seller Hub nobody has read, for its item in the menu. Only for who may open the board. */
export function AlertBadge() {
  const mt = useMt();
  const { data } = useQuery({
    queryKey: [...ALERTS, 'unread'],
    queryFn: () => overviewApi.alerts({ unread: true }),
    retry: false,
    // A key that may not read them now will not in a minute either.
    refetchInterval: q => ((q.state.error as { status?: number } | null)?.status === 403 ? false : 60_000),
  });
  const n = data?.unread;
  if (!n) return null;
  return (
    <span
      className="nav-badge"
      role="img"
      aria-label={n === 1 ? mt('1 new alert') : mt('{{count}} new alerts', { count: n })}
    >
      {n > 99 ? '99+' : n}
    </span>
  );
}
