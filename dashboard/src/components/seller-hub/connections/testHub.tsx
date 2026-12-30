import { vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../../../i18n';
import { RoleProvider } from '../../../hooks/useRole';
import { SellerHub } from '../../../pages/SellerHub';
import { ToastProvider } from '../../Toast';
import { TAB_AREA, type SellerArea } from '../hub';

// For the tests of the tabs in connections, team and overview: the whole page with a pretend server.

export interface Sent {
  method: string;
  /** After /seller-hub/. */
  path: string;
  body?: unknown;
  credentials?: RequestCredentials;
}
/** What the pretend server answers; an Error is a refusal, undefined an unknown address. */
export type Answer = (call: Sent) => unknown;

export const ALL_AREAS = [...new Set<SellerArea>(Object.values(TAB_AREA))];
const PLATFORMS = [
  { id: 'meesho', name: 'Meesho', isActive: true },
  { id: 'etsy', name: 'Etsy', isActive: true },
];

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

// eslint-disable-next-line react-refresh/only-export-components -- for tests, never hot reloaded
function Address() {
  const { pathname, search } = useLocation();
  return <output aria-label="address">{pathname + search}</output>;
}

/** Opens the page at an address, and returns every call it makes. */
export function showHub(
  at: string,
  answer: Answer,
  { areas = ALL_AREAS, features = ['sellerHub', 'sellerPapers'] } = {},
) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const call: Sent = {
      method: init.method ?? 'GET',
      path: url.split('/seller-hub/')[1] ?? url,
      ...(typeof init.body === 'string' && { body: JSON.parse(init.body) as unknown }),
      ...(init.credentials && { credentials: init.credentials }),
    };
    sent.push(call);
    if (call.path === 'team/me') return json({ role: 'owner', areas });
    if (call.path === 'platforms') return json({ items: PLATFORMS });
    if (call.path === 'documents') return json({ items: [], canUpload: false, uploadBlockedReason: null });
    const body = answer(call);
    if (body instanceof Error) return json({ message: body.message }, 400);
    return body === undefined ? json({ message: `No route: ${call.path}` }, 404) : json(body);
  });
  localStorage.setItem('artha_user_role', 'operator');
  localStorage.setItem('artha_allowed_features', JSON.stringify(features));
  render(
    <MemoryRouter initialEntries={[at]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoleProvider>
          <ToastProvider>
            <SellerHub />
            <Address />
          </ToastProvider>
        </RoleProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return sent;
}
