'use client';

import { useState } from 'react';
import { useT } from '@/lib/i18n/client';

export interface UserItem {
  id: number;
  username: string;
  role: 'admin' | 'operator' | 'viewer';
  email: string | null;
  mfa_enabled: number;
  disabled: number;
  created_at: string;
}

export default function UsersClient({
  initialUsers,
  currentUserId,
}: {
  initialUsers: UserItem[];
  currentUserId: number;
}) {
  const t = useT();
  const [users, setUsers] = useState<UserItem[]>(initialUsers);
  const [error, setError] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'admin' | 'operator' | 'viewer'>('viewer');

  async function refresh() {
    const res = await fetch('/api/users');
    if (res.ok) setUsers(await res.json());
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: newUsername, password: newPassword, role: newRole }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to create user');
      return;
    }
    setNewUsername('');
    setNewPassword('');
    await refresh();
  }

  async function patchUser(id: number, body: Record<string, unknown>) {
    setError('');
    const res = await fetch(`/api/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Update failed');
      return;
    }
    await refresh();
  }

  async function deleteUser(id: number) {
    if (!window.confirm(t('users.confirm_delete'))) return;
    setError('');
    const res = await fetch(`/api/users/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Delete failed');
      return;
    }
    await refresh();
  }

  function resetPassword(id: number, username: string) {
    const pw = window.prompt(t('users.prompt_pw', { name: username }));
    if (!pw) return;
    void patchUser(id, { password: pw });
  }

  function setEmail(id: number, username: string, current: string | null) {
    const email = window.prompt(t('users.prompt_email', { name: username }), current ?? '');
    if (email === null) return;
    void patchUser(id, { email: email.trim() === '' ? null : email.trim() });
  }

  const roleSelect = (u: UserItem) => (
    <select
      value={u.role}
      onChange={(e) => void patchUser(u.id, { role: e.target.value })}
      aria-label={t('users.role_of', { name: u.username })}
      className="input !w-auto"
    >
      <option value="admin">admin</option>
      <option value="operator">operator</option>
      <option value="viewer">viewer</option>
    </select>
  );
  const actions = (u: UserItem) => (
    <div className="flex flex-wrap gap-2">
      <button onClick={() => setEmail(u.id, u.username, u.email)} className="btn-outline btn-sm">
        {t('users.edit_email')}
      </button>
      <button
        onClick={() => void patchUser(u.id, { disabled: !u.disabled })}
        className="btn-outline btn-sm"
      >
        {u.disabled ? t('users.enable') : t('users.disable')}
      </button>
      <button onClick={() => resetPassword(u.id, u.username)} className="btn-outline btn-sm">
        {t('users.reset_pw')}
      </button>
      <button onClick={() => void deleteUser(u.id)} className="btn-danger btn-sm">
        {t('common.delete')}
      </button>
    </div>
  );
  const mfaBadge = (u: UserItem) => (
    <span className={u.mfa_enabled ? 'badge-green' : 'badge-gray'}>
      {u.mfa_enabled ? t('users.mfa_on') : t('users.mfa_off')}
    </span>
  );
  const statusBadge = (u: UserItem) => (
    <span className={u.disabled ? 'badge-red' : 'badge-green'}>
      {u.disabled ? t('users.status_off') : t('users.status_on')}
    </span>
  );

  return (
    <div className="space-y-6">
      <form onSubmit={createUser} className="card">
        <h2 className="card-title">{t('users.create')}</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="nu" className="label">{t('login.username')}</label>
            <input
              id="nu"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              className="input"
              autoCapitalize="none"
              required
            />
          </div>
          <div>
            <label htmlFor="np" className="label">{t('users.pw_min')}</label>
            <input
              id="np"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="input"
              autoComplete="new-password"
              required
            />
          </div>
          <div>
            <label htmlFor="nr" className="label">{t('users.role')}</label>
            <select
              id="nr"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserItem['role'])}
              className="input"
            >
              <option value="admin">admin</option>
              <option value="operator">operator</option>
              <option value="viewer">viewer</option>
            </select>
          </div>
          <div className="flex items-end">
            <button className="btn-primary w-full">{t('users.make')}</button>
          </div>
        </div>
      </form>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm text-brand-800"
        >
          {error}
        </p>
      )}

      {/* Mobile: stacked cards */}
      <ul className="space-y-3 md:hidden">
        {users.map((u) => (
          <li key={u.id} className="card !p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-semibold">
                  {u.username}
                  {u.id === currentUserId ? <span className="badge-dark ml-2">{t('users.you')}</span> : null}
                </div>
                <div className="truncate text-sm text-neutral-600">{u.email ?? t('users.no_email')}</div>
              </div>
              {statusBadge(u)}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {roleSelect(u)}
              {mfaBadge(u)}
            </div>
            <div className="mt-3">{actions(u)}</div>
          </li>
        ))}
      </ul>

      {/* Desktop: table */}
      <div className="card hidden overflow-x-auto !p-0 md:block">
        <table className="table">
          <thead>
            <tr>
              <th className="px-4 py-3">{t('login.username')}</th>
              <th className="px-4 py-3">{t('users.col.email')}</th>
              <th className="px-4 py-3">{t('users.role')}</th>
              <th className="px-4 py-3">MFA</th>
              <th className="px-4 py-3">{t('users.col.status')}</th>
              <th className="px-4 py-3">{t('users.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3 font-semibold">
                  {u.username}
                  {u.id === currentUserId ? <span className="badge-dark ml-2">{t('users.you')}</span> : null}
                </td>
                <td className="px-4 py-3">{u.email ?? '—'}</td>
                <td className="px-4 py-3">{roleSelect(u)}</td>
                <td className="px-4 py-3">{mfaBadge(u)}</td>
                <td className="px-4 py-3">{statusBadge(u)}</td>
                <td className="px-4 py-3">{actions(u)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
