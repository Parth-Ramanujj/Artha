import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FileText, Inbox, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { whatsappFormApi } from '../services/api';
import type { WhatsAppForm } from '../types/whatsappForm';
import { FLOW_CATEGORY_OPTIONS } from '../types/whatsappForm';
import { useSessionsQuery } from '../hooks/queries';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { PageHeader } from '../components/PageHeader';
import { DeleteFormModal } from '../components/whatsapp-forms/DeleteFormModal';
import { SendFormModal } from '../components/whatsapp-forms/SendFormModal';
import { ResponsesModal } from '../components/whatsapp-forms/ResponsesModal';
import { formScreens, formStatusLabel, isLiveForm } from '../utils/whatsappForm';
import './WhatsAppForms.css';

const categoryLabel = (value: string) => FLOW_CATEGORY_OPTIONS.find(o => o.value === value)?.label ?? value;

export function WhatsAppForms() {
  useDocumentTitle('WhatsApp Forms');
  const navigate = useNavigate();
  const { canWrite } = useRole();
  const sessionsQuery = useSessionsQuery();
  const cloudSessions = (sessionsQuery.data ?? []).filter(s => s.engineType === 'cloud-api');

  const [forms, setForms] = useState<WhatsAppForm[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sendTarget, setSendTarget] = useState<WhatsAppForm | null>(null);
  const [responsesTarget, setResponsesTarget] = useState<WhatsAppForm | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WhatsAppForm | null>(null);

  const load = () => {
    whatsappFormApi
      .list()
      .then(setForms)
      .catch((err: Error) => setError(err.message));
  };

  useEffect(() => {
    if (canWrite) load();
  }, [canWrite]);

  // The server gives forms, and the answers customers sent, only to operators and admins.
  if (!canWrite) {
    return (
      <div className="wf-page">
        <PageHeader title="WhatsApp Forms" badge="View only" />
        <p className="wf-help">Your access is view-only. Ask an admin for operator access to see and edit forms.</p>
      </div>
    );
  }

  return (
    <div className="wf-page">
      <PageHeader
        title="WhatsApp Forms"
        subtitle="Design WhatsApp Forms visually without writing JSON"
        action={{ label: 'New form', icon: <Plus size={16} />, onClick: () => navigate('/whatsapp-forms/new') }}
      />

      {error && <p className="wf-error" role="alert">{error}</p>}

      {forms === null && !error && <p className="wf-help">Loading forms…</p>}

      {forms?.length === 0 && (
        <div className="wf-empty">
          <FileText size={36} />
          <h3>No forms yet</h3>
          <p>Build a form with screens and fields. Publish it to WhatsApp and send it to customers.</p>
          <Link to="/whatsapp-forms/new" className="btn btn-primary">
            <Plus size={14} /> Create your first form
          </Link>
        </div>
      )}

      {forms && forms.length > 0 && (
        <ul className="wf-form-grid">
          {forms.map(form => {
            const screens = formScreens(form);
            const fields = screens.reduce((n, s) => n + s.components.filter(c => c.name).length, 0);
            const live = isLiveForm(form);
            return (
              <li key={form.id} className="wf-panel wf-form-card">
                <div className="wf-form-card-head">
                  <h3>{form.name}</h3>
                  <span className={`wf-status wf-status-${live ? 'published' : 'draft'}`}>{formStatusLabel(live, form.status)}</span>
                </div>
                <p className="wf-help">
                  {categoryLabel(form.category)} · {screens.length} screen{screens.length === 1 ? '' : 's'} · {fields} field{fields === 1 ? '' : 's'}
                </p>
                <p className="wf-help">Updated {new Date(form.updatedAt).toLocaleString()}</p>
                <div className="wf-form-card-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => navigate(`/whatsapp-forms/${form.id}`)}>
                    <Pencil size={14} /> Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setSendTarget(form)}
                    disabled={!live || cloudSessions.length === 0}
                    title={live ? undefined : 'Publish the form first'}
                  >
                    <Send size={14} /> Send
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setResponsesTarget(form)}>
                    <Inbox size={14} /> Responses
                  </button>
                  <button type="button" className="btn btn-danger" onClick={() => setDeleteTarget(form)} aria-label={`Delete ${form.name}`}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {sendTarget && (
        <SendFormModal formId={sendTarget.id} formName={sendTarget.name} sessions={cloudSessions} onClose={() => setSendTarget(null)} />
      )}

      {responsesTarget && (
        <ResponsesModal formId={responsesTarget.id} formName={responsesTarget.name} onClose={() => setResponsesTarget(null)} />
      )}

      {deleteTarget && (
        <DeleteFormModal
          form={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            setDeleteTarget(null);
            load();
          }}
        />
      )}
    </div>
  );
}
