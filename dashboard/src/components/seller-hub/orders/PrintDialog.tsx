import { Printer } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { Modal } from '../../Modal';
import { useHub } from '../hub';
import { InvoicePaper, LabelPaper, ManifestPaper } from './papers';
import { byProblem, fixLink } from './orderRules';
import type { DocumentKind, PrintedDocuments } from './types';
import { serverText } from '../texts/serverText';

/** The papers as they will be printed, and what stops the other orders. */
export function PrintDialog({
  documents,
  onOpenOrder,
  onClose,
}: {
  documents: PrintedDocuments;
  onOpenOrder: (id: string) => void;
  onClose: () => void;
}) {
  const mt = useMt();
  const { can, open, platformName } = useHub();
  const { kind, seller, invoices, labels, manifests, blocked } = documents;
  const title: Record<DocumentKind, string> = {
    invoice: mt('Invoices'),
    label: mt('Labels for the parcels'),
    manifest: mt('Courier list'),
  };
  const papers = invoices.length + labels.length + manifests.length;
  const problems = byProblem(blocked).map(p => ({ ...p, fix: fixLink(p.problem) }));
  const areaOf = { profile: 'papers', catalog: 'catalog' } as const;
  return (
    <Modal
      title={title[kind]}
      onClose={onClose}
      closeLabel={mt('Close')}
      className="sh-modal is-wide"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {mt('Close')}
          </button>
          <button type="button" className="btn btn-primary" disabled={!papers} onClick={() => window.print()}>
            <Printer size={16} aria-hidden="true" /> {mt('Print')}
          </button>
        </>
      }
    >
      {blocked.length > 0 && (
        <section className="sh-note is-warn" role="alert">
          <p>
            <strong>{mt('Not ready to print: {{count}}', { count: blocked.length })}</strong>
          </p>
          <ul>
            {problems.map(({ problem, orders, fix }) => (
              <li key={problem}>
                {serverText(mt, problem)}{' '}
                {fix && can(areaOf[fix.tab]) && (
                  <button type="button" className="btn btn-secondary sh-small" onClick={() => open(fix.link)}>
                    {fix.tab === 'profile' ? mt('Open business details') : mt('Open the catalog')}
                  </button>
                )}
                <div className="sh-orders-long">
                  {mt('Orders')}:{' '}
                  {orders.map(o => (
                    <button key={o.id} type="button" className="sh-link" onClick={() => onOpenOrder(o.id)}>
                      {o.orderId}
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {problems.some(p => p.fix && !can(areaOf[p.fix.tab])) && (
            <p>{mt('Your role in the Seller Hub does not include this. Ask the owner of the business.')}</p>
          )}
        </section>
      )}
      {papers > 0 && kind === 'label' && (
        <p className="sh-muted">
          {mt(
            'Paper: 4 x 6 inch. Artha does not have the street address of the buyer: write it by hand, or use the label of the marketplace when it gives one.',
          )}
        </p>
      )}
      {papers > 0 && kind !== 'label' && <p className="sh-muted">{mt('Paper: A4.')}</p>}
      {papers > 0 && (
        <div className="sh-orders-scroll" role="region" aria-label={title[kind]} tabIndex={0}>
          <div className={`sh-orders-print is-${kind}`} lang="en">
            {invoices.map(i => (
              <InvoicePaper key={i.id} invoice={i} />
            ))}
            {labels.map(l => (
              <LabelPaper key={l.id} label={l} seller={seller} platform={platformName(l.platformId)} />
            ))}
            {manifests.map(m => (
              <ManifestPaper key={m.courier ?? ''} manifest={m} seller={seller} />
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
