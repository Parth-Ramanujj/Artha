import { useState, useEffect, useCallback, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link } from 'react-router-dom';
import { lazyWithRetry as lazy } from './utils/lazyWithRetry';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/Toast';
import { RoleProvider, useRole, type UserRole } from './hooks/useRole';
import { ErrorBoundary } from './components/ErrorBoundary';
import { API_BASE_URL } from './services/api';
import { canOpenPage } from './utils/features';
import { clearActorState, resolveStartupValidation } from './utils/authLifecycle';
import './App.css';

const Login = lazy(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const Sessions = lazy(() => import('./pages/Sessions').then(m => ({ default: m.Sessions })));
const Chats = lazy(() => import('./pages/Chats').then(m => ({ default: m.Chats })));
const Webhooks = lazy(() => import('./pages/Webhooks').then(m => ({ default: m.Webhooks })));
const Templates = lazy(() => import('./pages/Templates').then(m => ({ default: m.Templates })));
const Logs = lazy(() => import('./pages/Logs').then(m => ({ default: m.Logs })));
const ApiKeys = lazy(() => import('./pages/ApiKeys').then(m => ({ default: m.ApiKeys })));
const MessageTester = lazy(() => import('./pages/MessageTester').then(m => ({ default: m.MessageTester })));
const Infrastructure = lazy(() => import('./pages/Infrastructure').then(m => ({ default: m.Infrastructure })));
const Plugins = lazy(() => import('./pages/Plugins'));
const Conversations = lazy(() => import('./pages/Conversations').then(m => ({ default: m.Conversations })));
const Workflows = lazy(() => import('./pages/Workflows').then(m => ({ default: m.Workflows })));
const Campaigns = lazy(() => import('./pages/Campaigns').then(m => ({ default: m.Campaigns })));
const Workspaces = lazy(() => import('./pages/Workspaces').then(m => ({ default: m.Workspaces })));
const CannedResponses = lazy(() => import('./pages/CannedResponses').then(m => ({ default: m.CannedResponses })));
const Notifications = lazy(() => import('./pages/Notifications').then(m => ({ default: m.Notifications })));
const ContactSegments = lazy(() => import('./pages/ContactSegments').then(m => ({ default: m.ContactSegments })));
const AssignmentRules = lazy(() => import('./pages/AssignmentRules').then(m => ({ default: m.AssignmentRules })));
const SlaTracking = lazy(() => import('./pages/SlaTracking').then(m => ({ default: m.SlaTracking })));
const OldChats = lazy(() => import('./pages/OldChats').then(m => ({ default: m.OldChats })));
const AbTesting = lazy(() => import('./pages/AbTesting').then(m => ({ default: m.AbTesting })));
const IntegrationsPage = lazy(() => import('./pages/Integrations').then(m => ({ default: m.Integrations })));
const ChatbotTraining = lazy(() => import('./pages/ChatbotTraining').then(m => ({ default: m.ChatbotTraining })));
const CampaignAnalytics = lazy(() => import('./pages/CampaignAnalytics').then(m => ({ default: m.CampaignAnalytics })));
const WorkflowAnalytics = lazy(() => import('./pages/WorkflowAnalytics').then(m => ({ default: m.WorkflowAnalytics })));
const AdvisorAlerts = lazy(() => import('./pages/AdvisorAlerts').then(m => ({ default: m.AdvisorAlerts })));
const FeedbackPage = lazy(() => import('./pages/Feedback').then(m => ({ default: m.Feedback })));
const SyncManager = lazy(() => import('./pages/SyncManager').then(m => ({ default: m.SyncManager })));
const FollowupRecovery = lazy(() => import('./pages/FollowupRecovery').then(m => ({ default: m.FollowupRecovery })));
const Leads = lazy(() => import('./pages/Leads').then(m => ({ default: m.Leads })));
const MessageStudio = lazy(() => import('./pages/MessageStudio').then(m => ({ default: m.MessageStudio })));
const MessageCosts = lazy(() => import('./pages/MessageCosts').then(m => ({ default: m.MessageCosts })));
const WalletPage = lazy(() => import('./pages/Wallet').then(m => ({ default: m.Wallet })));
const WaTools = lazy(() => import('./pages/WaTools').then(m => ({ default: m.WaTools })));
const WhatsAppLogs = lazy(() => import('./pages/WhatsAppLogs').then(m => ({ default: m.WhatsAppLogs })));
const WhatsAppTemplates = lazy(() => import('./pages/WhatsAppTemplates').then(m => ({ default: m.WhatsAppTemplates })));
const WhatsAppForms = lazy(() => import('./pages/WhatsAppForms').then(m => ({ default: m.WhatsAppForms })));
const SalesAgent = lazy(() => import('./pages/SalesAgent').then(m => ({ default: m.SalesAgent })));
const Scraping = lazy(() => import('./pages/Scraping').then(m => ({ default: m.Scraping })));
const Library = lazy(() => import('./pages/Library').then(m => ({ default: m.Library })));
const CustomerCare = lazy(() => import('./pages/CustomerCare').then(m => ({ default: m.CustomerCare })));
const AssistantChat = lazy(() => import('./pages/AssistantChat').then(m => ({ default: m.AssistantChat })));
const Growth = lazy(() => import('./pages/Growth').then(m => ({ default: m.Growth })));
const SocialAutomation = lazy(() => import('./pages/SocialAutomation').then(m => ({ default: m.SocialAutomation })));
const MetaAds = lazy(() => import('./pages/MetaAds').then(m => ({ default: m.MetaAds })));
const GoogleBusiness = lazy(() => import('./pages/GoogleBusiness').then(m => ({ default: m.GoogleBusiness })));
const WhatsAppFormBuilder = lazy(() =>
  import('./pages/WhatsAppFormBuilder').then(m => ({ default: m.WhatsAppFormBuilder })),
);
const MessageComposer = lazy(() => import('./pages/MessageComposer').then(m => ({ default: m.MessageComposer })));
const SimPhone = lazy(() => import('./pages/SimPhone').then(m => ({ default: m.SimPhone })));
const AiCalling = lazy(() => import('./pages/AiCalling').then(m => ({ default: m.AiCalling })));
const UsernameLookup = lazy(() => import('./pages/UsernameLookup').then(m => ({ default: m.UsernameLookup })));
const SalesPipeline = lazy(() => import('./pages/SalesPipeline').then(m => ({ default: m.SalesPipeline })));
const AiAgents = lazy(() => import('./pages/AiAgents').then(m => ({ default: m.AiAgents })));
const AiWorkforce = lazy(() => import('./pages/AiWorkforce').then(m => ({ default: m.AiWorkforce })));
const PublicBrochure = lazy(() =>
  import('./components/ai-workforce/Brochure').then(m => ({ default: m.PublicBrochure })),
);
const ShopifyCommerce = lazy(() => import('./pages/ShopifyCommerce').then(m => ({ default: m.ShopifyCommerce })));
const SellerHub = lazy(() => import('./pages/SellerHub').then(m => ({ default: m.SellerHub })));
const WaPricingRules = lazy(() => import('./pages/WaPricingRules').then(m => ({ default: m.WaPricingRules })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
});

function AppContent() {
  // Initialize from sessionStorage to avoid setState in effect
  const savedKey = sessionStorage.getItem('artha_api_key');
  const [isAuthenticated, setIsAuthenticated] = useState(!!savedKey);
  const [, setApiKey] = useState(savedKey || '');
  const { setRole, role, setAllowedFeatures, allowedFeatures } = useRole();
  // The key whose role the server has confirmed (or could not be asked about). The saved role may be another tab's.
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  // Logged in with an ID and password (the key came from a login), so the sidebar offers a password change.
  const [isAccount, setIsAccount] = useState(false);

  const handleLogin = async (key: string) => {
    setApiKey(key);
    sessionStorage.setItem('artha_api_key', key);

    // Fetch the role from API
    try {
      const response = await fetch(`${API_BASE_URL}/auth/validate`, {
        method: 'POST',
        headers: { 'X-API-Key': key },
      });
      if (response.ok) {
        const data = await response.json();
        setRole(data.role as UserRole);
        setAllowedFeatures(data.allowedFeatures ?? null);
        setIsAccount(!!data.accountId);
      }
    } catch {
      // Default to viewer (and core features only) if we can't fetch the key's access
      setRole('viewer');
      setAllowedFeatures([]);
    }

    setIsAuthenticated(true);
  };

  const handleLogout = useCallback(() => {
    // A login session (ID + password) is ended on the server too; for an ordinary API key this does nothing.
    const key = sessionStorage.getItem('artha_api_key');
    if (key) {
      void fetch(`${API_BASE_URL}/accounts/logout`, {
        method: 'POST',
        headers: { 'X-API-Key': key },
        keepalive: true,
      }).catch(() => undefined);
    }
    setApiKey('');
    setIsAuthenticated(false);
    setRole(null);
    setAllowedFeatures(null);
    setIsAccount(false);
    sessionStorage.removeItem('artha_api_key');
    // Wipe the React Query cache too: it is keyed by resource, not actor, so without a full
    // clear a logout → login in the same tab with a different key/scope shows the previous
    // actor's sessions/messages/apiKeys/audit rows.
    clearActorState(queryClient);
  }, [setRole, setAllowedFeatures]);

  // Re-validate and refresh the role on mount if already authenticated
  useEffect(() => {
    if (!savedKey) return;

    fetch(`${API_BASE_URL}/auth/validate`, {
      method: 'POST',
      headers: { 'X-API-Key': savedKey },
    })
      .then(async res => {
        const body = await res.json().catch(() => null);
        const decision = resolveStartupValidation(res.status, body);
        if (decision.action === 'logout') {
          handleLogout();
        } else if (decision.action === 'role') {
          setRole(decision.role);
          setAllowedFeatures((body as { allowedFeatures?: string[] | null } | null)?.allowedFeatures ?? null);
          setIsAccount(!!(body as { accountId?: string | null } | null)?.accountId);
        }
      })
      .catch(() => {
        // Network failure (API unreachable): keep the cached role so a transient outage at
        // page load doesn't eject the user — an explicit 401/403 above still logs out.
      })
      .finally(() => setCheckedKey(savedKey));
  }, [savedKey, setRole, setAllowedFeatures, handleLogout]);

  const canOpen = (route: string) => canOpenPage(route, role, allowedFeatures);

  // An unknown address, or a page this key may not open, says so instead of silently going home (FE-01).
  const notFound = (
    <div role="alert" style={{ padding: '3rem 1.5rem', textAlign: 'center' }}>
      <h1>Page not found</h1>
      <p>This page does not exist, or your key cannot open it.</p>
      <Link to="/">Go to the dashboard</Link>
    </div>
  );
  const loadingFallback = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
      <Loader2 className="animate-spin" size={32} />
    </div>
  );

  if (!isAuthenticated) {
    return (
      <Suspense fallback={loadingFallback}>
        <Login onLogin={handleLogin} />
      </Suspense>
    );
  }

  return (
    <ToastProvider>
      <BrowserRouter>
        <Suspense fallback={loadingFallback}>
          <Routes>
            <Route
              path="/"
              element={
                <Layout
                  closed={checkedKey === savedKey ? notFound : loadingFallback}
                  checked={checkedKey === savedKey}
                  onLogout={handleLogout}
                  userRole={role}
                  allowedFeatures={allowedFeatures}
                  isAccount={isAccount}
                />
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="sessions" element={<Sessions />} />
              <Route path="chats" element={<Chats />} />
              <Route path="webhooks" element={<Webhooks />} />
              <Route path="templates" element={<Templates />} />
              {role === 'admin' && <Route path="api-keys" element={<ApiKeys />} />}
              {role === 'admin' && <Route path="workspaces" element={<Workspaces />} />}
              <Route path="logs" element={<Logs />} />
              <Route path="message-tester" element={<MessageTester />} />
              <Route path="conversations" element={<Conversations />} />
              <Route path="workflows" element={<Workflows />} />
              <Route path="campaigns" element={<Campaigns />} />
              <Route path="ai" element={<Navigate to="/chatbot-training" replace />} />
              {role === 'admin' && <Route path="infrastructure" element={<Infrastructure />} />}
              {role === 'admin' && <Route path="plugins" element={<Plugins />} />}
              <Route path="canned-responses" element={<CannedResponses />} />
              <Route path="notifications" element={<Notifications />} />
              <Route path="contact-segments" element={<ContactSegments />} />
              {canOpen('/assignment-rules') && <Route path="assignment-rules" element={<AssignmentRules />} />}
              <Route path="sla" element={<SlaTracking />} />
              <Route path="old-chats" element={<OldChats />} />
              <Route path="ab-testing" element={<AbTesting />} />
              {canOpen('/integrations') && <Route path="integrations" element={<IntegrationsPage />} />}
              <Route path="chatbot-training" element={<ChatbotTraining />} />
              <Route path="campaign-analytics" element={<CampaignAnalytics />} />
              <Route path="workflow-analytics" element={<WorkflowAnalytics />} />
              <Route path="advisor-alerts" element={<AdvisorAlerts />} />
              <Route path="feedback" element={<FeedbackPage />} />
              {canOpen('/sync') && <Route path="sync" element={<SyncManager />} />}
              <Route path="followup" element={<FollowupRecovery />} />
              <Route path="leads" element={<Leads />} />
              <Route path="ai-calling" element={<AiCalling />} />
              <Route path="sim-phone" element={<SimPhone />} />
              <Route path="message-studio" element={<MessageStudio />} />
              <Route path="whatsapp-templates" element={<WhatsAppTemplates />} />
              <Route path="message-costs" element={<MessageCosts />} />
              <Route path="wallet" element={<WalletPage />} />
              <Route path="whatsapp-logs" element={<WhatsAppLogs />} />
              <Route path="wa-tools" element={<WaTools />} />
              <Route path="message-studio/:id" element={<MessageComposer />} />
              <Route path="whatsapp-forms" element={<WhatsAppForms />} />
              <Route path="whatsapp-forms/:id" element={<WhatsAppFormBuilder />} />
              <Route path="wa-pricing" element={<WaPricingRules />} />
              {(role === 'admin' || role === 'operator') && (
                <Route path="username-lookup" element={<UsernameLookup />} />
              )}
              <Route path="sales-pipeline" element={<SalesPipeline />} />
              <Route path="sales-agent" element={<SalesAgent />} />
              <Route path="scraping" element={<Scraping />} />
              {canOpen('/google-business') && <Route path="google-business" element={<GoogleBusiness />} />}
              {canOpen('/library') && <Route path="library" element={<Library />} />}
              <Route path="customer-care" element={<CustomerCare />} />
              {canOpen('/growth') && <Route path="growth" element={<Growth />} />}
              {canOpen('/social-automation') && <Route path="social-automation" element={<SocialAutomation />} />}
              {canOpen('/meta-ads') && <Route path="meta-ads" element={<MetaAds />} />}
              <Route path="ai-agents" element={<AiAgents />} />
              {role === 'admin' && <Route path="ai-workforce" element={<AiWorkforce />} />}
              {canOpen('/commerce') && <Route path="commerce" element={<ShopifyCommerce />} />}
              {canOpen('/seller-hub') && <Route path="seller-hub" element={<SellerHub />} />}
              {/* A page may only look closed until the role is known, so wait before sending anyone away. */}
              <Route path="*" element={checkedKey === savedKey ? notFound : loadingFallback} />
            </Route>
          </Routes>
        </Suspense>
      </BrowserRouter>
    </ToastProvider>
  );
}

/** Token of the public assistant page (/assistant/:token), which customers open without logging in. */
const assistantToken = /^\/assistant\/([\w-]{10,64})\/?$/.exec(window.location.pathname)?.[1];

/** The agents brochure is marketing material, shared with customers without a login. */
const isBrochure = /^\/brochure\/?$/.test(window.location.pathname);

function App() {
  if (isBrochure) {
    return (
      <Suspense fallback={null}>
        <PublicBrochure />
      </Suspense>
    );
  }
  if (assistantToken) {
    return (
      <ErrorBoundary>
        <Suspense fallback={null}>
          <AssistantChat token={assistantToken} />
        </Suspense>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <RoleProvider>
          <AppContent />
        </RoleProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
