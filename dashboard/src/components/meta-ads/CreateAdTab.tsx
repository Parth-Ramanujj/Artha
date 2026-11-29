import { useState } from 'react';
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
  const [f, setF] = useState<AdForm>(EMPTY_AD_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<AdForm>) => setF(prev => ({ ...prev, ...patch }));

  const submit = async () => {
    const r = toCreateInput(f);
    if ('error' in r) return setError(r.error);
    setBusy(true);
    setError(null);
    try {
      await metaAdsApi.create(r.input);
      setF(EMPTY_AD_FORM);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the ad');
    } finally {
      setBusy(false);
    }
  };

  if (!hasPage) return <p className="sa-banner">First choose the Facebook Page your ads run as, in the Setup tab.</p>;
  return (
    <section className="sa-panel sa-form" aria-label="Create an ad">
      <fieldset>
        <legend>1. Goal</legend>
        <label>
          Campaign name (only you see it)
          <input
            className="input"
            maxLength={200}
            value={f.name}
            onChange={e => set({ name: e.target.value })}
            placeholder="Diwali offer – Ahmedabad"
          />
        </label>
        <label className="sa-check">
          <input type="radio" name="goal" checked={f.goal === 'whatsapp'} onChange={() => set({ goal: 'whatsapp' })} />
          Get WhatsApp chats (people tap the ad and a WhatsApp chat with you opens)
        </label>
        <label className="sa-check">
          <input type="radio" name="goal" checked={f.goal === 'website'} onChange={() => set({ goal: 'website' })} />
          Send people to my website
        </label>
        {f.goal === 'website' && (
          <label>
            Website link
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
        <legend>2. Who sees it</legend>
        <CityPicker value={f.cities} onChange={cities => set({ cities })} />
        {f.cities.length > 0 && (
          <label>
            Also reach people within
            <select className="input" value={f.radiusKm} onChange={e => set({ radiusKm: Number(e.target.value) })}>
              {[17, 25, 40, 60, 80].map(km => (
                <option key={km} value={km}>
                  {km} km of each city
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Is this ad about insurance, loans, jobs or housing?
          <select
            className="input"
            value={f.specialAdCategory}
            onChange={e => set({ specialAdCategory: e.target.value as AdForm['specialAdCategory'] })}
          >
            <option value="NONE">No</option>
            <option value="FINANCIAL_PRODUCTS_SERVICES">Yes – insurance / investments / financial services</option>
            <option value="CREDIT">Yes – loans or credit cards</option>
            <option value="EMPLOYMENT">Yes – jobs</option>
            <option value="HOUSING">Yes – housing / property</option>
          </select>
        </label>
        {f.specialAdCategory === 'NONE' ? (
          <div className="sa-grid">
            <label>
              Age from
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
              Age to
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
              Gender
              <select
                className="input"
                value={f.gender}
                onChange={e => set({ gender: e.target.value as AdForm['gender'] })}
              >
                <option value="all">Everyone</option>
                <option value="male">Men</option>
                <option value="female">Women</option>
              </select>
            </label>
          </div>
        ) : (
          <p className="sa-help">
            Meta does not allow choosing age or gender for these ads, so everyone 18+ in the area can see them.
          </p>
        )}
        <label>
          Where to show
          <select
            className="input"
            value={f.placements}
            onChange={e => set({ placements: e.target.value as AdForm['placements'] })}
          >
            <option value="automatic">Automatic – Facebook, Instagram, Messenger, WhatsApp Status (recommended)</option>
            <option value="facebook_instagram">Facebook and Instagram</option>
            <option value="facebook">Facebook only</option>
            <option value="instagram">Instagram only</option>
          </select>
        </label>
      </fieldset>

      <fieldset>
        <legend>3. Budget and dates</legend>
        <div className="sa-grid">
          <label>
            Daily budget ({currency})
            <input
              className="input"
              inputMode="decimal"
              value={f.dailyBudget}
              onChange={e => set({ dailyBudget: e.target.value })}
            />
          </label>
          <label>
            Start date (optional)
            <input
              className="input"
              type="date"
              value={f.startDate}
              onChange={e => set({ startDate: e.target.value })}
            />
          </label>
          <label>
            End date (optional)
            <input className="input" type="date" value={f.endDate} onChange={e => set({ endDate: e.target.value })} />
          </label>
        </div>
        <p className="sa-help">
          Meta spends about this much per day while the ad runs. With no end date it runs until you pause it.
        </p>
      </fieldset>

      <AdContentFields form={f} set={set} />

      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
        {busy ? 'Creating on Meta…' : 'Create ad (paused)'}
      </button>
      <p className="sa-help">
        Nothing is spent yet. Press Start on the Campaigns tab when you are ready. Meta reviews every ad before it
        shows.
      </p>
    </section>
  );
}
