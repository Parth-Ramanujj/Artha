import { useEffect, useRef, useState } from 'react';
import { MessageSquareText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cannedResponseApi, type CannedResponse } from '../../services/api';
import { fillQuickReply, shortcutLabel, type QuickReplyContact } from '../../utils/quickReply';
import './QuickReplies.css';

interface QuickRepliesProps {
  /** The composer text; "/short" filters by shortcut like in WhatsApp chats. */
  draft: string;
  onPick: (content: string) => void;
  /** Who the open chat is with; fills {{name}} and {{phone}}. */
  contact?: QuickReplyContact;
  className?: string;
}

/** Canned responses inside a chat composer's form: a button, or type "/" plus a shortcut. */
export function QuickReplies({ draft, onPick, contact, className = 'btn btn-secondary' }: QuickRepliesProps) {
  const root = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<CannedResponse[] | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if ((open || draft.startsWith('/')) && items === null) {
      cannedResponseApi
        .list({ limit: 100 })
        .then(setItems)
        .catch(() => setItems([]));
    }
  }, [open, draft, items]);

  const query = draft.startsWith('/') ? draft.slice(1).toLowerCase() : '';
  const slash = draft.startsWith('/') && !draft.includes(' ');
  const shown = (items ?? []).filter(
    c => !query || c.shortcut.toLowerCase().includes(query) || c.title.toLowerCase().includes(query),
  );
  const visible = open || slash;

  const pick = (c: CannedResponse) => {
    onPick(fillQuickReply(c.content, contact));
    setOpen(false);
  };

  // Enter on "/welcome" inserts the reply; without this the customer would get the shortcut itself.
  useEffect(() => {
    const form = root.current?.closest('form');
    if (!form || !slash || (items && !shown.length)) return;
    const onSubmit = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (shown[0]) pick(shown[0]);
    };
    form.addEventListener('submit', onSubmit);
    return () => form.removeEventListener('submit', onSubmit);
  });

  return (
    <div className="quick-replies" ref={root}>
      <button
        type="button"
        className={className}
        aria-label="Quick replies"
        aria-expanded={visible}
        title="Quick replies (or type / and a shortcut)"
        onClick={() => setOpen(o => !o)}
      >
        <MessageSquareText size={16} />
      </button>
      {visible && (
        <div className="quick-replies-menu" role="listbox" aria-label="Quick replies">
          {items === null ? (
            <p>Loading…</p>
          ) : shown.length === 0 ? (
            <p>
              {items.length === 0 ? (
                <>
                  No quick replies yet. <Link to="/canned-responses">Create them in Canned Responses</Link>.
                </>
              ) : (
                'No quick reply matches.'
              )}
            </p>
          ) : (
            shown.slice(0, 20).map(c => (
              <button key={c.id} type="button" role="option" aria-selected={false} onClick={() => pick(c)}>
                <strong>{c.title}</strong>
                <span>{shortcutLabel(c.shortcut)} · {c.content.slice(0, 80)}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
