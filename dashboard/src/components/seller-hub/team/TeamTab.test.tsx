import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { showHub, type Sent } from '../connections/testHub';
import type { TeamMember } from './api';

const member = (id: string, name: string, patch: Partial<TeamMember> = {}): TeamMember => ({
  id,
  kind: 'login',
  name,
  role: 'owner',
  canOpen: true,
  lastUsedAt: null,
  isMe: false,
  ...patch,
});
let team: TeamMember[];
let refusal: string | null;

const show = () =>
  showHub('/seller-hub?tab=team', ({ method, path, body }: Sent) => {
    if (method === 'GET') return path === 'team' ? { items: team } : undefined;
    if (refusal) return new Error(refusal);
    const id = path.split('/')[1];
    team = team.map(m => (m.id === id ? { ...m, ...(body as object) } : m));
    return team.find(m => m.id === id);
  });
const roleOf = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: `Role of ${name}` });

beforeEach(() => {
  refusal = null;
  team = [member('a', 'Asha', { isMe: true }), member('r', 'Ravi')];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('gives a person another role', async () => {
  const sent = show();
  fireEvent.change(await screen.findByRole('combobox', { name: 'Role of Ravi' }), { target: { value: 'warehouse' } });
  await waitFor(() => expect(team[1].role).toBe('warehouse'));
  expect(sent.filter(s => s.method === 'PUT')).toEqual([
    { method: 'PUT', path: 'team/r', body: { role: 'warehouse' } },
  ]);
  await waitFor(() => expect(roleOf('Ravi').value).toBe('warehouse'));
});

it('asks before I give up my own role, and shows why the last owner stays', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  refusal = 'Keep at least one owner';
  const sent = show();
  const mine = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Role of Asha' });
  fireEvent.change(mine, { target: { value: 'manager' } });
  expect(sent.some(s => s.method === 'PUT')).toBe(false);
  expect(mine.value).toBe('owner');
  confirm.mockReturnValue(true);
  fireEvent.change(mine, { target: { value: 'manager' } });
  expect((await screen.findByRole('alert')).textContent).toContain('Keep at least one owner');
  await waitFor(() => expect(mine.value).toBe('owner'));
});

it('marks who cannot open the Seller Hub, with where that is changed', async () => {
  team.push(member('k', 'Old key', { kind: 'key', canOpen: false }));
  show();
  await screen.findByRole('combobox', { name: 'Role of Old key' });
  const notes = screen.getAllByText(/^Cannot open the Seller Hub/);
  expect(notes).toHaveLength(1);
  expect(notes[0].textContent).toContain('under API Keys');
  expect(within(notes[0].closest('tr')!).getByText('Old key')).toBeTruthy();
});
