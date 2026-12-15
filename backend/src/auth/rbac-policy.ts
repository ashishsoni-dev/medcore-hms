import type { CurrentUser, Role, UserSummary } from '@medcore/types';
import { isAuthId } from './auth-secrets';
import { ROLES, roleGrants } from './role-grants';

/** The approved matrix is authoritative, including the separate senior lab grant. */
export function permits(user: CurrentUser, permission: string): boolean {
  if (
    !user.active ||
    !user.emailVerified ||
    !isAuthId(user.id) ||
    !ROLES.includes(user.role) ||
    (user.role === 'SUPER_ADMIN'
      ? user.hospitalId !== null
      : !isAuthId(user.hospitalId))
  )
    return false;
  const labApproval =
    user.role === 'LAB_TECHNICIAN' && user.permissions.includes('lab:approve');
  return (
    roleGrants(user.role, labApproval).includes(permission) &&
    user.permissions.includes(permission)
  );
}

export function knownPermission(permission: string): boolean {
  return (
    permission !== 'lab:approve' &&
    ROLES.some((role) => roleGrants(role, true).includes(permission))
  );
}

export type UserReadScope =
  | { kind: 'self'; userId: string }
  | { kind: 'platform-staff' }
  | { kind: 'tenant-staff'; hospitalId: string };
export const ADMIN_READ_ROLES: readonly Role[] = [
  'HOSPITAL_ADMIN',
  'DOCTOR',
  'NURSE',
  'RECEPTIONIST',
  'LAB_TECHNICIAN',
  'PHARMACIST',
  'ACCOUNTANT',
];

/** Platform access is explicit, not a general bypass. Patient identities are not staff directory entries. */
export function userReadScope(
  actor: CurrentUser,
  targetId: string,
): UserReadScope | null {
  if (!isAuthId(targetId) || !permits(actor, 'GET /users/:id')) return null;
  if (actor.id === targetId) return { kind: 'self', userId: actor.id };
  if (actor.role === 'SUPER_ADMIN') return { kind: 'platform-staff' };
  if (actor.role === 'HOSPITAL_ADMIN' && actor.hospitalId)
    return { kind: 'tenant-staff', hospitalId: actor.hospitalId };
  return null;
}

export function userSummary(user: UserSummary): UserSummary {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    hospitalId: user.hospitalId,
    role: user.role,
    active: user.active,
  };
}
