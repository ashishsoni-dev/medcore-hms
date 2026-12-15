import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DoctorSchedule } from '@medcore/types';
import {
  expandSlots,
  SLOT_CACHE_SECONDS,
  type SlotQuery,
  type SlotWindow,
} from './slot-policy';

export interface SlotCache {
  get(key: string): Promise<string | null>;
  setEx(key: string, seconds: number, value: string): Promise<unknown>;
}
export function slotCacheKey(
  schedule: DoctorSchedule,
  query: SlotQuery,
): string {
  return `medcore:availability:v1:${schedule.hospitalId}:${schedule.doctorId}:${schedule.revision}:${query.from}:${query.to}`;
}
function signature(key: string, payload: string, secret: Buffer): Buffer {
  return createHmac('sha256', secret)
    .update('medcore:availability:v1\0')
    .update(key)
    .update('\0')
    .update(payload)
    .digest();
}
/** Cache only deterministic schedule-derived windows, never authorization, patient identity or occupancy. */
export async function cachedWindows(
  cache: SlotCache,
  secret: Buffer,
  schedule: DoctorSchedule,
  query: SlotQuery,
): Promise<SlotWindow[]> {
  const key = slotCacheKey(schedule, query);
  try {
    const value = await cache.get(key);
    if (value && value.length <= 400000 && /^[a-f0-9]{64}\./.test(value)) {
      const payload = value.slice(65);
      if (
        timingSafeEqual(
          Buffer.from(value.slice(0, 64), 'hex'),
          signature(key, payload, secret),
        )
      ) {
        const parsed: unknown = JSON.parse(payload);
        if (Array.isArray(parsed) && parsed.length <= 2016)
          return parsed as SlotWindow[];
      }
    }
  } catch {
    // Availability is an optimization only. Auth/rate-limit Redis remains fail-closed elsewhere.
  }
  const windows = expandSlots(schedule, query);
  const payload = JSON.stringify(windows);
  try {
    await cache.setEx(
      key,
      SLOT_CACHE_SECONDS,
      `${signature(key, payload, secret).toString('hex')}.${payload}`,
    );
  } catch {
    /* use the fresh authoritative schedule */
  }
  return windows;
}
