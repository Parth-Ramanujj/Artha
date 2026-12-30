import { useId, useRef, useState, type ComponentProps } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useToast } from './texts/useToast';
import { useUnsavedWarning } from '../../hooks/useUnsavedWarning';
import { useMt } from '../../i18n/marketing';
import { sellerHubApi } from '../../services/api';
import { changedFields } from '../../utils/changedFields';
import type { AddressKind, BusinessType, SaveSellerProfile, SellerAddress, SellerProfile } from '../../types/sellerHub';
import { ADDRESS_LABEL, BUSINESS_TYPE_LABEL, keysOf } from './labels';

const MAX_ADDRESSES = 20;
const NEW_ADDRESS: SellerAddress = { kind: 'registered', line1: '', line2: null, city: '', state: '', pincode: '' };
/** More than spaces: the API trims a text and then refuses an empty one. */
const NOT_BLANK = '.*\\S.*';

/** The details every marketplace asks for again: business, tax, bank and addresses. */
export function ProfileTab({ profile }: { profile: SellerProfile }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const bankHint = useId();
  const addAddress = useRef<HTMLButtonElement>(null);
  // Only what was typed, laid over the saved row, so a reload in the background never overwrites it.
  const [edits, setEdits] = useState<SaveSellerProfile>({});
  const form = { ...profile, ...edits };
  const set = (patch: SaveSellerProfile) => setEdits(e => ({ ...e, ...patch }));
  const setAddress = (n: number, patch: Partial<SellerAddress>) =>
    set({ addresses: form.addresses.map((a, i) => (i === n ? { ...a, ...patch } : a)) });

  const changes: SaveSellerProfile = changedFields(profile, form);
  if (JSON.stringify(form.addresses) === JSON.stringify(profile.addresses)) delete changes.addresses;
  const dirty = Object.keys(changes).length > 0;
  useUnsavedWarning(dirty);

  const save = useMutation({
    mutationFn: sellerHubApi.saveProfile,
    onSuccess: (saved, sent) => {
      toast.success(mt('Saved'));
      qc.setQueryData(['seller-hub', 'profile'], saved);
      setEdits(now => changedFields(sent, now)); // what was typed while it was saving stays
      void qc.invalidateQueries({ queryKey: ['seller-hub'] });
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  const text = (
    label: string,
    field: Exclude<keyof SaveSellerProfile, 'businessType' | 'addresses'>,
    rules: ComponentProps<'input'>,
  ) => (
    <label>
      {label}
      <input
        className="input"
        value={form[field] ?? ''}
        onChange={e => set({ [field]: e.target.value || null })}
        {...rules}
      />
    </label>
  );
  const addressText = (
    n: number,
    label: string,
    field: Exclude<keyof SellerAddress, 'kind'>,
    rules: ComponentProps<'input'>,
  ) => (
    <label>
      {label}
      <input
        className="input"
        value={form.addresses[n][field] ?? ''}
        onChange={e => setAddress(n, { [field]: e.target.value || (field === 'line2' ? null : '') })}
        {...rules}
      />
    </label>
  );

  return (
    <form
      className="sh-form"
      onSubmit={e => {
        e.preventDefault();
        save.mutate(changes);
      }}
    >
      <fieldset>
        <legend>{mt('Business')}</legend>
        <div className="sh-fields">
          {text(mt('Legal name'), 'legalName', { maxLength: 150 })}
          {text(mt('Brand name'), 'brandName', { maxLength: 100 })}
          <label>
            {mt('Type of business')}
            <select
              value={form.businessType ?? ''}
              onChange={e => set({ businessType: (e.target.value || null) as BusinessType | null })}
            >
              <option value="">{mt('Choose…')}</option>
              {keysOf(BUSINESS_TYPE_LABEL).map(t => (
                <option key={t} value={t}>
                  {mt(BUSINESS_TYPE_LABEL[t])}
                </option>
              ))}
            </select>
          </label>
          {text(mt('Trademark number'), 'trademarkNo', { maxLength: 40 })}
          {text(mt('Email'), 'email', {
            type: 'email',
            pattern: '[^@\\s]+@[^@\\s]+\\.[^@\\s.\\d][^@\\s.]+',
            title: 'name@company.com',
            maxLength: 200,
          })}
          {text(mt('Phone'), 'phone', {
            type: 'tel',
            pattern: '\\+?( *[0-9]){10,15} *',
            title: mt('10 to 15 digits'),
          })}
        </div>
      </fieldset>

      <fieldset>
        <legend>{mt('Tax')}</legend>
        <div className="sh-fields">
          {text(mt('GSTIN'), 'gstin', {
            pattern: '( *[0-9A-Za-z]){15} *',
            title: mt('{{n}} letters and digits', { n: 15 }),
          })}
          {text(mt('Enrolment ID/UIN'), 'enrolmentId', { maxLength: 30 })}
          {text(mt('PAN'), 'pan', {
            pattern: '( *[0-9A-Za-z]){10} *',
            title: mt('{{n}} letters and digits', { n: 10 }),
          })}
        </div>
      </fieldset>

      <fieldset>
        <legend>{mt('Bank')}</legend>
        <div className="sh-fields">
          {text(mt('Account holder'), 'bankHolder', { maxLength: 150 })}
          {text(mt('Last 4 digits of the account'), 'bankLast4', {
            inputMode: 'numeric',
            pattern: '[0-9]{4}',
            title: mt('4 digits'),
            'aria-describedby': bankHint,
          })}
          {text(mt('IFSC'), 'bankIfsc', {
            pattern: '( *[0-9A-Za-z]){11} *',
            title: mt('{{n}} letters and digits', { n: 11 }),
          })}
        </div>
        <p id={bankHint} className="sh-muted">
          {mt('Only the last 4 digits. Artha does not need the full account number.')}
        </p>
      </fieldset>

      <fieldset>
        <legend>{mt('Addresses')}</legend>
        {form.addresses.map((address, n) => (
          <fieldset key={n} className="sh-address">
            <legend>{mt('Address {{n}}', { n: n + 1 })}</legend>
            <div className="sh-fields">
              <label>
                {mt('Type of address')}
                <select value={address.kind} onChange={e => setAddress(n, { kind: e.target.value as AddressKind })}>
                  {keysOf(ADDRESS_LABEL).map(k => (
                    <option key={k} value={k}>
                      {mt(ADDRESS_LABEL[k])}
                    </option>
                  ))}
                </select>
              </label>
              {addressText(n, mt('Address line 1'), 'line1', { required: true, pattern: NOT_BLANK, maxLength: 200 })}
              {addressText(n, mt('Address line 2'), 'line2', { maxLength: 200 })}
              {addressText(n, mt('City'), 'city', { required: true, pattern: NOT_BLANK, maxLength: 80 })}
              {addressText(n, mt('State'), 'state', { required: true, pattern: NOT_BLANK, maxLength: 60 })}
              {addressText(n, mt('Pincode'), 'pincode', {
                required: true,
                inputMode: 'numeric',
                pattern: '[1-9][0-9]{5}',
                title: mt('6 digits, and the first is not 0'),
                maxLength: 6,
              })}
            </div>
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-label={mt('Remove address {{n}}', { n: n + 1 })}
              onClick={() => {
                set({ addresses: form.addresses.filter((_, i) => i !== n) });
                addAddress.current?.focus(); // this button is about to go, and the focus with it
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          ref={addAddress}
          className="btn btn-secondary sh-small"
          disabled={form.addresses.length >= MAX_ADDRESSES}
          onClick={() => set({ addresses: [...form.addresses, NEW_ADDRESS] })}
        >
          <Plus size={14} aria-hidden="true" /> {mt('Add address')}
        </button>
      </fieldset>

      <div>
        <button type="submit" className="btn btn-primary" disabled={!dirty || save.isPending}>
          {save.isPending ? mt('Saving…') : mt('Save')}
        </button>
      </div>
    </form>
  );
}
