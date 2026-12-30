import { useState, useEffect, useRef, type ReactNode } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  LogOut,
  Sun,
  Moon,
  Monitor,
  Menu,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Languages,
  Search,
} from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import { type UserRole } from '../hooks/useRole';
import { languageOptions, resolveSupportedLanguage, rtlLanguages, type SupportedLanguage } from '../i18n';
import { healthApi } from '../services/api';
import { TopConnectionBar } from './TopConnectionBar';
import { DbSwitchBanner } from './DbSwitchBanner';
import { ChangePassword } from './ChangePassword';
import { AlertBadge } from './seller-hub/overview/AlertBadge';
import { canOpenPage, isRouteAllowed } from '../utils/features';
import { allNavItems, NAV_HINTS, navSections, type NavItemDef } from './navItems';
import './Layout.css';

interface LayoutProps {
  /** Shown for a page this key may not open. */
  closed: ReactNode;
  /** The server confirmed the page list; the saved one may be from a key used in another tab. */
  checked: boolean;
  onLogout: () => void;
  userRole: UserRole | null;
  allowedFeatures: string[] | null;
  /** True when the user logged in with an ID and password, so they can change it. */
  isAccount?: boolean;
}

const OPEN_SECTIONS_KEY = 'sidebar-open-sections';

const themeIcons = { light: Sun, dark: Moon, system: Monitor };

export function Layout({ closed, checked, onLogout, userRole, allowedFeatures, isAccount = false }: LayoutProps) {
  const { t, i18n } = useTranslation();
  const { theme, setTheme, resolvedTheme } = useTheme();
  const ThemeIcon = themeIcons[theme];
  const themeLabel = t(`theme.${theme}`);

  const location = useLocation();
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(OPEN_SECTIONS_KEY) ?? '{}');
    } catch {
      return {};
    }
  });

  const isActivePath = (path: string) =>
    path === '/' ? location.pathname === '/' : location.pathname.startsWith(path);
  const activeSectionId = navSections.find(s => s.paths.some(isActivePath))?.id;
  // A key limited to pages shows all it was given at once; "core" has no header to open it with.
  const showAll = !!allowedFeatures?.some(f => f.startsWith('/'));
  const isSectionOpen = (id: string) => id === 'core' || (openSections[id] ?? (showAll || id === activeSectionId));

  const toggleSection = (id: string) => {
    const next = { ...openSections, [id]: !isSectionOpen(id) };
    setOpenSections(next);
    try {
      localStorage.setItem(OPEN_SECTIONS_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable (private mode): section state simply isn't remembered
    }
  };

  const canOpen = (route: string) => canOpenPage(route, userRole, allowedFeatures);
  const page = `/${location.pathname.split('/')[1]}`;
  // The menu item also opens with only the papers permission; the alerts need the board.
  const sellerAlerts = canOpen('/seller-hub') && isRouteAllowed('/seller-hub', allowedFeatures) && <AlertBadge />;

  const navGroups = navSections
    .map(section => ({
      ...section,
      items: section.paths
        .map(path => allNavItems.find(item => item.to === path))
        .filter((item): item is NavItemDef => !!item && (!item.adminOnly || userRole === 'admin') && canOpen(item.to)),
    }))
    .filter(group => group.items.length > 0);

  // A key without the dashboard starts on its first page.
  const home = navGroups[0]?.items[0]?.to;
  const closedPage = page === '/' && home && checked ? <Navigate to={home} replace /> : closed;

  // Menu search: matches page name, hover hint and section name, so "invoice" finds WA Tools.
  const [navQuery, setNavQuery] = useState('');
  const query = navQuery.trim().toLowerCase();
  const visibleGroups = query
    ? navGroups
        .map(group => ({
          ...group,
          items: group.items.filter(item =>
            `${t(`nav.${item.key}`)} ${NAV_HINTS[item.to] ?? ''} ${t(`nav.sections.${group.id}`)}`
              .toLowerCase()
              .includes(query),
          ),
        }))
        .filter(group => group.items.length > 0)
    : navGroups;

  // Landing on a page (e.g. from global search) inside a closed section opens that section.
  useEffect(() => {
    if (!activeSectionId) return;
    setOpenSections(s => (s[activeSectionId] === false ? { ...s, [activeSectionId]: true } : s));
  }, [activeSectionId]);

  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current?.querySelector('.nav-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [location.pathname]);

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  // Show the build-time version immediately, then replace it with the live running version from the
  // backend so a stale-built bundle can't display the wrong number. Falls back silently on error.
  const [version, setVersion] = useState(__APP_VERSION__);
  const [isLanguageMenuOpen, setIsLanguageMenuOpen] = useState(false);
  const languageMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (!mobile) setIsMobileOpen(false);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    let active = true;
    healthApi
      .check()
      .then(info => {
        if (active && info?.version) setVersion(info.version);
      })
      .catch(() => {
        /* keep the build-time fallback */
      });
    return () => {
      active = false;
    };
  }, []);

  const handleNavClick = () => {
    setNavQuery('');
    if (isMobile) setIsMobileOpen(false);
  };

  useEffect(() => {
    document.body.style.overflow = isMobileOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMobileOpen]);

  useEffect(() => {
    if (!isLanguageMenuOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!languageMenuRef.current?.contains(event.target as Node)) {
        setIsLanguageMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsLanguageMenuOpen(false);
    };

    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isLanguageMenuOpen]);

  const toggleCollapse = () => setIsCollapsed(!isCollapsed);
  const toggleMobile = () => setIsMobileOpen(!isMobileOpen);

  const currentLang = resolveSupportedLanguage(i18n.resolvedLanguage || i18n.language);
  const languageLabel = languageOptions.find(option => option.value === currentLang)?.compactLabel ?? 'EN';
  const changeLanguage = (language: SupportedLanguage) => {
    setIsLanguageMenuOpen(false);
    void i18n.changeLanguage(language);
  };
  const isRtl = rtlLanguages.includes(currentLang);

  return (
    <div className="layout">
      {isMobile && (
        <header className="mobile-header">
          <button className="mobile-menu-btn" onClick={toggleMobile} aria-label={t('common.expand')}>
            {isMobileOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
          <div className="mobile-brand">
            <img src="/artha_logo.png" alt="Artha" className="sidebar-logo" />
            <span className="brand-name">{t('common.appName')}</span>
          </div>
          <div style={{ width: 40 }} />
        </header>
      )}

      {isMobile && isMobileOpen && <div className="sidebar-overlay" onClick={() => setIsMobileOpen(false)} />}

      <aside
        className={`sidebar ${isCollapsed ? 'collapsed' : ''} ${isMobile ? 'mobile' : ''} ${isMobileOpen ? 'open' : ''}`}
      >
        <div className="sidebar-header">
          <img src="/artha_logo.png" alt="Artha" className="sidebar-logo" />
          {!isCollapsed && (
            <div className="sidebar-brand">
              <span className="brand-name">{t('common.appName')}</span>
              <span className="brand-version">v{version}</span>
            </div>
          )}
        </div>

        {!isMobile && (
          <button
            className="collapse-toggle"
            onClick={toggleCollapse}
            title={isCollapsed ? t('common.expand') : t('common.collapse')}
            aria-label={isCollapsed ? t('common.expand') : t('common.collapse')}
          >
            {isCollapsed ? (
              isRtl ? (
                <ChevronLeft size={16} />
              ) : (
                <ChevronRight size={16} />
              )
            ) : isRtl ? (
              <ChevronRight size={16} />
            ) : (
              <ChevronLeft size={16} />
            )}
          </button>
        )}

        {!isCollapsed && (
          <div className="sidebar-search">
            <Search size={15} className="sidebar-search-icon" aria-hidden="true" />
            <input
              type="search"
              value={navQuery}
              onChange={e => setNavQuery(e.target.value)}
              onKeyDown={e => e.key === 'Escape' && setNavQuery('')}
              placeholder={t('nav.searchPlaceholder', 'Find a page…')}
              aria-label={t('nav.searchPlaceholder', 'Find a page…')}
            />
            {navQuery && (
              <button
                type="button"
                className="sidebar-search-clear"
                onClick={() => setNavQuery('')}
                aria-label={t('common.clear', 'Clear')}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}

        <nav className="sidebar-nav" ref={navRef}>
          {query && visibleGroups.length === 0 && (
            <p className="nav-empty">{t('nav.noMatches', 'No page matches “{{query}}”', { query: navQuery.trim() })}</p>
          )}
          {visibleGroups.map(group => {
            const isCore = group.id === 'core';
            const open = isCollapsed || !!query || isSectionOpen(group.id);
            const hasActive = group.items.some(item => isActivePath(item.to));
            return (
              <div key={group.id} className="nav-section">
                {!isCore && !isCollapsed && (
                  <button
                    type="button"
                    className={`nav-section-header${hasActive ? ' has-active' : ''}`}
                    onClick={() => toggleSection(group.id)}
                    aria-expanded={open}
                    disabled={!!query}
                  >
                    <span>{t(`nav.sections.${group.id}`)}</span>
                    <span className="nav-section-meta">
                      {!open && group.id === 'sellerHub' && sellerAlerts}
                      {!open && hasActive && <span className="nav-section-dot" aria-hidden="true" />}
                      {!open && <span className="nav-section-count">{group.items.length}</span>}
                      {!query && <ChevronDown size={14} className={`nav-section-chevron${open ? ' open' : ''}`} />}
                    </span>
                  </button>
                )}
                {!isCore && isCollapsed && <div className="nav-section-divider" />}
                {open &&
                  group.items.map(({ to, icon: Icon, key }) => {
                    const label = t(`nav.${key}`);
                    return (
                      <NavLink
                        key={to}
                        to={to}
                        className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                        end={to === '/'}
                        onClick={handleNavClick}
                        title={isCollapsed ? label : NAV_HINTS[to]}
                      >
                        <Icon size={18} />
                        {!isCollapsed && <span className="nav-item-label">{label}</span>}
                        {to === '/seller-hub' && sellerAlerts}
                      </NavLink>
                    );
                  })}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="language-menu" ref={languageMenuRef}>
            <button
              className="theme-toggle-btn"
              onClick={() => setIsLanguageMenuOpen(open => !open)}
              title={t('common.language')}
              aria-label={t('common.language')}
              aria-haspopup="menu"
              aria-expanded={isLanguageMenuOpen}
            >
              <Languages size={18} />
              {!isCollapsed && <span>{languageLabel}</span>}
            </button>
            {isLanguageMenuOpen && (
              <div className="language-menu-list" role="menu" aria-label={t('common.language')}>
                {languageOptions.map(option => (
                  <button
                    key={option.value}
                    className={`language-menu-item ${option.value === currentLang ? 'active' : ''}`}
                    onClick={() => changeLanguage(option.value)}
                    role="menuitemradio"
                    aria-checked={option.value === currentLang}
                  >
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="appearance-menu">
            <button
              className="theme-toggle-btn"
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
              title={t('theme.toggleTo', { value: t(resolvedTheme === 'dark' ? 'theme.light' : 'theme.dark') })}
              aria-label={t('theme.toggleTo', { value: t(resolvedTheme === 'dark' ? 'theme.light' : 'theme.dark') })}
            >
              <span className="appearance-button-cue" aria-hidden="true">
                <ThemeIcon size={16} />
              </span>
              {!isCollapsed && <span>{themeLabel}</span>}
            </button>
          </div>
          {isAccount && <ChangePassword collapsed={isCollapsed} />}
          <button className="logout-btn" onClick={onLogout} title={isCollapsed ? t('common.logout') : undefined}>
            <LogOut size={20} />
            {!isCollapsed && <span>{t('common.logout')}</span>}
          </button>
        </div>
      </aside>

      <main className={`main-content ${isCollapsed ? 'expanded' : ''} ${isMobile ? 'mobile' : ''}`}>
        {canOpen('/sessions') && <TopConnectionBar />}
        {userRole === 'admin' && <DbSwitchBanner />}
        {canOpen(page) ? <Outlet /> : closedPage}
      </main>
    </div>
  );
}
