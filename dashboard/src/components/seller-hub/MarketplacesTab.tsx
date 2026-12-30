import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { useRole } from '../../hooks/useRole';
import { useMt } from '../../i18n/marketing';
import { DEFAULT_IMAGE_RULES, DEFAULT_LISTING_RULES, type SellerPlatform } from '../../types/sellerHub';
import { isOwnerKey } from '../../utils/features';
import { feeText } from './fees';
import { PlatformForm } from './PlatformForm';
import { CAPABILITY_LABEL, CATEGORY_LABEL, MODE_LABEL, dayText, isStale, keysOf } from './labels';
import { OutLinks, Papers } from './parts';

/** What each marketplace asks for and costs. The super admin keeps this list. */
export function MarketplacesTab({ platforms }: { platforms: SellerPlatform[] }) {
  const mt = useMt();
  const { role, allowedFeatures } = useRole();
  const canEdit = isOwnerKey(role, allowedFeatures);
  const [editing, setEditing] = useState<SellerPlatform | 'new' | null>(null);
  const today = new Date();
  const limitsText = (p: SellerPlatform) => {
    const image = { ...DEFAULT_IMAGE_RULES, ...p.imageRules };
    return [
      mt('Title up to {{n}} characters', { n: { ...DEFAULT_LISTING_RULES, ...p.listingRules }.titleMax }),
      mt('{{from}} to {{to}} photos', { from: image.minPhotos, to: image.maxPhotos }),
      mt('from {{n}} px', { n: image.minPx }),
      image.aspect && mt('shape {{shape}}', { shape: image.aspect }),
      image.whiteMain && mt('first photo on white'),
      mt('courier within {{n}} hours', { n: p.dispatchSlaHours }),
    ]
      .filter(Boolean)
      .join(' · ');
  };

  return (
    <>
      {canEdit && (
        <div className="sh-bar">
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            <Plus size={16} aria-hidden="true" /> {mt('Add marketplace')}
          </button>
        </div>
      )}
      {!platforms.length && <p className="sh-muted">{mt('No marketplaces yet.')}</p>}

      {keysOf(CATEGORY_LABEL).map(category => {
        const inGroup = platforms.filter(p => p.category === category);
        return (
          inGroup.length > 0 && (
            <section key={category} className="sh-group" aria-labelledby={`sh-group-${category}`}>
              <h2 id={`sh-group-${category}`}>{mt(CATEGORY_LABEL[category])}</h2>
              <div className="sh-grid">
                {inGroup.map(p => (
                  <article key={p.id} className={`sh-card${p.isActive ? '' : ' is-hidden'}`}>
                    <h3>{p.name}</h3>
                    <div className="sh-row">
                      {!p.isActive && <span className="sh-chip">{mt('Hidden')}</span>}
                      {p.needsApproval && <span className="sh-chip">{mt('Needs approval')}</span>}
                      <span className="sh-chip">{mt('Route: {{route}}', { route: mt(MODE_LABEL[p.modes[0]]) })}</span>
                      {isStale(p.lastVerifiedAt, today) && <span className="sh-chip is-warn">{mt('Check again')}</span>}
                    </div>
                    <Papers requirements={p.requirements} />
                    {(p.feeNotes || p.feeRules.length > 0) && (
                      <div>
                        <p className="sh-sub">{mt('Fees')}</p>
                        {p.feeRules.length > 0 && (
                          <ul>
                            {p.feeRules.map((r, n) => (
                              <li key={n}>{feeText(r, mt)}</li>
                            ))}
                          </ul>
                        )}
                        {p.feeNotes && <p className="sh-text">{p.feeNotes}</p>}
                        <p className="sh-muted">{mt('Indicative. Check in the seller panel.')}</p>
                      </div>
                    )}
                    <div>
                      <p className="sh-sub">{mt('What it accepts')}</p>
                      <p>{limitsText(p)}</p>
                    </div>
                    {p.apiNote && (
                      <div>
                        <p className="sh-sub">{mt('API')}</p>
                        <p className="sh-text">{p.apiNote}</p>
                      </div>
                    )}
                    {p.capabilities.length > 0 && (
                      <div>
                        <p className="sh-sub">{mt('Its API can')}</p>
                        <p>{p.capabilities.map(c => mt(CAPABILITY_LABEL[c])).join(', ')}</p>
                      </div>
                    )}
                    <OutLinks
                      links={[
                        [mt('Fees page'), p.feeSourceUrl],
                        [mt('Papers page'), p.docsSourceUrl],
                        [mt('Sign up'), p.signupUrl],
                      ]}
                    />
                    <p className="sh-muted">{mt('Checked on {{date}}', { date: dayText(p.lastVerifiedAt) })}</p>
                    {canEdit && (
                      <button
                        type="button"
                        className="btn btn-secondary sh-small"
                        aria-label={`${mt('Edit')}: ${p.name}`}
                        onClick={() => setEditing(p)}
                      >
                        <Pencil size={14} aria-hidden="true" /> {mt('Edit')}
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )
        );
      })}

      {editing && <PlatformForm platform={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
