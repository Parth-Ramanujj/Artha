import { useId, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Modal } from '../Modal';
import { useToast } from './texts/useToast';
import { useUnsavedWarning } from '../../hooks/useUnsavedWarning';
import { useMt } from '../../i18n/marketing';
import { sellerHubApi } from '../../services/api';
import { changedFields } from '../../utils/changedFields';
import type {
  ChannelStatus,
  PlatformReadiness,
  SaveChannel,
  SellerChannel,
  SellerPlatform,
} from '../../types/sellerHub';
import { STATUS_LABEL, STEP_LABEL, keysOf, stepsOf } from './labels';
import { OutLinks, Papers } from './parts';

interface Props {
  platform: SellerPlatform;
  /** Missing while nothing was saved for this marketplace. */
  channel?: SellerChannel;
  /** Missing until it is loaded. */
  readiness?: PlatformReadiness;
  onOpenTab?: (tab: 'profile' | 'documents') => void;
  onClose: () => void;
  /** `stillOpen` is false when this window was closed while the save ran. */
  onSaved: (stillOpen: boolean) => void;
}

/** One application: its status, date, seller id, contact and notes, with the papers the marketplace asks for. */
export function ChannelModal({ platform, channel, readiness, onOpenTab, onClose, onSaved }: Props) {
  const mt = useMt();
  const toast = useToast();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [before] = useState<Required<SaveChannel>>(() => ({
    status: channel?.status ?? 'not_started',
    doneSteps: channel?.doneSteps ?? [],
    appliedOn: channel?.appliedOn ?? null,
    sellerId: channel?.sellerId ?? null,
    contact: channel?.contact ?? null,
    panelUrl: channel?.panelUrl ?? null,
    notes: channel?.notes ?? null,
  }));
  const [form, setForm] = useState(before);
  const set = (patch: SaveChannel) => setForm(f => ({ ...f, ...patch }));
  const changes = changedFields(before, form);
  if (JSON.stringify(form.doneSteps) === JSON.stringify(before.doneSteps)) delete changes.doneSteps;
  const dirty = Object.keys(changes).length > 0;
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const save = useMutation({
    mutationFn: () => sellerHubApi.saveChannel(platform.id, changes),
    onSuccess: () => {
      toast.success(mt('Saved'));
      onSaved(!!formRef.current);
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  return (
    <Modal
      title={platform.name}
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
        <div className="sh-fields">
          <label>
            {mt('Status')}
            <select value={form.status} onChange={e => set({ status: e.target.value as ChannelStatus })}>
              {keysOf(STATUS_LABEL).map(s => (
                <option key={s} value={s}>
                  {mt(STATUS_LABEL[s])}
                </option>
              ))}
            </select>
          </label>
          <label>
            {mt('Applied on')}
            <input
              type="date"
              className="input"
              min="2000-01-01"
              max="2099-12-31"
              value={form.appliedOn ?? ''}
              onChange={e => set({ appliedOn: e.target.value || null })}
            />
          </label>
        </div>
        <fieldset>
          <legend>{mt('Steps')}</legend>
          {stepsOf(platform).map(step => (
            <label key={step} className="sh-check">
              <input
                type="checkbox"
                checked={form.doneSteps.includes(step)}
                onChange={e =>
                  set({
                    doneSteps: keysOf(STEP_LABEL).filter(s =>
                      s === step ? e.target.checked : form.doneSteps.includes(s),
                    ),
                  })
                }
              />
              {mt(STEP_LABEL[step])}
            </label>
          ))}
        </fieldset>
        <label>
          {mt('Seller id')}
          <input
            className="input"
            maxLength={80}
            value={form.sellerId ?? ''}
            onChange={e => set({ sellerId: e.target.value || null })}
          />
        </label>
        <div>
          <label>
            {mt('Contact')}
            <input
              className="input"
              maxLength={200}
              aria-describedby={`${formId}-contact`}
              value={form.contact ?? ''}
              onChange={e => set({ contact: e.target.value || null })}
            />
          </label>
          <p id={`${formId}-contact`} className="sh-muted">
            {mt('Name, email or phone of your account manager at the marketplace.')}
          </p>
        </div>
        <div>
          <label>
            {mt('Your own seller panel')}
            <input
              type="url"
              className="input"
              placeholder="https://"
              pattern="https://.+"
              title={mt('A link that starts with https://')}
              maxLength={500}
              aria-describedby={`${formId}-panel`}
              value={form.panelUrl ?? ''}
              onChange={e => set({ panelUrl: e.target.value || null })}
            />
          </label>
          <p id={`${formId}-panel`} className="sh-muted">
            {mt('Where you log in at {{name}}, when it is not the usual address.', { name: platform.name })}
          </p>
        </div>
        <label>
          {mt('Notes')}
          <textarea
            className="input"
            rows={4}
            maxLength={2000}
            value={form.notes ?? ''}
            onChange={e => set({ notes: e.target.value || null })}
          />
        </label>
      </form>
      <Papers
        requirements={readiness?.items ?? platform.requirements}
        onOpenTab={onOpenTab} // asks by itself when something is not saved
      />
      <OutLinks
        links={[
          [mt('Sign up'), platform.signupUrl],
          [mt('Seller panel'), channel?.panelUrl ?? platform.panelUrl],
        ]}
      />
    </Modal>
  );
}
