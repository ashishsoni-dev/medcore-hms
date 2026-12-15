'use client';

import type { Role } from '@medcore/types';
import { useSyncExternalStore } from 'react';
import {
  changeReadIds,
  defaultReadIds,
  notificationsFor,
  sanitizeReadIds,
} from '../constants/notification-preview';

// Only development-only synthetic IDs are stored. Never use this store for real users.
const listeners = new Set<() => void>();
const fallback = new Map<Role, string>();
const key = (role: Role) => `medcore:notification-preview:v1:${role}`;
const initial = (role: Role) => JSON.stringify(defaultReadIds(role));
function snapshot(role: Role): string {
  if (typeof window === 'undefined') return initial(role);
  const memory = fallback.get(role);
  if (memory !== undefined) return memory;
  try {
    const value = window.sessionStorage.getItem(key(role));
    if (value !== null)
      return JSON.stringify(sanitizeReadIds(role, JSON.parse(value)));
  } catch {
    /* Storage may be blocked; use tab-local memory instead. */
  }
  return initial(role);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function write(role: Role, ids: string[]) {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined')
    return;
  const value = JSON.stringify(sanitizeReadIds(role, ids));
  fallback.set(role, value);
  try {
    window.sessionStorage.setItem(key(role), value);
  } catch {
    /* Memory fallback. */
  }
  listeners.forEach((listener) => listener());
}
export function useNotificationPreview(role: Role) {
  const value = useSyncExternalStore(
    subscribe,
    () => snapshot(role),
    () => initial(role),
  );
  const readIds = sanitizeReadIds(role, JSON.parse(value));
  const read = new Set(readIds);
  const messages = notificationsFor(role);
  return {
    messages,
    readIds,
    read,
    unread: messages.length - read.size,
    mark: (id: string, isRead: boolean) =>
      write(role, changeReadIds(role, JSON.parse(snapshot(role)), id, isRead)),
    markAll: () =>
      write(
        role,
        messages.map((n) => n.id),
      ),
  };
}
