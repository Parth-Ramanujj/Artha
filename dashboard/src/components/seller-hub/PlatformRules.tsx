import { useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import {
  DEFAULT_IMAGE_RULES,
  DEFAULT_LISTING_RULES,
  type Aspect,
  type FeeKind,
  type FeeRule,
  type ImageRules,
  type ListingRules,
  type SavePlatform,
  type Zone,
} from '../../types/sellerHub';
import { isPercentFee } from './fees';
import { FEE_LABEL, ZONE_LABEL, keysOf } from './labels';
import { RupeeInput } from './kit';

const MAX_FEES = 200;
const ASPECTS: Aspect[] = ['1:1', '3:4', '4:5', '2:3', '4:3'];
const whole = (text: string) => (text === '' ? null : Number(text));

interface Props {
  form: SavePlatform;
  set: (patch: Partial<SavePlatform>) => void;
}

/** What a marketplace charges and accepts. Prices, listings and photos are checked against these. */
export function PlatformRules({ form, set }: Props) {
  const mt = useMt();
  const addFee = useRef<HTMLButtonElement>(null);
  const setFee = (n: number, patch: Partial<FeeRule>) =>
    set({ feeRules: form.feeRules.map((r, i) => (i === n ? { ...r, ...patch } : r)) });
  const listing = { ...DEFAULT_LISTING_RULES, ...form.listingRules };
  const image = { ...DEFAULT_IMAGE_RULES, ...form.imageRules };
  const setListing = (patch: Partial<ListingRules>) => set({ listingRules: { ...form.listingRules, ...patch } });
  const setImage = (patch: Partial<ImageRules>) => set({ imageRules: { ...form.imageRules, ...patch } });

  const limit = (label: string, value: number, min: number, max: number, save: (value: number) => void) => (
    <label>
      {label}
      <input
        type="number"
        className="input"
        required
        min={min}
        max={max}
        value={Number.isNaN(value) ? '' : value}
        onChange={e => save(e.target.valueAsNumber)}
      />
    </label>
  );
  const tick = (label: string, checked: boolean, save: (checked: boolean) => void) => (
    <label className="sh-check">
      <input type="checkbox" checked={checked} onChange={e => save(e.target.checked)} />
      {label}
    </label>
  );

  return (
    <>
      <fieldset>
        <legend>{mt('Fees for the calculation')}</legend>
        <p className="sh-muted">
          {mt('The payout of every price comes from these lines. When two fit, the one with a category counts.')}
        </p>
        {form.feeRules.map((r, n) => {
          const nth = { n: n + 1 };
          return (
            <div className="sh-fee" key={n} role="group" aria-label={mt('Fee {{n}}', nth)}>
              <label>
                {mt('Kind')}
                <select
                  value={r.kind}
                  onChange={e => {
                    const kind = e.target.value as FeeKind;
                    // 10 percent must not turn into 10 paise.
                    setFee(n, isPercentFee(kind) === isPercentFee(r.kind) ? { kind } : { kind, value: 0 });
                  }}
                >
                  {keysOf(FEE_LABEL).map(k => (
                    <option key={k} value={k}>
                      {mt(FEE_LABEL[k])}
                    </option>
                  ))}
                </select>
              </label>
              {isPercentFee(r.kind) ? (
                <label>
                  {mt('Percent')}
                  <input
                    type="number"
                    className="input"
                    required
                    min={0}
                    max={100}
                    step={0.01}
                    value={Number.isNaN(r.value) ? '' : r.value}
                    onChange={e => setFee(n, { value: e.target.valueAsNumber })}
                  />
                </label>
              ) : (
                <label>
                  {mt('Rupees')}
                  <RupeeInput required value={r.value} onChange={value => setFee(n, { value: value ?? NaN })} />
                </label>
              )}
              <label>
                {mt('Price from (₹)')}
                <RupeeInput value={r.minPaise ?? null} onChange={minPaise => setFee(n, { minPaise })} />
              </label>
              <label>
                {mt('Price below (₹)')}
                <RupeeInput value={r.maxPaise ?? null} onChange={maxPaise => setFee(n, { maxPaise })} />
              </label>
              <label>
                {mt('Weight from (g)')}
                <input
                  type="number"
                  className="input"
                  min={0}
                  value={r.minGrams ?? ''}
                  onChange={e => setFee(n, { minGrams: whole(e.target.value) })}
                />
              </label>
              <label>
                {mt('Weight below (g)')}
                <input
                  type="number"
                  className="input"
                  min={1}
                  value={r.maxGrams ?? ''}
                  onChange={e => setFee(n, { maxGrams: whole(e.target.value) })}
                />
              </label>
              <label>
                {mt('Category')}
                <input
                  className="input"
                  maxLength={80}
                  value={r.category ?? ''}
                  onChange={e => setFee(n, { category: e.target.value || null })}
                />
              </label>
              <label>
                {mt('Distance')}
                <select
                  value={r.zone ?? ''}
                  onChange={e => setFee(n, { zone: (e.target.value || null) as Zone | null })}
                >
                  <option value="">{mt('Any')}</option>
                  {keysOf(ZONE_LABEL).map(z => (
                    <option key={z} value={z}>
                      {mt(ZONE_LABEL[z])}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {mt('Note')}
                <input
                  className="input"
                  maxLength={200}
                  value={r.note ?? ''}
                  onChange={e => setFee(n, { note: e.target.value || null })}
                />
              </label>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-label={mt('Remove fee {{n}}', nth)}
                onClick={() => {
                  set({ feeRules: form.feeRules.filter((_, i) => i !== n) });
                  addFee.current?.focus(); // this button is about to go, and the focus with it
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          ref={addFee}
          className="btn btn-secondary sh-small"
          disabled={form.feeRules.length >= MAX_FEES}
          onClick={() => set({ feeRules: [...form.feeRules, { kind: 'referral', value: 0 }] })}
        >
          <Plus size={14} aria-hidden="true" /> {mt('Add fee')}
        </button>
        <div className="sh-fields">
          <label>
            {mt('GST on its fees (%)')}
            <input
              type="number"
              className="input"
              required
              min={0}
              max={100}
              step={0.01}
              value={Number.isNaN(form.gstOnFeesPct) ? '' : form.gstOnFeesPct}
              onChange={e => set({ gstOnFeesPct: e.target.valueAsNumber })}
            />
          </label>
          {limit(mt('Hours from the order to the courier'), form.dispatchSlaHours, 1, 720, dispatchSlaHours =>
            set({ dispatchSlaHours }),
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>{mt('Limits of a listing')}</legend>
        <div className="sh-fields">
          {limit(mt('Longest title (characters)'), listing.titleMax, 10, 250, titleMax => setListing({ titleMax }))}
          {limit(mt('Longest description (characters)'), listing.descriptionMax, 0, 10_000, descriptionMax =>
            setListing({ descriptionMax }),
          )}
          {limit(mt('Most bullet points'), listing.bulletsMax, 0, 20, bulletsMax => setListing({ bulletsMax }))}
        </div>
        {tick(mt('HSN code is needed'), listing.hsnRequired, hsnRequired => setListing({ hsnRequired }))}
        {tick(mt('GST % is needed'), listing.gstRequired, gstRequired => setListing({ gstRequired }))}
        {tick(mt('Weight is needed'), listing.weightRequired, weightRequired => setListing({ weightRequired }))}
        {tick(mt('Barcode (EAN) is needed'), listing.eanRequired, eanRequired => setListing({ eanRequired }))}
        <label>
          {mt('Words that are not allowed, one on each line')}
          <textarea
            className="input"
            rows={4}
            value={listing.bannedWords.join('\n')}
            onChange={e => setListing({ bannedWords: e.target.value.split('\n').slice(0, 100) })}
          />
        </label>
      </fieldset>

      <fieldset>
        <legend>{mt('Limits of the photos')}</legend>
        <div className="sh-fields">
          {limit(mt('Fewest photos'), image.minPhotos, 0, 30, minPhotos => setImage({ minPhotos }))}
          {limit(mt('Most photos'), image.maxPhotos, 1, 30, maxPhotos => setImage({ maxPhotos }))}
          {limit(mt('Shorter side at least (px)'), image.minPx, 1, 5000, minPx => setImage({ minPx }))}
          {limit(mt('Largest file (KB)'), image.maxKb, 10, 51_200, maxKb => setImage({ maxKb }))}
          <label>
            {mt('Shape (width to height)')}
            <select
              value={image.aspect ?? ''}
              onChange={e => setImage({ aspect: (e.target.value || null) as Aspect | null })}
            >
              <option value="">{mt('Any')}</option>
              {ASPECTS.map(a => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
        </div>
        {tick(mt('The first photo needs a white background'), image.whiteMain, whiteMain => setImage({ whiteMain }))}
      </fieldset>
    </>
  );
}
