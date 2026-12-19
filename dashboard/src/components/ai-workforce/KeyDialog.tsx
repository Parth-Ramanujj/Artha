import type { ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { Modal } from '../Modal';
import { useToast } from '../Toast';

interface KeyDialogProps {
  title: string;
  /** Who the key is for, e.g. "the partner". */
  giveTo: string;
  apiKey: string;
  onClose: () => void;
  children?: ReactNode;
}

/** Shows a new API key, once. Esc or a click beside the dialog asks first: the key cannot be shown again. */
export function KeyDialog({ title, giveTo, apiKey, onClose, children }: KeyDialogProps) {
  const toast = useToast();
  return (
    <Modal
      onClose={() => window.confirm('Close without the key? It cannot be shown again.') && onClose()}
      title={title}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <p>Give this API key to {giveTo}. It is shown only once.</p>
      <div className="aw-key">
        <code>{apiKey}</code>
        <button
          className="btn btn-secondary"
          aria-label="Copy API key"
          onClick={() =>
            navigator.clipboard
              .writeText(apiKey)
              .then(() => toast.success('API key copied'))
              .catch(() => toast.error('Could not copy', 'Select the key and copy it yourself.'))
          }
        >
          <Copy size={14} />
        </button>
      </div>
      {children}
    </Modal>
  );
}
