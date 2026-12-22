import type { AiEffectiveEngines, AiEngineRow, AiSecretName } from '../../services/api';
import { Pill } from './shared';

const ROWS: [keyof Omit<AiEffectiveEngines, 'overrideOn'>, string][] = [
  ['telephony', 'Phone company'],
  ['stt', 'Speech-to-text'],
  ['ttsGujarati', 'Gujarati voice'],
  ['ttsHindi', 'Hindi voice'],
  ['ttsEnglish', 'English voice'],
  ['llm', 'AI model'],
];
const SOURCE: Record<AiEngineRow['source'], string> = { global: 'Global', agent: 'Agent tab', line: 'Phone line' };
const STATUS_COLOR: Record<AiEngineRow['status'], string> = {
  ready: '#22c55e',
  fallback: '#f59e0b',
  missing: '#ef4444',
};
const STATUS_WORD: Record<AiEngineRow['status'], string> = {
  ready: 'Ready',
  fallback: 'Falls back',
  missing: 'Missing',
};

/** What the next call really uses, row by row, from the saved settings. */
export function NextCallCard({
  effective,
  onFix,
}: {
  effective: AiEffectiveEngines;
  onFix: (key: AiSecretName) => void;
}) {
  return (
    <div
      style={{
        padding: '12px 16px',
        borderRadius: 12,
        background: 'var(--bg-primary)',
        border: '1px solid var(--border)',
      }}
    >
      <div style={{ fontWeight: 700, fontSize: 13.5 }}>Next call will use</div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>Based on saved settings.</div>
      <div style={{ display: 'grid', gap: 8 }}>
        {ROWS.map(([key, label]) => {
          const row = effective[key];
          const color = STATUS_COLOR[row.status];
          return (
            <div key={key}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
                <span
                  role="img"
                  aria-label={STATUS_WORD[row.status]}
                  title={STATUS_WORD[row.status]}
                  style={{ width: 9, height: 9, borderRadius: '50%', background: color, flexShrink: 0 }}
                />
                <span style={{ minWidth: 110, color: 'var(--text-secondary)' }}>{label}</span>
                <strong>{row.engine}</strong>
                {row.detail && <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{row.detail}</span>}
                <Pill color="#6b7280">{SOURCE[row.source]}</Pill>
                {row.fixKey && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => onFix(row.fixKey as AiSecretName)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      color: 'var(--primary)',
                      fontWeight: 600,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    Add key
                  </button>
                )}
              </div>
              {row.note && (
                <div
                  style={{
                    fontSize: 12,
                    marginLeft: 17,
                    color: row.status === 'ready' ? 'var(--text-secondary)' : color,
                  }}
                >
                  {row.note}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
