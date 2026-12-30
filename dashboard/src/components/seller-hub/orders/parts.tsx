import { useMt } from '../../../i18n/marketing';
import { useHub } from '../hub';
import { TIME_LABEL, timeText } from './labels';
import { DIRECT, SHOPIFY, timeLeft } from './orderRules';
import type { Order } from './types';

/** Where orders come from: a marketplace or an own sale. PlatformSelect of the kit has no own sales. */
export function SourceSelect({
  value,
  onChange,
  empty,
  disabled,
  withStore,
}: {
  value: string;
  onChange: (id: string) => void;
  /** The text of the empty choice. */
  empty: string;
  disabled?: boolean;
  /** Also the own Shopify store: its orders can be looked for, but not imported. */
  withStore?: boolean;
}) {
  const mt = useMt();
  const { platforms, platformName } = useHub();
  // A hidden marketplace can still have orders, and a link can ask for them.
  const ids = [
    ...new Set([...platforms.map(p => p.id), DIRECT, ...(withStore ? [SHOPIFY] : []), ...(value ? [value] : [])]),
  ];
  return (
    <select
      className="sh-select sh-inline"
      aria-label={mt('Marketplace')}
      value={value}
      disabled={disabled}
      onChange={e => onChange(e.target.value)}
    >
      <option value="">{empty}</option>
      {ids.map(id => (
        <option key={id} value={id}>
          {platformName(id)}
        </option>
      ))}
    </select>
  );
}

/** Words and a colour: the colour alone says nothing to somebody who does not see it. */
export function TimeLeft({ order, now }: { order: Order; now: Date }) {
  const mt = useMt();
  const { text, n } = timeLeft(order.dispatchBy, now);
  const tone = { ok: '', at_risk: ' is-warn', breached: ' is-error' }[order.sla ?? 'ok'];
  return (
    <>
      <span className={`sh-chip${tone}`}>{mt(TIME_LABEL[text], { n })}</span>
      <div className="sh-muted">{timeText(order.dispatchBy)}</div>
    </>
  );
}
