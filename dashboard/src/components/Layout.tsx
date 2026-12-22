import { useState, useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Briefcase,
  Store,
  Library,
  PhoneMissed,
  Rocket,
  Share2,
  LayoutDashboard,
  Smartphone,
  MessageSquare,
  Webhook,
  Key,
  FileText,
  ClipboardList,
  LogOut,
  Send,
  Server,
  Puzzle,
  Sun,
  Moon,
  Monitor,
  Menu,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Languages,
  Inbox,
  GitBranch,
  Megaphone,
  Bot,
  Building2,
  MessageSquareDashed,
  Bell,
  Users,
  UserCheck,
  Timer,
  Plug,
  BarChart3,
  Activity,
  BellRing,
  Star,
  RefreshCw,
  UserSearch,
  TrendingUp,
  Target,
  PhoneCall,
  Palette,
  IndianRupee,
  Sparkles,
  BriefcaseBusiness,
  ShoppingBag,
  BadgeCheck,
  Wallet,
  CreditCard,
  ScrollText,
  Wrench,
  Search,
  Globe,
  History,
  ScanSearch,
} from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import { type UserRole } from '../hooks/useRole';
import { languageOptions, resolveSupportedLanguage, rtlLanguages, type SupportedLanguage } from '../i18n';
import { healthApi } from '../services/api';
import { TopConnectionBar } from './TopConnectionBar';
import { DbSwitchBanner } from './DbSwitchBanner';
import { ChangePassword } from './ChangePassword';
import { canOpenPage } from '../utils/features';
import './Layout.css';

interface LayoutProps {
  onLogout: () => void;
  userRole: UserRole | null;
  allowedFeatures: string[] | null;
  /** True when the user logged in with an ID and password, so they can change it. */
  isAccount?: boolean;
}

const allNavItems = [
  { to: '/', icon: LayoutDashboard, key: 'dashboard' as const, adminOnly: false },
  { to: '/sessions', icon: Smartphone, key: 'sessions' as const, adminOnly: false },
  { to: '/wallet', icon: CreditCard, key: 'wallet' as const, adminOnly: false },
  { to: '/chats', icon: MessageSquare, key: 'chats' as const, adminOnly: false },
  { to: '/old-chats', icon: History, key: 'oldChats' as const, adminOnly: false },
  { to: '/webhooks', icon: Webhook, key: 'webhooks' as const, adminOnly: false },
  { to: '/templates', icon: ClipboardList, key: 'templates' as const, adminOnly: false },
  { to: '/message-studio', icon: Palette, key: 'messageStudio' as const, adminOnly: false },
  { to: '/whatsapp-templates', icon: BadgeCheck, key: 'whatsappTemplates' as const, adminOnly: false },
  { to: '/whatsapp-forms', icon: FileText, key: 'whatsappForms' as const, adminOnly: false },
  { to: '/wa-pricing', icon: IndianRupee, key: 'waPricing' as const, adminOnly: false },
  { to: '/conversations', icon: Inbox, key: 'conversations' as const, adminOnly: false },
  { to: '/workflows', icon: GitBranch, key: 'workflows' as const, adminOnly: false },
  { to: '/campaigns', icon: Megaphone, key: 'campaigns' as const, adminOnly: false },
  { to: '/workspaces', icon: Building2, key: 'workspaces' as const, adminOnly: true },
  { to: '/api-keys', icon: Key, key: 'apiKeys' as const, adminOnly: true },
  { to: '/message-tester', icon: Send, key: 'messageTester' as const, adminOnly: false },
  { to: '/whatsapp-logs', icon: ScrollText, key: 'whatsappLogs' as const, adminOnly: false },
  { to: '/wa-tools', icon: Wrench, key: 'waTools' as const, adminOnly: false },
  // Backend /infra/* is ADMIN-only; hide the nav item from non-admins (UX + defense-in-depth).
  { to: '/infrastructure', icon: Server, key: 'infrastructure' as const, adminOnly: true },
  { to: '/plugins', icon: Puzzle, key: 'plugins' as const, adminOnly: true },
  { to: '/canned-responses', icon: MessageSquareDashed, key: 'cannedResponses' as const, adminOnly: false },
  { to: '/notifications', icon: Bell, key: 'notifications' as const, adminOnly: false },
  { to: '/contact-segments', icon: Users, key: 'contactSegments' as const, adminOnly: false },
  { to: '/assignment-rules', icon: UserCheck, key: 'assignmentRules' as const, adminOnly: false },
  { to: '/sla', icon: Timer, key: 'sla' as const, adminOnly: false },
  { to: '/integrations', icon: Plug, key: 'integrations' as const, adminOnly: false },
  { to: '/chatbot-training', icon: Bot, key: 'chatbotTraining' as const, adminOnly: false },
  { to: '/campaign-analytics', icon: BarChart3, key: 'campaignAnalytics' as const, adminOnly: false },
  { to: '/message-costs', icon: Wallet, key: 'messageCosts' as const, adminOnly: false },
  { to: '/workflow-analytics', icon: Activity, key: 'workflowAnalytics' as const, adminOnly: false },
  { to: '/advisor-alerts', icon: BellRing, key: 'advisorAlerts' as const, adminOnly: false },
  { to: '/feedback', icon: Star, key: 'feedback' as const, adminOnly: false },
  { to: '/sync', icon: RefreshCw, key: 'sync' as const, adminOnly: false },
  { to: '/followup', icon: UserSearch, key: 'followup' as const, adminOnly: false },
  { to: '/sales-pipeline', icon: TrendingUp, key: 'salesPipeline' as const, adminOnly: false },
  { to: '/sales-agent', icon: Briefcase, key: 'salesAgent' as const, adminOnly: false },
  { to: '/scraping', icon: Globe, key: 'scraping' as const, adminOnly: false },
  { to: '/google-business', icon: Store, key: 'googleBusiness' as const, adminOnly: false },
  { to: '/library', icon: Library, key: 'library' as const, adminOnly: false },
  { to: '/growth', icon: Rocket, key: 'growth' as const, adminOnly: false },
  { to: '/social-automation', icon: Share2, key: 'socialAutomation' as const, adminOnly: false },
  { to: '/meta-ads', icon: Megaphone, key: 'metaAds' as const, adminOnly: true },
  { to: '/leads', icon: Target, key: 'leads' as const, adminOnly: false },
  { to: '/ai-calling', icon: PhoneCall, key: 'aiCalling' as const, adminOnly: false },
  { to: '/customer-care', icon: PhoneMissed, key: 'customerCare' as const, adminOnly: false },
  { to: '/ai-agents', icon: Sparkles, key: 'aiAgents' as const, adminOnly: false },
  { to: '/ai-workforce', icon: BriefcaseBusiness, key: 'aiWorkforce' as const, adminOnly: true },
  { to: '/commerce', icon: ShoppingBag, key: 'commerce' as const, adminOnly: false },
  { to: '/logs', icon: FileText, key: 'logs' as const, adminOnly: false },
  { to: '/username-lookup', icon: ScanSearch, key: 'usernameLookup' as const, adminOnly: false },
];

type NavItemDef = (typeof allNavItems)[number];

/** Hover help for the look-alike items, so people pick the right one. */
const NAV_HINTS: Record<string, string> = {
  '/chats': 'Live WhatsApp chats — read and reply',
  '/old-chats': 'Old chats exported from the WhatsApp phone app',
  '/conversations': 'Team inbox — assign chats and track their status',
  '/message-tester': 'Send any message to any number, or send in bulk',
  '/whatsapp-templates': 'Meta-approved messages — the only way to message people who have not written to you',
  '/message-studio': 'Rich messages (buttons, lists, products) used by automations',
  '/templates': 'Plain-text messages reused in campaigns and automations',
  '/canned-responses': 'Short /shortcut replies',
  '/whatsapp-forms': 'In-WhatsApp forms (Meta Flows)',
  '/wa-pricing': 'How Meta charges per message',
  '/message-costs': 'What your WhatsApp messages cost and how to spend less',
  '/whatsapp-logs': 'Every official message from send to delivery, and why one did not arrive',
  '/wa-tools': 'Leads from your WhatsApp ads, WhatsApp calls and GST invoices',
  '/wallet': 'Your prepaid balance: recharge with Razorpay and see every charge',
  '/chatbot-training': 'Teach the AI about your business and let it reply to chats',
  '/ai-agents': 'Separate AI agents with their own instructions and voice',
  '/ai-workforce': 'Sell named AI agents to customers on monthly or yearly plans',
  '/sales-agent': 'Finds new business prospects and messages them',
  '/scraping': 'Read any website: pages, whole sites, contacts and data, or let AI browse it',
  '/growth': 'QR code, website chat button, greetings and daily summary',
  '/library': 'Posts for WhatsApp Status and chats',
  '/followup': 'Re-engage chats that went quiet',
  '/sync': 'Sync contacts with Google Sheets and CRMs',
  '/commerce': 'Shopify store, abandoned-cart reminders and volume pricing',
  '/workspaces': 'Your businesses, plans and members',
  '/logs': 'Who did what, and when',
};

const navSections: { id: string; paths: string[] }[] = [
  { id: 'core', paths: ['/', '/sessions', '/wallet'] },
  // Talking to people right now.
  {
    id: 'messaging',
    paths: ['/chats', '/old-chats', '/conversations', '/message-tester', '/whatsapp-logs', '/wa-tools', '/notifications'],
  },
  // What you send: approved templates first (the only way to reach new people), then reusable content.
  {
    id: 'content',
    paths: [
      '/whatsapp-templates',
      '/message-studio',
      '/templates',
      '/canned-responses',
      '/whatsapp-forms',
      '/wa-pricing',
    ],
  },
  { id: 'crm', paths: ['/leads', '/sales-pipeline', '/contact-segments', '/sales-agent', '/scraping'] },
  // Reaching people in bulk and on other channels.
  {
    id: 'marketing',
    paths: ['/campaigns', '/growth', '/library', '/social-automation', '/meta-ads', '/google-business'],
  },
  // Rules that run by themselves.
  { id: 'automation', paths: ['/workflows', '/followup', '/assignment-rules'] },
  // /chatbot-training is the full AI assistant page; /ai edits the same settings, so only one is listed.
  { id: 'ai', paths: ['/chatbot-training', '/ai-agents'] },
  // Agents you sell to customers, each hire with its own plan and API key.
  { id: 'aiWorkforce', paths: ['/ai-workforce'] },
  { id: 'calling', paths: ['/ai-calling', '/customer-care'] },
  { id: 'support', paths: ['/sla', '/advisor-alerts', '/feedback'] },
  { id: 'analytics', paths: ['/message-costs', '/campaign-analytics', '/workflow-analytics'] },
  { id: 'integrations', paths: ['/webhooks', '/integrations', '/commerce', '/sync'] },
  { id: 'research', paths: ['/username-lookup'] },
  { id: 'admin', paths: ['/workspaces', '/api-keys', '/plugins', '/infrastructure', '/logs'] },
];

const OPEN_SECTIONS_KEY = 'sidebar-open-sections';

const themeIcons = { light: Sun, dark: Moon, system: Monitor };

export function Layout({ onLogout, userRole, allowedFeatures, isAccount = false }: LayoutProps) {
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
  const isSectionOpen = (id: string) => openSections[id] ?? id === activeSectionId;

  const toggleSection = (id: string) => {
    const next = { ...openSections, [id]: !isSectionOpen(id) };
    setOpenSections(next);
    try {
      localStorage.setItem(OPEN_SECTIONS_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable (private mode): section state simply isn't remembered
    }
  };

  const navGroups = navSections
    .map(section => ({
      ...section,
      items: section.paths
        .map(path => allNavItems.find(item => item.to === path))
        .filter(
          (item): item is NavItemDef =>
            !!item && (!item.adminOnly || userRole === 'admin') && canOpenPage(item.to, userRole, allowedFeatures),
        ),
    }))
    .filter(group => group.items.length > 0);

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
        <TopConnectionBar />
        {userRole === 'admin' && <DbSwitchBanner />}
        <Outlet />
      </main>
    </div>
  );
}
