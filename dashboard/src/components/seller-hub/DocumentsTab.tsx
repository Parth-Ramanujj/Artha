import { useRef, useState } from 'react';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useToast } from './texts/useToast';
import { useMt } from '../../i18n/marketing';
import { sellerHubApi } from '../../services/api';
import type { SellerDocument, SellerDocumentList } from '../../types/sellerHub';
import { DocumentForm } from './DocumentForm';
import { DOCUMENT_LABEL, EXPIRY_LABEL, READINESS_LABEL, dayText, expiryState, indiaToday } from './labels';

/** The papers the business has, with their numbers, expiry dates and copies. */
export function DocumentsTab({ list }: { list: SellerDocumentList }) {
  const { items: documents, canUpload, uploadBlockedReason } = list;
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const add = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<SellerDocument | 'new' | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const paperToUpload = useRef('');
  const [percent, setPercent] = useState(0);
  const today = indiaToday();
  const remove = useMutation({
    mutationFn: sellerHubApi.deleteDocument,
    onError: e => toast.error(mt('Could not delete'), e.message),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['seller-hub'] }),
  });
  const upload = useMutation({
    mutationKey: ['seller-hub-upload'],
    mutationFn: ({ id, file }: { id: string; file: File }) => {
      setPercent(0);
      return sellerHubApi.uploadDocument(id, file, setPercent);
    },
    onSuccess: () => toast.success(mt('Saved')),
    onError: e => toast.error(mt('Upload failed'), e.message),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['seller-hub'] }),
  });
  // Not upload.isPending: this tab may have been left and opened again during the upload.
  const running = useMutationState({
    filters: { mutationKey: ['seller-hub-upload'], status: 'pending' },
    select: m => (m.state.variables as { id: string }).id,
  })[0];
  const view = async (id: string) => {
    const tab = window.open('', '_blank'); // before the download: later the browser would block it as a pop-up
    if (!tab) {
      toast.error(mt('Could not open the copy'), mt('Allow pop-ups for this site and try again.'));
      return;
    }
    try {
      const url = URL.createObjectURL(await sellerHubApi.documentFile(id));
      tab.location.href = url;
      // Not after a fixed time: the browser's own Download button reads the address again.
      const timer = setInterval(() => {
        if (!tab.closed) return;
        clearInterval(timer);
        URL.revokeObjectURL(url);
      }, 1000);
    } catch (e) {
      tab.close();
      toast.error(mt('Could not open the copy'), (e as Error).message);
    }
  };

  return (
    <>
      <div className="sh-bar">
        <p>{mt('Write down the papers you have. Never enter an Aadhaar number.')}</p>
        <button type="button" ref={add} className="btn btn-primary" onClick={() => setEditing('new')}>
          <Plus size={16} aria-hidden="true" /> {mt('Add document')}
        </button>
      </div>
      <p className="sh-note">
        {mt('Do not upload Aadhaar. Marketplaces that need it ask for it on their own site.')}
        {canUpload && ` ${mt('PDF, JPG, PNG or WebP, up to 5 MB.')}`}
      </p>
      {!canUpload && uploadBlockedReason && (
        <p className="sh-note is-warn">
          {mt(uploadBlockedReason) /* the server's two reasons are in seller-hub.json */}
        </p>
      )}
      <input
        ref={picker}
        type="file"
        hidden
        accept="application/pdf,image/jpeg,image/png,image/webp"
        aria-label={mt('Upload')}
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = ''; // so that the same file can be chosen again
          if (!file) return;
          if (file.size > 5 * 1024 * 1024) toast.error(mt('Upload failed'), mt('The file is over 5 MB.'));
          else upload.mutate({ id: paperToUpload.current, file });
        }}
      />
      {documents.length ? (
        <div className="sh-table-wrap" role="region" aria-label={mt('Documents')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{mt('Document')}</th>
                <th scope="col">{mt('Label')}</th>
                <th scope="col">{mt('Number')}</th>
                <th scope="col">{mt('Expires on')}</th>
                <th scope="col">{mt('Saved copy')}</th>
                <th scope="col">{mt('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {documents.map(d => {
                const type = mt(DOCUMENT_LABEL[d.type]);
                const name = d.label ? `${type}, ${d.label}` : type;
                const expiry = expiryState(d.expiresOn, today);
                const uploadText = d.hasFile ? mt('Replace copy') : mt('Upload');
                return (
                  <tr key={d.id}>
                    <th scope="row">{type}</th>
                    <td>{d.label}</td>
                    <td>
                      {d.number ??
                        (!d.hasFile && <span className="sh-chip is-empty">{mt(READINESS_LABEL.empty)}</span>)}
                    </td>
                    <td>
                      {d.expiresOn && dayText(d.expiresOn)}{' '}
                      {expiry && <span className={`sh-chip is-${expiry}`}>{mt(EXPIRY_LABEL[expiry])}</span>}
                    </td>
                    <td>
                      <div className="sh-row">
                        {d.hasFile && (
                          <button
                            type="button"
                            className="btn btn-secondary sh-small"
                            aria-label={`${mt('View')}: ${name}`}
                            onClick={() => void view(d.id)}
                          >
                            {mt('View')}
                          </button>
                        )}
                        {canUpload && (
                          <button
                            type="button"
                            className="btn btn-secondary sh-small"
                            aria-label={`${uploadText}: ${name}`}
                            aria-disabled={!!running} // `disabled` would take the keyboard focus away
                            onClick={() => {
                              if (running) return;
                              paperToUpload.current = d.id;
                              picker.current?.click();
                            }}
                          >
                            {uploadText}
                          </button>
                        )}
                        {running === d.id && (
                          <span className="sh-muted">
                            <span role="status">{mt('Uploading…')}</span> {upload.isPending && `${percent}%`}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="sh-row">
                        <button
                          type="button"
                          className="btn btn-secondary sh-small"
                          aria-label={`${mt('Edit')}: ${name}`}
                          onClick={() => setEditing(d)}
                        >
                          {mt('Edit')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary sh-small"
                          aria-label={`${mt('Delete')}: ${name}`}
                          disabled={remove.isPending}
                          onClick={() => {
                            const question = d.hasFile
                              ? mt('Delete this paper from the list? Its saved copy is deleted too.')
                              : mt('Delete this paper from the list?');
                            if (!window.confirm(question)) return;
                            remove.mutate(d.id);
                            add.current?.focus(); // this row is about to go, and the focus with it
                          }}
                        >
                          {mt('Delete')}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sh-muted">{mt('No papers yet.')}</p>
      )}
      {editing && <DocumentForm document={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
