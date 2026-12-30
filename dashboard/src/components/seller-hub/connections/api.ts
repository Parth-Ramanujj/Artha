import { request } from '../../../services/api';
import { query } from '../hub';
import type { Adapter, Call, Connection, Job, Page, RunResult, SaveConnection } from './types';

const PATH = '/seller-hub/connections';
const post = <T>(path: string) => request<T>(`${PATH}/${path}`, { method: 'POST' });

export const connectionsApi = {
  adapters: () => request<Adapter[]>(`${PATH}/adapters`),
  list: () => request<Connection[]>(PATH),
  create: (body: SaveConnection & { platformId: string; adapter: string; label: string }) =>
    request<Connection>(PATH, { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: SaveConnection) =>
    request<Connection>(`${PATH}/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  remove: (id: string) => request<void>(`${PATH}/${id}`, { method: 'DELETE' }),
  check: (id: string) => post<Connection>(`${id}/check`),
  sync: (id: string) => post<RunResult>(`${id}/sync`),
  /** With credentials: the answer sets the cookie that ties the login to this browser. */
  login: (id: string) => request<{ url: string }>(`${PATH}/${id}/login`, { credentials: 'include' }),
  jobs: (filter: { connectionId: string; status: string; type: string; page: number }) =>
    request<Page<Job>>(`${PATH}/jobs${query(filter)}`),
  runJobs: () => post<RunResult>('jobs/run'),
  retryJob: (id: string) => post<Job>(`jobs/${id}/retry`),
  cancelJob: (id: string) => post<Job>(`jobs/${id}/cancel`),
  calls: (filter: { connectionId: string; page: number }) => request<Page<Call>>(`${PATH}/calls${query(filter)}`),
};

export const CONNECTIONS = ['seller-hub', 'connections'];
