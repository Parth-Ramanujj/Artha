import { useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Modal } from '../Modal';
import { useToast } from './texts/useToast';
import { useUnsavedWarning } from '../../hooks/useUnsavedWarning';
import { useMt } from '../../i18n/marketing';
import { sellerHubApi } from '../../services/api';
import type {
  Capability,
  PlatformCategory,
  PlatformMode,
  PlatformRequirement,
  RequirementKey,
  SavePlatform,
  SellerPlatform,
} from '../../types/sellerHub';
import {
  CAPABILITY_LABEL,
  CATEGORY_LABEL,
  MODE_LABEL,
  REQUIREMENT_LABEL,
  idFromName,
  indiaToday,
  keysOf,
  papersToChoose,
} from './labels';
import { PlatformRules } from './PlatformRules';

const MAX_PAPERS = 30;

/** Field by field: the API refuses the other columns of a loaded row. */
const startFrom = (p?: SellerPlatform): SavePlatform => ({
  name: p?.name ?? '',
  category: p?.category ?? 'all',
  needsApproval: p?.needsApproval ?? false,
  modes: p?.modes ?? ['manual'],
  capabilities: p?.capabilities ?? [],
  apiNote: p?.apiNote ?? '',
  requirements: p?.requirements ?? [],
  feeNotes: p?.feeNotes ?? '',
  feeRules: p?.feeRules ?? [],
  gstOnFeesPct: p?.gstOnFeesPct ?? 18,
  listingRules: p?.listingRules ?? {},
  imageRules: p?.imageRules ?? {},
  dispatchSlaHours: p?.dispatchSlaHours ?? 48,
  signupUrl: p?.signupUrl ?? null,
  panelUrl: p?.panelUrl ?? null,
  feeSourceUrl: p?.feeSourceUrl ?? null,
  docsSourceUrl: p?.docsSourceUrl ?? null,
  lastVerifiedAt: p?.lastVerifiedAt ?? indiaToday(),
  isActive: p?.isActive ?? true,
});

/** Add a marketplace, or change one. Super admin only. */
export function PlatformForm({ platform, onClose }: { platform?: SellerPlatform; onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const addPaper = useRef<HTMLButtonElement>(null);
  const [before] = useState(() => startFrom(platform));
  const [form, setForm] = useState(before);
  const [typedId, setTypedId] = useState<string | null>(null);
  const id = typedId ?? idFromName(form.name);
  const set = (patch: Partial<SavePlatform>) => setForm(f => ({ ...f, ...patch }));
  const setPaper = (n: number, patch: Partial<PlatformRequirement>) =>
    set({ requirements: form.requirements.map((r, i) => (i === n ? { ...r, ...patch } : r)) });
  const usedPapers = new Set(form.requirements.map(r => r.key));

  const dirty = typedId !== null || JSON.stringify(form) !== JSON.stringify(before);
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const { bannedWords } = form.listingRules;
      const body: SavePlatform = {
        ...form,
        listingRules: { ...form.listingRules, bannedWords: bannedWords?.map(w => w.trim()).filter(Boolean) },
      };
      return platform ? sellerHubApi.updatePlatform(platform.id, body) : sellerHubApi.createPlatform({ ...body, id });
    },
    onSuccess: () => {
      toast.success(mt('Saved'));
      void qc.invalidateQueries({ queryKey: ['seller-hub'] });
      if (formRef.current) onClose(); // without the form: closed meanwhile, another window can be open
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  const link = (label: string, field: 'signupUrl' | 'panelUrl' | 'feeSourceUrl' | 'docsSourceUrl') => (
    <label>
      {label}
      <input
        type="url"
        className="input"
        placeholder="https://"
        pattern="https://.+"
        title={mt('A link that starts with https://')}
        maxLength={500}
        value={form[field] ?? ''}
        onChange={e => set({ [field]: e.target.value || null })}
      />
    </label>
  );

  return (
    <Modal
      title={platform ? mt('Edit {{name}}', { name: platform.name }) : mt('Add marketplace')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal is-wide"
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
        <div className="sh-fields">
          <label>
            {mt('Name')}
            <input
              className="input"
              required
              maxLength={80}
              pattern=".*\S.*"
              value={form.name}
              onChange={e => set({ name: e.target.value })}
            />
          </label>
          {!platform && (
            <label>
              {mt('Id (cannot be changed later)')}
              <input
                className="input"
                required
                maxLength={40}
                pattern="[a-z0-9\-]{2,40}"
                title={mt('2 to 40 characters: small English letters, digits and -')}
                value={id}
                onChange={e => setTypedId(e.target.value)}
              />
            </label>
          )}
          <label>
            {mt('Group')}
            <select value={form.category} onChange={e => set({ category: e.target.value as PlatformCategory })}>
              {keysOf(CATEGORY_LABEL).map(c => (
                <option key={c} value={c}>
                  {mt(CATEGORY_LABEL[c])}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset>
          <legend>{mt('How products will get there')}</legend>
          {keysOf(MODE_LABEL).map(m => (
            <label key={m} className="sh-check">
              <input
                type="checkbox"
                required={!form.modes.length}
                checked={form.modes.includes(m)}
                onChange={e =>
                  set({ modes: e.target.checked ? [...form.modes, m] : form.modes.filter(other => other !== m) })
                }
              />
              {mt(MODE_LABEL[m])}
            </label>
          ))}
          {form.modes.length > 1 && (
            <label>
              {mt('The main way')}
              <select
                value={form.modes[0]}
                onChange={e => {
                  const main = e.target.value as PlatformMode;
                  set({ modes: [main, ...form.modes.filter(m => m !== main)] });
                }}
              >
                {form.modes.map(m => (
                  <option key={m} value={m}>
                    {mt(MODE_LABEL[m])}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        <label className="sh-check">
          <input
            type="checkbox"
            checked={form.needsApproval}
            onChange={e => set({ needsApproval: e.target.checked })}
          />
          {mt('Needs approval')}
        </label>

        <fieldset>
          <legend>{mt('Papers')}</legend>
          {form.requirements.map((r, n) => (
            <div className="sh-paper" key={n}>
              <select
                aria-label={mt('Paper {{n}}', { n: n + 1 })}
                value={r.key}
                onChange={e => setPaper(n, { key: e.target.value as RequirementKey })}
              >
                {papersToChoose(REQUIREMENT_LABEL, r.key).map(k => (
                  <option key={k} value={k} disabled={k !== 'other' && k !== r.key && usedPapers.has(k)}>
                    {mt(REQUIREMENT_LABEL[k])}
                  </option>
                ))}
              </select>
              <select
                aria-label={mt('When paper {{n}} is asked', { n: n + 1 })}
                value={r.need}
                onChange={e => setPaper(n, { need: e.target.value as PlatformRequirement['need'] })}
              >
                <option value="must">{mt('Always')}</option>
                <option value="if">{mt('Only if')}</option>
              </select>
              <input
                className="input"
                aria-label={mt('Note for paper {{n}}', { n: n + 1 })}
                placeholder={r.key === 'other' ? mt('Name of the paper') : mt('Note')}
                required={r.key === 'other'}
                maxLength={200}
                value={r.note ?? ''}
                onChange={e => setPaper(n, { note: e.target.value || undefined })}
              />
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-label={mt('Remove paper {{n}}', { n: n + 1 })}
                onClick={() => {
                  set({ requirements: form.requirements.filter((_, i) => i !== n) });
                  addPaper.current?.focus(); // this button is about to go, and the focus with it
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            type="button"
            ref={addPaper}
            className="btn btn-secondary sh-small"
            disabled={form.requirements.length >= MAX_PAPERS}
            onClick={() => {
              const key = papersToChoose(REQUIREMENT_LABEL, '').find(k => k === 'other' || !usedPapers.has(k))!;
              set({ requirements: [...form.requirements, { key, need: 'must' }] });
            }}
          >
            <Plus size={14} aria-hidden="true" /> {mt('Add paper')}
          </button>
        </fieldset>

        <PlatformRules form={form} set={set} />

        <label>
          {mt('Fees')}
          <textarea
            className="input"
            rows={4}
            maxLength={3000}
            value={form.feeNotes}
            onChange={e => set({ feeNotes: e.target.value })}
          />
        </label>
        <label>
          {mt('About its API')}
          <textarea
            className="input"
            rows={3}
            maxLength={1000}
            value={form.apiNote}
            onChange={e => set({ apiNote: e.target.value })}
          />
        </label>
        <fieldset>
          <legend>{mt('Its API can')}</legend>
          {keysOf(CAPABILITY_LABEL).map((c: Capability) => (
            <label key={c} className="sh-check">
              <input
                type="checkbox"
                checked={form.capabilities.includes(c)}
                onChange={e =>
                  set({
                    capabilities: e.target.checked ? [...form.capabilities, c] : form.capabilities.filter(x => x !== c),
                  })
                }
              />
              {mt(CAPABILITY_LABEL[c])}
            </label>
          ))}
        </fieldset>

        <div className="sh-fields">
          {link(mt('Sign-up page'), 'signupUrl')}
          {link(mt('Seller panel'), 'panelUrl')}
          {link(mt('Fees page'), 'feeSourceUrl')}
          {link(mt('Papers page'), 'docsSourceUrl')}
        </div>
        <div className="sh-row">
          <label>
            {mt('Checked on')}
            <input
              type="date"
              className="input"
              required
              min="2000-01-01"
              max="2099-12-31"
              value={form.lastVerifiedAt}
              onChange={e => set({ lastVerifiedAt: e.target.value })}
            />
          </label>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            onClick={() => set({ lastVerifiedAt: indiaToday() })}
          >
            {mt('I checked this today')}
          </button>
        </div>
        {platform && (
          <div>
            <label className="sh-check">
              <input
                type="checkbox"
                aria-describedby={`${formId}-hide`}
                checked={form.isActive}
                onChange={e => set({ isActive: e.target.checked })}
              />
              {mt('Show to customers')}
            </label>
            <p id={`${formId}-hide`} className="sh-muted">
              {mt("Hiding it also removes it from customers' boards. Their notes stay saved.")}
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}
