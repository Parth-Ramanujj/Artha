import { useId, useState, type ReactNode } from 'react';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { feeText } from '../fees';
import { useHub } from '../hub';
import { paiseOf, rupeesText } from '../money';
import { serverText } from '../texts/serverText';
import { useApplyPrices } from './api';
import { MISSING_LABEL } from './labels';
import { newPrice, percent, signed, whyMissing } from './prices';
import type { MissingForPrice, Payout, PriceCell, PriceRow } from './types';

/** One crore rupees, the most the server takes. */
const MAX_PAISE = 1_000_000_000;

/** How the payout and the profit of one SKU on one marketplace come about, and the price asked there. */
export function Calculation({
  row,
  cell,
  onProduct,
  onClose,
}: {
  row: PriceRow;
  cell: PriceCell;
  /** Missing: this person cannot open the catalog. */
  onProduct?: () => void;
  onClose: () => void;
}) {
  const mt = useMt();
  const toast = useToast();
  const { platforms, platformName } = useHub();
  const id = useId();
  const marketplace = platformName(cell.platformId);
  const [text, setText] = useState<string | null>(null); // null: the price that is saved
  const [problem, setProblem] = useState('');
  const typed = text === null ? cell.pricePaise : paiseOf(text);
  const dirty = typed !== cell.pricePaise;
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const apply = useApplyPrices(e => toast.error(mt('Could not save'), e.message));
  const save = (pricePaise: number | null) => {
    if (apply.isPending) return;
    setProblem('');
    apply.mutate([{ skuId: row.skuId, platformId: cell.platformId, pricePaise }], {
      onSuccess: ({ refused }) => {
        if (refused.length) return setProblem(serverText(mt, refused[0].reason));
        setText(now => (now === text ? null : now)); // what was typed meanwhile stays
        toast.success(mt('Saved'));
      },
    });
  };
  const platform = platforms.find(p => p.id === cell.platformId);
  const { payout } = cell;
  const suggestion = newPrice(cell);
  const names = (list: MissingForPrice[]) => list.map(m => mt(MISSING_LABEL[m])).join(', ');
  const why = whyMissing(payout?.missing ?? [], platform ?? { feeRules: [] });

  return (
    <Modal title={`${row.sku}: ${marketplace}`} onClose={close} closeLabel={mt('Close')} className="sh-modal">
      <p className="sh-muted">{[row.name, row.color, row.size].filter(Boolean).join(', ')}</p>
      {!!payout?.missing.length && (
        <div className="sh-note is-warn sh-pricing-note">
          <p>{mt('Some numbers are not known, so the real payout and profit are lower than shown here.')}</p>
          {why.unknown.length > 0 && (
            <p>
              {mt('Artha does not have these fees of {{marketplace}} yet: {{parts}}', {
                marketplace,
                parts: names(why.unknown),
              })}
            </p>
          )}
          {why.noneFits.length > 0 && (
            <p>
              {mt('No rule of {{marketplace}} fits this product: {{parts}}. Check its category and weight.', {
                marketplace,
                parts: names(why.noneFits),
              })}
            </p>
          )}
          {payout.missing.includes('gst') && <p>{mt('The GST % of this product is not filled in.')}</p>}
          {onProduct && (why.noneFits.length > 0 || payout.missing.includes('gst')) && (
            <button type="button" className="sh-link" onClick={onProduct}>
              {mt('Open the product')}
            </button>
          )}
        </div>
      )}
      {payout && <Lines payout={payout} costPaise={row.costPaise} onProduct={onProduct} />}
      <form
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          if (typed === null || !(typed >= 100)) setProblem(mt('Write a price in rupees, such as 499.'));
          else if (typed > MAX_PAISE) setProblem(mt('A price can be {{max}} at most.', { max: rupees(MAX_PAISE) }));
          else if (dirty) save(typed);
        }}
      >
        <div>
          <label>
            {mt('Your price on {{marketplace}} (₹)', { marketplace })}
            <input
              className="input"
              inputMode="decimal"
              autoComplete="off"
              aria-describedby={`${id}-help ${id}-problem`}
              aria-invalid={!!problem}
              value={text ?? rupeesText(cell.pricePaise)}
              onChange={e => {
                setText(e.target.value);
                setProblem('');
              }}
            />
          </label>
          <p id={`${id}-help`} className="sh-muted">
            {cell.ownPrice
              ? mt('This price is only for this marketplace.')
              : mt('Now it comes from the catalog. A price you save here is only for this marketplace.')}{' '}
            {row.mrpPaise !== null && mt('MRP: {{price}}', { price: rupees(row.mrpPaise) })}
          </p>
          <p id={`${id}-problem`} role="alert" className="sh-pricing-problem">
            {problem}
          </p>
        </div>
        <div className="sh-row">
          <button type="submit" className="btn btn-primary" aria-disabled={!dirty || apply.isPending}>
            {apply.isPending ? mt('Saving…') : mt('Save the price')}
          </button>
          {suggestion && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setText(rupeesText(suggestion.pricePaise));
                setProblem('');
              }}
            >
              {mt('Fill in the suggested {{price}}', { price: rupees(suggestion.pricePaise) })}
            </button>
          )}
          {cell.ownPrice && (
            <button
              type="button"
              className="btn btn-secondary"
              aria-disabled={apply.isPending}
              onClick={e => {
                save(null);
                e.currentTarget.form?.querySelector('input')?.focus(); // this button goes when it is saved
              }}
            >
              {mt('Back to the catalog price')}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

function Lines({
  payout: p,
  costPaise,
  onProduct,
}: {
  payout: Payout;
  costPaise: number | null;
  onProduct?: () => void;
}) {
  const mt = useMt();
  // 0 when the seller gets this GST back: then it is no cost.
  const feeGstCost =
    p.profit === null || costPaise === null ? 0 : p.priceWithoutGst - p.feesTotal - costPaise - p.profit;
  return (
    <>
      <table className="sh-pricing-lines">
        <caption>{mt('What comes to your bank')}</caption>
        <tbody>
          <Line label={mt('Price the buyer pays, GST included')} amount={rupees(p.pricePaise)} />
          {p.fees.map(fee => (
            <Line key={fee.kind} label={feeText(fee.rule, mt)} amount={signed(-fee.paise)} />
          ))}
          <Line label={mt('GST on these fees')} amount={signed(-p.feeGst)} />
          <Line
            label={mt('TCS')}
            help={mt('The marketplace keeps it for GST. You claim it back in your GST return.')}
            amount={signed(-p.tcs)}
          />
          <Line
            label={mt('TDS')}
            help={mt('The marketplace keeps it for income tax. You claim it back in your income tax return.')}
            amount={signed(-p.tds)}
          />
          <Line total label={mt('Comes to your bank')} amount={signed(p.payout)} />
        </tbody>
      </table>
      <table className="sh-pricing-lines">
        <caption>{mt('What you earn')}</caption>
        <tbody>
          <Line
            label={mt('Price without GST')}
            help={mt('The GST in the price goes to the government.')}
            amount={rupees(p.priceWithoutGst)}
          />
          <Line label={mt('All fees above')} amount={signed(-p.feesTotal)} />
          {feeGstCost > 0 && <Line label={mt('GST on these fees')} amount={signed(-feeGstCost)} />}
          {costPaise !== null && <Line label={mt('Cost price')} amount={signed(-costPaise)} />}
          {p.profit !== null && p.marginPct !== null ? (
            <>
              <Line total label={p.profit < 0 ? mt('Loss') : mt('Profit')} amount={signed(p.profit)} />
              <Line
                label={mt('Margin')}
                help={mt('Profit as a part of the price without GST')}
                amount={percent(p.marginPct)}
              />
            </>
          ) : (
            <Line
              label={mt('Profit')}
              amount={
                onProduct ? (
                  <button type="button" className="sh-link" onClick={onProduct}>
                    {mt('Add the cost price')}
                  </button>
                ) : (
                  mt('No cost price')
                )
              }
            />
          )}
        </tbody>
      </table>
    </>
  );
}

function Line({ label, help, amount, total }: { label: string; help?: string; amount: ReactNode; total?: boolean }) {
  return (
    <tr className={total ? 'is-total' : undefined}>
      <th scope="row">
        {label}
        {help && <span className="sh-muted">{help}</span>}
      </th>
      <td className="sh-num">{amount}</td>
    </tr>
  );
}
