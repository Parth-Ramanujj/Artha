import { LIMIT_METRICS, metricsOf, type Caps } from './agents';

interface CapInputsProps {
  agentId: string;
  agentName: string;
  value: Caps | undefined;
  onChange: (caps: Caps) => void;
  /** Shown in empty boxes: what applies when this level sets nothing. */
  fallback?: Caps;
}

/** One number box per usage cap of an agent; an empty box sets no cap at this level. */
export function CapInputs({ agentId, agentName, value, onChange, fallback }: CapInputsProps) {
  const metrics = metricsOf(agentId);
  if (!metrics.length) return <span className="aw-muted">—</span>;
  const set = (m: keyof Caps, raw: string) => {
    const next: Caps = { ...value };
    if (raw === '') delete next[m];
    else next[m] = Math.max(0, Math.round(Number(raw) || 0));
    onChange(next);
  };
  return (
    <span className="aw-caps">
      {metrics.map(m => (
        <label key={m} className="aw-cap">
          <span>{LIMIT_METRICS[m].label}</span>
          <input
            className="input input-sm"
            type="number"
            min={0}
            aria-label={`${agentName} ${LIMIT_METRICS[m].label}`}
            placeholder={fallback?.[m] !== undefined ? String(fallback[m]) : 'no cap'}
            value={value?.[m] ?? ''}
            onChange={e => set(m, e.target.value)}
          />
        </label>
      ))}
    </span>
  );
}
