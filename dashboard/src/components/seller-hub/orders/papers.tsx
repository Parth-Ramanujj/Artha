import { rupees } from '../../../utils/walletFormat';
import type { Invoice, Label, Manifest, PrintedSeller as Seller } from './types';

// In English whatever the language of the screen: the buyer, the courier and the tax office read these.

const day = (iso: string | number) =>
  new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });

function Address({ seller }: { seller: Seller }) {
  const a = seller.address;
  return (
    a && (
      <>
        <div>{[a.line1, a.line2].filter(Boolean).join(', ')}</div>
        <div>
          {a.city}, {a.state} {a.pincode}
        </div>
      </>
    )
  );
}

export function InvoicePaper({ invoice }: { invoice: Invoice }) {
  const { seller, buyer, lines, totals, sameState } = invoice;
  return (
    <article className="sh-orders-paper">
      <h3>TAX INVOICE</h3>
      <div className="sh-orders-two">
        <div>
          <strong>{seller.name}</strong>
          <Address seller={seller} />
          <div>GSTIN: {seller.gstin}</div>
        </div>
        <div>
          <div>
            Invoice no.: <strong>{invoice.invoiceNo}</strong>
          </div>
          <div>Invoice date: {day(invoice.invoicedAt)}</div>
          <div>Order no.: {invoice.orderId}</div>
          <div>Order date: {day(invoice.orderedAt)}</div>
        </div>
      </div>
      <div className="sh-orders-two">
        <div>
          <div>Bill to and ship to:</div>
          {buyer.name && <strong>{buyer.name}</strong>}
          <div>{[buyer.state, buyer.pincode].filter(Boolean).join(' ')}</div>
        </div>
        <div>
          Place of supply: {buyer.state} ({buyer.stateCode})
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">HSN</th>
            <th scope="col">Qty</th>
            <th scope="col">Price with GST</th>
            <th scope="col">Taxable value</th>
            {sameState ? (
              <>
                <th scope="col">CGST</th>
                <th scope="col">SGST</th>
              </>
            ) : (
              <th scope="col">IGST</th>
            )}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, n) => (
            <tr key={n}>
              <td>
                {l.name}
                <div>SKU: {l.sku}</div>
              </td>
              <td>{l.hsn}</td>
              <td>{l.qty}</td>
              <td>{rupees(l.pricePaise)}</td>
              <td>{rupees(l.taxablePaise)}</td>
              {sameState ? (
                <>
                  <td>
                    {rupees(l.cgstPaise)}
                    <div>{l.gstRate / 2}%</div>
                  </td>
                  <td>
                    {rupees(l.sgstPaise)}
                    <div>{l.gstRate / 2}%</div>
                  </td>
                </>
              ) : (
                <td>
                  {rupees(l.igstPaise)}
                  <div>{l.gstRate}%</div>
                </td>
              )}
              <td>{rupees(l.totalPaise)}</td>
            </tr>
          ))}
          {/* Not a tfoot: a browser prints that again at the bottom of every page. */}
          <tr className="is-total">
            <th scope="row" colSpan={4}>
              Total
            </th>
            <td>{rupees(totals.taxablePaise)}</td>
            {sameState ? (
              <>
                <td>{rupees(totals.cgstPaise)}</td>
                <td>{rupees(totals.sgstPaise)}</td>
              </>
            ) : (
              <td>{rupees(totals.igstPaise)}</td>
            )}
            <td>{rupees(totals.totalPaise)}</td>
          </tr>
        </tbody>
      </table>
      <p>Amount in words: {invoice.amountInWords}</p>
      <p>This is a computer generated invoice and needs no signature.</p>
    </article>
  );
}

const ITEMS_ON_LABEL = 6;

export function LabelPaper({ label, seller, platform }: { label: Label; seller: Seller; platform: string }) {
  const { buyer, items } = label;
  const more = items.slice(ITEMS_ON_LABEL);
  return (
    <article className="sh-orders-paper">
      <div>
        <div>Deliver to:</div>
        <strong className="is-large">{buyer.name}</strong>
        <div className="sh-orders-write" />
        <div className="sh-orders-write" />
        <div>{buyer.state}</div>
        {buyer.pincode && <div className="is-pin">PIN {buyer.pincode}</div>}
      </div>
      <div>
        <div>
          Courier: <strong>{label.courier}</strong>
        </div>
        <div>
          AWB: <strong className="is-large">{label.awb}</strong>
        </div>
      </div>
      <div>
        <div>
          Order: <strong>{label.orderId}</strong> ({platform})
        </div>
        <ul>
          {items.slice(0, ITEMS_ON_LABEL).map((item, n) => (
            <li key={n}>{`${item.qty}\u00a0×\u00a0${item.sku}, ${item.name}`}</li>
          ))}
          {more.length > 0 && <li>and {more.reduce((sum, i) => sum + i.qty, 0)} more pieces</li>}
        </ul>
      </div>
      <div>
        <div>If not delivered, return to:</div>
        <strong>{seller.name}</strong>
        <Address seller={seller} />
      </div>
    </article>
  );
}

export function ManifestPaper({ manifest, seller }: { manifest: Manifest; seller: Seller }) {
  const { courier, orders } = manifest;
  return (
    <article className="sh-orders-paper">
      <h3>COURIER HANDOVER LIST</h3>
      <div className="sh-orders-two">
        <div>
          <strong>{seller.name}</strong>
          <Address seller={seller} />
        </div>
        <div>
          <div>
            Courier: <strong>{courier ?? 'not written down'}</strong>
          </div>
          <div>Date: {day(Date.now())}</div>
          <div>Parcels: {orders.length}</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">No.</th>
            <th scope="col">Order</th>
            <th scope="col">AWB</th>
            <th scope="col">Deliver to</th>
            <th scope="col">Pieces</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o, n) => (
            <tr key={o.id}>
              <td>{n + 1}</td>
              <td>{o.orderId}</td>
              <td>{o.awb}</td>
              <td>{[o.state, o.pincode].filter(Boolean).join(' ')}</td>
              <td>{o.pieces}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="sh-orders-two sh-orders-sign">
        <div>Handed over by (name, signature)</div>
        <div>Received by the courier (name, signature, time)</div>
      </div>
    </article>
  );
}
