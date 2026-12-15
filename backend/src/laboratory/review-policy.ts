import type { LabReviewInput } from '@medcore/types';

/** A decision must target the revision actually reviewed, never a later revision. */
export function labReviewInput(raw: unknown): LabReviewInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return null;
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some(k => !['expectedRevision', 'approved', 'reason'].includes(k)) || typeof body.approved !== 'boolean' || typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 1 || body.expectedRevision > 2147483647) return null;
  let reason: string | undefined;
  if (body.reason !== undefined) {
    if (typeof body.reason !== 'string' || body.reason.length > 1000 || Array.from(body.reason).some(c => {
      const code = c.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff && c.length === 1);
    })) return null;
    reason = body.reason.trim();
    if (!reason) return null;
  }
  if (!body.approved && !reason) return null;
  return { expectedRevision: body.expectedRevision, approved: body.approved, ...(reason ? { reason } : {}) };
}
