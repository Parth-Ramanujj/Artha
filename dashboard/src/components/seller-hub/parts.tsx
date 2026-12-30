import { ExternalLink } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { PlatformRequirement, ReadinessState } from '../../types/sellerHub';
import { DOCUMENT_LABEL, READINESS_LABEL, REQUIREMENT_LABEL } from './labels';

interface PapersProps {
  /** With a `state`, each paper also shows whether the business has it. */
  requirements: (PlatformRequirement & { state?: ReadinessState })[];
  /** Given, each paper links to the tab where it is added. */
  onOpenTab?: (tab: 'profile' | 'documents') => void;
}

/** The papers a marketplace asks for: always, and only in some cases. */
export function Papers({ requirements, onOpenTab }: PapersProps) {
  const mt = useMt();
  const list = (title: string, need: PlatformRequirement['need']) => {
    const rows = requirements.filter(r => r.need === need);
    return (
      rows.length > 0 && (
        <div>
          <p className="sh-sub">{title}</p>
          <ul aria-label={title}>
            {rows.map(r => {
              const name = r.key === 'other' ? r.note : mt(REQUIREMENT_LABEL[r.key]);
              const tab = r.key in DOCUMENT_LABEL ? 'documents' : 'profile';
              const tabName = tab === 'documents' ? mt('Documents') : mt('Business details');
              return (
                <li key={`${r.key} ${r.note}`}>
                  {name}
                  {r.key !== 'other' && r.note && <span className="sh-muted"> · {r.note}</span>}{' '}
                  {r.state && <span className={`sh-chip is-${r.state}`}>{mt(READINESS_LABEL[r.state])}</span>}{' '}
                  {onOpenTab && (
                    <button
                      type="button"
                      className="sh-link"
                      aria-label={`${tabName}: ${name}`}
                      onClick={() => onOpenTab(tab)}
                    >
                      {tabName}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )
    );
  };
  return (
    <>
      {list(mt('Always asked'), 'must')}
      {list(mt('Asked in some cases'), 'if')}
    </>
  );
}

/** Links to a marketplace's own pages; one that is not known is left out. */
export function OutLinks({ links }: { links: [label: string, url: string | null][] }) {
  const known = links.filter(([, url]) => url);
  return (
    known.length > 0 && (
      <p className="sh-links">
        {known.map(([label, url]) => (
          <a key={label} href={url!} target="_blank" rel="noreferrer">
            {label} <ExternalLink size={13} aria-hidden="true" />
          </a>
        ))}
      </p>
    )
  );
}
