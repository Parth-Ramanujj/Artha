import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { metaAdsApi } from '../../services/api';
import { CityPicker } from './CityPicker';
import { AdContentFields } from './AdContentFields';
import { EMPTY_AD_FORM, toCreateInput, type AdForm } from './createAdForm';

/** Simple ad builder. The campaign is created paused; the user starts it from the Campaigns tab. */
export function CreateAdTab({
  currency,
  hasPage,
  onCreated,
}: {
  currency: string;
  hasPage: boolean;
  onCreated: () => void;
}) {
  const mt = useMt();
  const [f, setF] = useState<AdForm>(EMPTY_AD_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<AdForm>) => setF(prev => ({ ...prev, ...patch }));

  const submit = async () => {
    const r = toCreateInput(f, mt);
    if ('error' in r) return setError(r.error);
    setBusy(true);
    setError(null);
    try {
      await metaAdsApi.create(r.input);
      setF(EMPTY_AD_FORM);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Could not create the ad'));
    } finally {
      setBusy(false);
    }
  };

  if (!hasPage)
    return <p className="sa-banner">{mt('First choose the Facebook Page your ads run as, in the Setup tab.')}</p>;
  return (
    <section className="sa-panel sa-form" aria-label={mt('Create an ad')}>
      <fieldset>
        <legend>{mt('1. Goal')}</legend>
        <label>
          {mt('Campaign name (only you see it)')}
          <input
            className="input"
            maxLength={200}
            value={f.name}
            onChange={e => set({ name: e.target.value })}
            placeholder={mt('Diwali offer – Ahmedabad')}
          />
        </label>
        <label className="sa-check">
          <input type="radio" name="goal" checked={f.goal === 'whatsapp'} onChange={() => set({ goal: 'whatsapp' })} />
          {mt('Get WhatsApp chats (people tap the ad and a WhatsApp chat with you opens)')}
        </label>
        <label className="sa-check">
          <input type="radio" name="goal" checked={f.goal === 'website'} onChange={() => set({ goal: 'website' })} />
          {mt('Send people to my website')}
        </label>
        {f.goal === 'website' && (
          <label>
            {mt('Website link')}
            <input
              className="input"
              type="url"
              placeholder="https://padosiagent.com/agent-registration/"
              value={f.websiteUrl}
              onChange={e => set({ websiteUrl: e.target.value })}
            />
          </label>
        )}
      </fieldset>

      <fieldset>
        <legend>{mt('2. Who sees it')}</legend>
        <CityPicker value={f.cities} onChange={cities => set({ cities })} />
        {f.cities.length > 0 && (
          <label>
            {mt('Also reach people within')}
            <select className="input" value={f.radiusKm} onChange={e => set({ radiusKm: Number(e.target.value) })}>
              {[17, 25, 40, 60, 80].map(km => (
                <option key={km} value={km}>
                  {mt('{{km}} km of each city', { km })}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {mt('Is this ad about insurance, loans, jobs or housing?')}
          <select
            className="input"
            value={f.specialAdCategory}
            onChange={e => set({ specialAdCategory: e.target.value as AdForm['specialAdCategory'] })}
          >
            <option value="NONE">{mt('No')}</option>
            <option value="FINANCIAL_PRODUCTS_SERVICES">
              {mt('Yes – insurance / investments / financial services')}
            </option>
            <option value="CREDIT">{mt('Yes – loans or credit cards')}</option>
            <option value="EMPLOYMENT">{mt('Yes – jobs')}</option>
            <option value="HOUSING">{mt('Yes – housing / property')}</option>
          </select>
        </label>
        {f.specialAdCategory === 'NONE' ? (
          <div className="sa-grid">
            <label>
              {mt('Age from')}
              <input
                className="input"
                type="number"
                min={18}
                max={65}
                value={f.ageMin}
                onChange={e => set({ ageMin: Number(e.target.value) })}
              />
            </label>
            <label>
              {mt('Age to')}
              <input
                className="input"
                type="number"
                min={18}
                max={65}
                value={f.ageMax}
                onChange={e => set({ ageMax: Number(e.target.value) })}
              />
            </label>
            <label>
              {mt('Gender')}
              <select
                className="input"
                value={f.gender}
                onChange={e => set({ gender: e.target.value as AdForm['gender'] })}
              >
                <option value="all">{mt('Everyone')}</option>
                <option value="male">{mt('Men')}</option>
                <option value="female">{mt('Women')}</option>
              </select>
            </label>
          </div>
        ) : (
          <p className="sa-help">
            {mt('Meta does not allow choosing age or gender for these ads, so everyone 18+ in the area can see them.')}
          </p>
        )}
        <label>
          {mt('Where to show')}
          <select
            className="input"
            value={f.placements}
            onChange={e => set({ placements: e.target.value as AdForm['placements'] })}
          >
            <option value="automatic">
              {mt('Automatic – Facebook, Instagram, Messenger, WhatsApp Status (recommended)')}
            </option>
            <option value="facebook_instagram">{mt('Facebook and Instagram')}</option>
            <option value="facebook">{mt('Facebook only')}</option>
            <option value="instagram">{mt('Instagram only')}</option>
          </select>
        </label>
      </fieldset>

      <fieldset>
        <legend>{mt('3. Budget and dates')}</legend>
        <div className="sa-grid">
          <label>
            {mt('Daily budget ({{currency}})', { currency })}
            <input
              className="input"
              inputMode="decimal"
              value={f.dailyBudget}
              onChange={e => set({ dailyBudget: e.target.value })}
            />
          </label>
          <label>
            {mt('Start date (optional)')}
            <input
              className="input"
              type="date"
              value={f.startDate}
              onChange={e => set({ startDate: e.target.value })}
            />
          </label>
          <label>
            {mt('End date (optional)')}
            <input className="input" type="date" value={f.endDate} onChange={e => set({ endDate: e.target.value })} />
          </label>
        </div>
        <p className="sa-help">
          {mt('Meta spends about this much per day while the ad runs. With no end date it runs until you pause it.')}
        </p>
      </fieldset>

      <AdContentFields form={f} set={set} />

      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
        {busy ? mt('Creating on Meta…') : mt('Create ad (paused)')}
      </button>
      <p className="sa-help">
        {mt(
          'Nothing is spent yet. Press Start on the Campaigns tab when you are ready. Meta reviews every ad before it shows.',
        )}
      </p>
    </section>
  );
}
