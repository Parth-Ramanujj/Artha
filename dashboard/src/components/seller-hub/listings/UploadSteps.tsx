import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Modal } from '../../Modal';
import { saveBlob } from '../../scraping/form';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { sellerHubApi } from '../../../services/api';
import { query, useHub } from '../hub';
import { FileButton } from '../kit';
import { indiaToday } from '../labels';
import { OutLinks } from '../parts';
import { listingsApi } from './api';
import type { FileFormat, MarketplaceAnswer } from './types';

interface FileOrder {
  /** Part of the name of the saved file. */
  name: string;
  type: FileFormat | 'xlsm';
  make: () => Promise<Blob>;
  /** The SKUs in it become Sent. */
  sends?: boolean;
}

interface Props {
  platformId: string;
  byHand: boolean;
  inFile: number;
  /** Statuses can have changed. */
  onChanged: () => void;
  /** Shows the SKUs in this state in the list. */
  onShow: (state: 'problems' | 'rejected') => void;
}

/** From the catalog to the marketplace in five steps, with the files. */
export function UploadSteps({ platformId, byHand, inFile, onChanged, onShow }: Props) {
  const mt = useMt();
  const toast = useToast();
  const { can, open, platforms, platformName } = useHub();
  const [live, setLive] = useState(false);
  const [answer, setAnswer] = useState<MarketplaceAnswer | null>(null);
  const name = platformName(platformId);
  const channels = useQuery({
    queryKey: ['seller-hub', 'channels'],
    queryFn: sellerHubApi.channels,
    enabled: can('onboarding'),
  });
  const ownPanel = channels.data?.items.find(c => c.platformId === platformId)?.panelUrl;
  const panelUrl = ownPanel ?? platforms.find(p => p.id === platformId)?.panelUrl ?? null;

  const download = useMutation({
    mutationFn: async (file: FileOrder) =>
      saveBlob(await file.make(), `${platformId}-${file.name}-${indiaToday()}.${file.type}`),
    onSuccess: (_, { sends }) =>
      sends
        ? toast.success(
            mt('File downloaded'),
            mt('The SKUs in it are now Sent. Next: upload it at {{name}}.', { name }),
          )
        : toast.success(mt('File downloaded')),
    onError: e => toast.error(mt('Could not make the file'), e.message),
    onSettled: onChanged, // also after an error: the server can have marked them before the connection broke
  });
  const read = useMutation({
    mutationFn: (file: File) => listingsApi.readAnswer(platformId, file, mt),
    onSuccess: setAnswer,
    onError: e => toast.error(mt('Could not read the file'), e.message),
    onSettled: onChanged,
  });
  const busy = download.isPending || read.isPending;
  const start = (file: FileOrder) => {
    if (!busy) download.mutate(file);
  };
  const fileButton = (label: string, onClick: () => void, primary = false) => (
    <button
      type="button"
      className={`btn ${primary ? 'btn-primary' : 'btn-secondary'} sh-small`}
      aria-disabled={busy} // `disabled` would take the keyboard focus away
      onClick={onClick}
    >
      <Download size={14} aria-hidden="true" /> {label}
    </button>
  );
  const listingFile = (type: FileFormat) =>
    start({
      name: byHand ? 'listing-sheet' : 'listings',
      type,
      make: () => listingsApi.file(platformId, type, live),
      sends: !byHand,
    });
  const stockFile = (type: FileFormat) =>
    start({ name: 'stock-and-price', type, make: () => listingsApi.stockFile(platformId, type) });

  return (
    <>
      <p className="sh-note">
        {byHand
          ? mt(
              '{{name}} has no bulk upload. Artha makes a listing sheet: open it beside the seller panel of {{name}} and add the products there by hand.',
              { name },
            )
          : mt(
              'Artha makes the upload file. You upload it in the seller panel of {{name}} yourself, and bring its answer file back here.',
              { name },
            )}
      </p>
      <ol className="sh-listings-steps">
        <li>
          <h3 className="sh-listings-title">{mt('Choose the categories and columns')}</h3>
          <p className="sh-muted">
            {mt('Say what {{name}} calls your categories, and what goes in each column of its file.', { name })}
          </p>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            onClick={() => open(`listings${query({ platform: platformId, view: 'mapping' })}`)}
          >
            {mt('Categories and columns')}
          </button>
        </li>
        <li>
          <h3 className="sh-listings-title">{mt('Fix the problems')}</h3>
          <p className="sh-muted">
            {mt('A SKU with a problem stays out of the file. The list below says what to fix.')}
          </p>
          <button type="button" className="btn btn-secondary sh-small" onClick={() => onShow('problems')}>
            {mt('Show SKUs with problems')}
          </button>
        </li>
        <li>
          <h3 className="sh-listings-title">
            {byHand ? mt('Download the listing sheet') : mt('Download the upload file')}
          </h3>
          <p>
            {byHand
              ? mt('SKUs in it: {{n}}, all without a problem.', { n: inFile })
              : mt('SKUs in it: {{n}}, all without a problem. They become Sent.', { n: inFile })}
          </p>
          <div className="sh-row">
            {fileButton('Excel (XLSX)', () => listingFile('xlsx'), true)}
            {fileButton('CSV', () => listingFile('csv'))}
            {!byHand && (
              <FileButton
                accept=".xlsx,.xlsm"
                disabled={busy}
                onFile={file =>
                  start({
                    name: 'filled',
                    type: /\.xlsm$/i.test(file.name) ? 'xlsm' : 'xlsx',
                    make: () => listingsApi.fill(platformId, file, live, mt),
                    sends: true,
                  })
                }
              >
                {mt("Fill the marketplace's own file")}
              </FileButton>
            )}
          </div>
          {!byHand && (
            <p className="sh-muted">
              {mt('Its own file: choose the empty template you downloaded from {{name}}. You get it back filled in.', {
                name,
              })}
            </p>
          )}
          <label className="sh-listings-tick">
            <input type="checkbox" checked={live} onChange={e => setLive(e.target.checked)} />
            <span>
              {mt('Also put in the SKUs that are live')}
              <span className="sh-muted">
                {' '}
                {mt(
                  'Only to change something there. They come on top of the number above and stay Live. Some marketplaces refuse a SKU they already have.',
                )}
              </span>
            </span>
          </label>
          <div className="sh-row">
            {fileButton(mt('Stock and price file'), () => stockFile('xlsx'))}
            {fileButton(`${mt('Stock and price file')} (CSV)`, () => stockFile('csv'))}
            <span className="sh-muted">{mt('Every SKU with its stock, price and MRP. It changes no status.')}</span>
          </div>
          <p role="status">{download.isPending && mt('Making the file…')}</p>
        </li>
        <li>
          <h3 className="sh-listings-title">
            {byHand ? mt('Add the products at {{name}}', { name }) : mt('Upload it at {{name}}', { name })}
          </h3>
          {panelUrl ? (
            <OutLinks links={[[mt('Seller panel'), panelUrl]]} />
          ) : (
            <p className="sh-muted">{mt('Open the seller panel of {{name}} yourself.', { name })}</p>
          )}
        </li>
        <li>
          <h3 className="sh-listings-title">
            {byHand ? mt('Say here what is live') : mt('Bring back the answer file')}
          </h3>
          <p className="sh-muted">
            {byHand
              ? mt(
                  'Tick the SKUs in the list below and set them to Live. If {{name}} gives a file with its answers, bring it here instead.',
                  { name },
                )
              : mt('{{name}} gives a file that says which SKUs are live and which are refused. Artha reads it.', {
                  name,
                })}
          </p>
          <FileButton accept=".xlsx,.csv" disabled={busy} onFile={file => read.mutate(file)}>
            {mt('Choose the answer file')}
          </FileButton>
          <p role="status">{read.isPending && mt('Reading the file…')}</p>
        </li>
      </ol>
      {answer && (
        <Modal
          title={mt('Answer of {{name}}', { name })}
          onClose={() => setAnswer(null)}
          closeLabel={mt('Close')}
          className="sh-modal"
          footer={
            <>
              {answer.rejected > 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setAnswer(null);
                    onShow('rejected');
                  }}
                >
                  {mt('Show the refused SKUs')}
                </button>
              )}
              <button type="button" className="btn btn-secondary" onClick={() => setAnswer(null)}>
                {mt('Close')}
              </button>
            </>
          }
        >
          <ul>
            <li>{mt('Live: {{n}}', { n: answer.live })}</li>
            <li>{mt('Refused: {{n}}', { n: answer.rejected })}</li>
            <li>{mt('Still waiting: {{n}}. Their status did not change.', { n: answer.waiting })}</li>
          </ul>
          <p className="sh-muted">
            {mt('Columns that were read: {{names}}', {
              names: Object.values(answer.columns).filter(Boolean).join(', '),
            })}
          </p>
          {answer.rejected > 0 && !answer.columns.reason && (
            <p className="sh-note is-warn">{mt('The file has no column with the reason.')}</p>
          )}
          {answer.unknownWords.length > 0 && (
            <div>
              <p>{mt('Artha does not know these words in the status column. Set these SKUs by hand:')}</p>
              <ul>
                {answer.unknownWords.map(({ word, rows }) => (
                  <li key={word}>{mt('{{word}}, rows: {{n}}', { word, n: rows })}</li>
                ))}
              </ul>
            </div>
          )}
          {answer.unknownSkuCount > 0 && (
            <div>
              <p>{mt('SKUs that are not in your catalog: {{n}}', { n: answer.unknownSkuCount })}</p>
              <p className="sh-muted">
                {answer.unknownSkus.join(', ')}
                {answer.unknownSkuCount > answer.unknownSkus.length && ' …'}
              </p>
            </div>
          )}
          {answer.notRead > 0 && (
            <p className="sh-note is-warn">
              {mt('The file is too long: {{n}} rows at its end were not read. Split it in two files.', {
                n: answer.notRead,
              })}
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
