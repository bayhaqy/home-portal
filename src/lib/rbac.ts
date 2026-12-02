export const ROLES = ['admin', 'operator', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

// 'rdp' = Remote Desktop (browser screen + native RDP info). 'terminal_admin'
// = may open elevated (Run as administrator) terminal tabs — admin only.
export type Permission =
  | 'terminal'
  | 'terminal_admin'
  | 'rdp'
  | 'trading'
  | 'users'
  | 'settings'
  | 'audit'
  | 'hermes'
  | 'vault'
  | 'camera';

export const PERMISSIONS: Record<Role, Permission[]> = {
  admin: ['terminal', 'terminal_admin', 'rdp', 'hermes', 'camera', 'vault', 'trading', 'users', 'settings', 'audit'],
  operator: ['terminal', 'rdp', 'trading', 'settings'],
  viewer: ['trading', 'settings'],
};

export function canAccess(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role]?.includes(permission) ?? false;
}

export interface NavItem {
  href: string;
  label: string;
  perm: Permission | null;
}

export const NAV: NavItem[] = [
  { href: '/', label: 'Home', perm: null },
  { href: '/remote/terminal', label: 'Terminal', perm: 'terminal' },
  { href: '/remote/desktop', label: 'Remote Desktop', perm: 'rdp' },
  { href: '/hermes', label: 'Hermes', perm: 'hermes' },
  { href: '/camera', label: 'Kamera', perm: 'camera' },
  { href: '/vault', label: 'Vault', perm: 'vault' },
  { href: '/trading', label: 'Trading', perm: 'trading' },
  { href: '/power', label: 'Listrik', perm: null },
  { href: '/applications', label: 'Applications', perm: null },
  { href: '/audit', label: 'Audit Log', perm: 'audit' },
  { href: '/users', label: 'Users', perm: 'users' },
  { href: '/settings', label: 'Settings', perm: 'settings' },
  { href: '/docs', label: 'Panduan', perm: null },
];
