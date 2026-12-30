import { useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal } from '../Modal';
import { useToast } from './texts/useToast';
import { useUnsavedWarning } from '../../hooks/useUnsavedWarning';
import { useMt } from '../../i18n/marketing';
import { sellerHubApi } from '../../services/api';
import { changedFields } from '../../utils/changedFields';
import type { DocumentType, SellerDocument } from '../../types/sellerHub';
import { DOCUMENT_LABEL, papersToChoose } from './labels';

/** A new one starts without a type, so that none is saved by accident. */
type Form = Omit<SellerDocument, 'id' | 'type' | 'hasFile'> & { type: DocumentType | '' };

/** Write down a paper, or change what is written about it. */
export function DocumentForm({ document: paper, onClose }: { document?: SellerDocument; onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [before] = useState<Form>(() => ({
    type: paper?.type ?? '',
    label: paper?.label ?? null,
    number: paper?.number ?? null,
    expiresOn: paper?.expiresOn ?? null,
    notes: paper?.notes ?? null,
  }));
  const [form, setForm] = useState(before);
  const set = (patch: Partial<Form>) => setForm(f => ({ ...f, ...patch }));
  const changes = changedFields(before, form);
  const dirty = Object.keys(changes).length > 0;
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { ...changes, type: form.type as DocumentType }; // the API wants the type on every save
      return paper ? sellerHubApi.updateDocument(paper.id, body) : sellerHubApi.createDocument(body);
    },
    onSuccess: () => {
      toast.success(mt('Saved'));
      void qc.invalidateQueries({ queryKey: ['seller-hub'] });
      if (formRef.current) onClose(); // without the form: closed meanwhile, another window can be open
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  return (
    <Modal
      title={paper ? mt('Edit document') : mt('Add document')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={!dirty || save.isPending}>
            {save.isPending ? mt('Saving…') : mt('Save')}
          </button>
        </>
      }
    >
      <form
        id={formId}
        ref={formRef}
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label>
          {mt('Document')}
          <select required value={form.type} onChange={e => set({ type: e.target.value as DocumentType })}>
            <option value="" disabled>
              {mt('Choose…')}
            </option>
            {papersToChoose(DOCUMENT_LABEL, before.type).map(t => (
              <option key={t} value={t}>
                {mt(DOCUMENT_LABEL[t])}
              </option>
            ))}
          </select>
        </label>
        <label>
          {mt('Label')}
          <input
            className="input"
            maxLength={100}
            value={form.label ?? ''}
            onChange={e => set({ label: e.target.value || null })}
          />
        </label>
        <div className="sh-fields">
          <label>
            {mt('Number')}
            <input
              className="input"
              maxLength={60}
              value={form.number ?? ''}
              onChange={e => set({ number: e.target.value || null })}
            />
          </label>
          <label>
            {mt('Expires on')}
            <input
              type="date"
              className="input"
              min="2000-01-01"
              max="2099-12-31"
              value={form.expiresOn ?? ''}
              onChange={e => set({ expiresOn: e.target.value || null })}
            />
          </label>
        </div>
        <label>
          {mt('Notes')}
          <textarea
            className="input"
            rows={3}
            maxLength={500}
            value={form.notes ?? ''}
            onChange={e => set({ notes: e.target.value || null })}
          />
        </label>
      </form>
    </Modal>
  );
}
