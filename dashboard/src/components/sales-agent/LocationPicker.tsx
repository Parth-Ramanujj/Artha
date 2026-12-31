import { useEffect, useState } from 'react';
import { salesAgentApi } from '../../services/api';
import type { Region } from '../../types/salesAgent';

// ISO 3166-1 alpha-2 codes; names come from the browser (Intl.DisplayNames).
const CODES =
  'AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FR GA GB GD GE GH GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KM KN KR KW KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MK ML MM MN MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NZ OM PA PE PG PH PK PL PS PT PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS SV SY SZ TD TG TH TJ TL TM TN TO TR TT TW TZ UA UG US UY UZ VC VE VN VU WS YE ZA ZM ZW'.split(
    ' ',
  );
const names = new Intl.DisplayNames(['en'], { type: 'region' });
const COUNTRIES = CODES.map(code => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
  a.name.localeCompare(b.name),
);

export interface PickedLocation {
  country: string;
  /** Deepest area picked; null = the whole country. */
  region: Region | null;
  /** The areas one level below it (what "search each" sweeps). */
  children: Region[];
}

interface Level {
  options: Region[];
  selected: Region | null;
}

const levelName = (r: Region | undefined) =>
  !r
    ? 'Area'
    : r.level === 99
      ? 'City / town / village'
      : r.level <= 4
        ? 'State'
        : r.level === 5
          ? 'District'
          : 'Sub-area';

/** Country → state → district → taluka/county → city/town/village, each list loaded from OpenStreetMap. */
export function LocationPicker({ value, onChange }: { value: PickedLocation; onChange: (v: PickedLocation) => void }) {
  const [levels, setLevels] = useState<Level[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (parent: Region | null, keep: Level[]) => {
    const show = (options: Region[]) => {
      setLevels(options.length ? [...keep, { options, selected: null }] : keep);
      onChange({ country: value.country, region: parent, children: options });
    };
    // Area lists hardly ever change: a list seen before opens instantly from this browser.
    const cacheKey = `sa-regions:${value.country}:${parent?.id ?? ''}`;
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      try {
        show(JSON.parse(cached) as Region[]);
        return;
      } catch {
        localStorage.removeItem(cacheKey);
      }
    }
    setLoading(true);
    setError(null);
    salesAgentApi
      .regions(value.country, parent?.id)
      .then(options => {
        try {
          localStorage.setItem(cacheKey, JSON.stringify(options));
        } catch {
          // Storage full: it just loads from the server next time.
        }
        show(options);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  };

  // A new country starts the tree again from its states.
  useEffect(() => {
    setLevels([]);
    load(null, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the country changes
  }, [value.country]);

  const pick = (i: number, id: string) => {
    const options = levels[i].options;
    const region = options.find(r => r.id === id) ?? null;
    const keep = [...levels.slice(0, i), { options, selected: region }];
    if (!region) {
      // "Whole …": back to the parent, which sweeps this list.
      setLevels(keep);
      onChange({ country: value.country, region: levels[i - 1]?.selected ?? null, children: options });
    } else if (region.level === 99) {
      setLevels(keep);
      onChange({ country: value.country, region, children: [] });
    } else {
      setLevels(keep);
      load(region, keep);
    }
  };

  return (
    <div className="sa-form sa-inline">
      <label>
        Country
        <select
          className="input"
          value={value.country}
          disabled={loading}
          onChange={e => onChange({ country: e.target.value, region: null, children: [] })}
        >
          {COUNTRIES.map(c => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {levels.map((l, i) => (
        <label key={i}>
          {levelName(l.options[0])}
          <select
            className="input"
            value={l.selected?.id ?? ''}
            disabled={loading}
            onChange={e => pick(i, e.target.value)}
          >
            <option value="">— whole {i ? levels[i - 1].selected?.name : names.of(value.country)} —</option>
            {l.options.map(r => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      ))}
      {loading && <span className="sa-muted">Loading areas… (first time can take a minute)</span>}
      {error && (
        <span className="sa-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
