import { useTranslation } from 'react-i18next';
import type { UserRole } from '../types/role';
import { canOpenPage, PAGE_IDS } from '../utils/features';
import { allNavItems, navSections } from './navItems';

interface PagePickerProps {
  /** A viewer cannot be given the pages the API refuses to viewers. */
  role: UserRole;
  value: string[];
  onChange: (pages: string[]) => void;
}

/** The menu as a list of ticks: a whole section, or single pages inside it. */
export function PagePicker({ role, value, onChange }: PagePickerProps) {
  const { t } = useTranslation();
  const sections = navSections
    .map(s => ({ ...s, paths: s.paths.filter(p => PAGE_IDS.includes(p) && canOpenPage(p, role, null)) }))
    .filter(s => s.paths.length > 0);

  const tick = (paths: string[], label: string) => {
    const count = paths.filter(p => value.includes(p)).length;
    return (
      <label className="feature-option">
        <input
          type="checkbox"
          checked={count === paths.length}
          ref={el => {
            if (el) el.indeterminate = count > 0 && count < paths.length;
          }}
          onChange={() =>
            onChange([...value.filter(p => !paths.includes(p)), ...(count === paths.length ? [] : paths)])
          }
        />
        {label}
      </label>
    );
  };

  return (
    <fieldset className="page-picker">
      <legend>{t('apiKeys.access.pages')}</legend>
      <p className="feature-hint">{t('apiKeys.access.pagesHint', { sessions: t('nav.sessions') })}</p>
      {tick(
        sections.flatMap(s => s.paths),
        t('apiKeys.access.allFeatures'),
      )}
      <div className="page-picker-sections">
        {sections.map(s => (
          <div key={s.id} role="group" aria-label={t(`nav.sections.${s.id}`)}>
            <strong>{tick(s.paths, t(`nav.sections.${s.id}`))}</strong>
            {s.paths.map(p => (
              <div key={p} className="page-picker-page">
                {tick([p], t(`nav.${allNavItems.find(i => i.to === p)?.key}`))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}
