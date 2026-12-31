import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Modal } from '../Modal';
import { whatsappFormApi } from '../../services/api';
import type { WhatsAppForm } from '../../types/whatsappForm';
import { RESPONSE_LIMIT, downloadSubmissions } from '../../utils/whatsappForm';

interface DeleteFormModalProps {
  form: WhatsAppForm;
  onClose: () => void;
  onDeleted: () => void;
}

/** Confirms deleting a form. Customers' answers go with it, so it offers them as a CSV first. */
export function DeleteFormModal({ form, onClose, onDeleted }: DeleteFormModalProps) {
  const answers = useQuery({
    queryKey: ['whatsapp-form-submissions', form.id],
    queryFn: () => whatsappFormApi.submissions(form.id),
    staleTime: 0,
  });
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = answers.data ?? [];

  const confirm = async () => {
    setDeleting(true);
    setError(null);
    try {
      await whatsappFormApi.remove(form.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the form');
      setDeleting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Delete form?"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void confirm()}
            disabled={deleting || answers.isLoading}
          >
            {deleting ? 'Deleting…' : rows.length ? 'Delete form and answers' : 'Delete'}
          </button>
        </>
      }
    >
      <p>
        "{form.name}" will be removed from Artha. A form already published to WhatsApp stays live there until it is
        deleted in Meta Business Manager.
      </p>
      {answers.isLoading && <p className="wf-help">Checking for answers…</p>}
      {answers.isError && (
        <p className="wf-error" role="alert">
          Could not check for answers. Any answers customers gave to this form will be deleted too.
        </p>
      )}
      {rows.length > 0 && (
        <>
          <p>
            <strong>
              {rows.length >= RESPONSE_LIMIT ? `More than ${RESPONSE_LIMIT - 1}` : rows.length} customer answer
              {rows.length === 1 ? '' : 's'} will be deleted permanently too.
            </strong>{' '}
            {rows.length >= RESPONSE_LIMIT
              ? `The download has only the newest ${RESPONSE_LIMIT}.`
              : 'Download them first if you need them.'}
          </p>
          <button type="button" className="btn btn-secondary" onClick={() => downloadSubmissions(form.name, rows)}>
            <Download size={14} /> Download answers (CSV)
          </button>
        </>
      )}
      {error && (
        <p className="wf-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
