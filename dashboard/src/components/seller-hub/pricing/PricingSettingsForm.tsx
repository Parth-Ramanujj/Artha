import { useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import type { Zone } from '../../../types/sellerHub';
import { changedFields } from '../../../utils/changedFields';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useHub } from '../hub';
import { ZONE_LABEL, keysOf } from '../labels';
import { PRICING, pricingApi } from './api';
import type { PricingSettings } from './types';

/** What the profit is calculated with, and which profit the seller wants. */
export function PricingSettingsForm({ settings, onClose }: { settings: PricingSettings; onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { platforms } = useHub();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [before] = useState(settings);
  const [flags, setFlags] = useState({
    roundTo9: before.roundTo9,
    claimFeeGst: before.claimFeeGst,
    zone: before.zone,
  });
  // What is typed, as text: "0." on the way to "0.5" must stay in the field.
  const [numbers, setNumbers] = useState({
    targetMarginPct: String(before.targetMarginPct),
    minMarginPct: String(before.minMarginPct),
    tcsPct: String(before.tcsPct),
    tdsPct: String(before.tdsPct),
    tolerance: String(before.tolerancePaise / 100),
  });
  const [times, setTimes] = useState<Record<string, string>>({});
  const changes: Partial<PricingSettings> = changedFields<Omit<PricingSettings, 'multipliers'>>(before, {
    ...flags,
    targetMarginPct: Number(numbers.targetMarginPct),
    minMarginPct: Number(numbers.minMarginPct),
    tcsPct: Number(numbers.tcsPct),
    tdsPct: Number(numbers.tdsPct),
    tolerancePaise: Math.round(Number(numbers.tolerance) * 100),
  });
  const otherTimes = Object.entries(times).filter(([id, n]) => Number(n) !== (before.multipliers[id] ?? 1));
  // The server replaces the whole list.
  if (otherTimes.length)
    changes.multipliers = {
      ...before.multipliers,
      ...Object.fromEntries(otherTimes.map(([id, n]) => [id, Number(n)])),
    };
  const dirty = Object.keys(changes).length > 0;
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const save = useMutation({
    mutationFn: () => pricingApi.saveSettings(changes),
    onSuccess: saved => {
      toast.success(mt('Saved'));
      qc.setQueryData([...PRICING, 'settings'], saved); // opened again at once, the form starts from these
      for (const queryKey of [PRICING, ['seller-hub', 'listings'], ['seller-hub', 'analytics']])
        void qc.invalidateQueries({ queryKey });
      if (formRef.current) onClose(); // without the form: closed meanwhile, another window can be open
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });
  const number = (key: keyof typeof numbers, max: number, step = 0.001) => ({
    value: numbers[key],
    max,
    step, // as many decimals as the server keeps
    onChange: (text: string) => setNumbers(n => ({ ...n, [key]: text })),
  });

  return (
    <Modal
      title={mt('Margin and tax settings')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          <button type="submit" form={formId} className="btn btn-primary" aria-disabled={!dirty || save.isPending}>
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
          if (dirty && !save.isPending) save.mutate();
        }}
      >
        <div className="sh-fields">
          <NumberField
            label={mt('Target margin (%)')}
            help={mt('The profit you want, as a part of the price without GST. Suggested prices reach it.')}
            {...number('targetMarginPct', 90)}
          />
          <NumberField
            label={mt('Minimum margin (%)')}
            help={mt('You get a warning when a suggested price stays under it.')}
            {...number('minMarginPct', 90)}
          />
        </div>
        <div>
          <label className="sh-check">
            <input
              type="checkbox"
              checked={flags.roundTo9}
              aria-describedby={`${formId}-nine`}
              onChange={e => setFlags(f => ({ ...f, roundTo9: e.target.checked }))}
            />
            {mt('Suggested prices end in 9')}
          </label>
          <p id={`${formId}-nine`} className="sh-muted">
            {mt('For example ₹399 instead of ₹392.')}
          </p>
        </div>
        <div>
          <label>
            {mt('Where most parcels go')}
            <select
              value={flags.zone}
              aria-describedby={`${formId}-zone`}
              onChange={e => setFlags(f => ({ ...f, zone: e.target.value as Zone }))}
            >
              {keysOf(ZONE_LABEL).map(zone => (
                <option key={zone} value={zone}>
                  {mt(ZONE_LABEL[zone])}
                </option>
              ))}
            </select>
          </label>
          <p id={`${formId}-zone`} className="sh-muted">
            {mt('Shipping costs more for places far away. The prices here count with this one.')}
          </p>
        </div>
        <div className="sh-fields">
          <NumberField
            label={mt('TCS (%)')}
            help={mt('The marketplace keeps it for GST. Usually 0.5.')}
            {...number('tcsPct', 10)}
          />
          <NumberField
            label={mt('TDS (%)')}
            help={mt('The marketplace keeps it for income tax. Usually 0.1.')}
            {...number('tdsPct', 10)}
          />
        </div>
        <div>
          <label className="sh-check">
            <input
              type="checkbox"
              checked={flags.claimFeeGst}
              aria-describedby={`${formId}-gst`}
              onChange={e => setFlags(f => ({ ...f, claimFeeGst: e.target.checked }))}
            />
            {mt('I get the GST on fees back')}
          </label>
          <p id={`${formId}-gst`} className="sh-muted">
            {mt('Tick it when you claim input tax credit in your GST return. Then this GST is not a cost.')}
          </p>
        </div>
        <NumberField
          label={mt('Allowed difference in payments (₹)')}
          help={mt(
            'A payment that is wrong by this much or less still counts as right. For files you import from now on.',
          )}
          {...number('tolerance', 10_000, 0.01)}
        />
        <fieldset>
          <legend>{mt('Price on each marketplace')}</legend>
          <p className="sh-muted">
            {mt('Compared with the catalog price: 1 is the same, 1.1 is 10% more, 0.9 is 10% less.')}
          </p>
          <div className="sh-fields">
            {platforms.map(p => (
              <NumberField
                key={p.id}
                label={p.name}
                min={0.1}
                max={10}
                value={times[p.id] ?? String(before.multipliers[p.id] ?? 1)}
                onChange={text => setTimes(t => ({ ...t, [p.id]: text }))}
              />
            ))}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

function NumberField({
  label,
  help,
  value,
  onChange,
  min = 0,
  max,
  step = 'any',
}: {
  label: string;
  help?: string;
  value: string;
  onChange: (text: string) => void;
  min?: number;
  max: number;
  step?: number | 'any';
}) {
  const id = useId();
  return (
    <div>
      <label>
        {label}
        <input
          type="number"
          className="input"
          required
          min={min}
          max={max}
          step={step}
          aria-describedby={help && id}
          value={value}
          onChange={e => onChange(e.target.value)}
        />
      </label>
      {help && (
        <p id={id} className="sh-muted">
          {help}
        </p>
      )}
    </div>
  );
}
