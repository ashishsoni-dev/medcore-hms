import { isAuthId } from '../auth/auth-secrets';

export type NotificationChannel = 'IN_APP' | 'EMAIL' | 'SMS';
type EventRule = {
  entity: string;
  channels: readonly NotificationChannel[];
};

/** Backend-only routing contracts from the PRD and Phase 3 roadmap.
 * No contact addresses, patient details, clinical values, or message text. */
const rules = {
  APPOINTMENT_CONFIRMED: {
    entity: 'Appointment',
    channels: ['EMAIL', 'SMS', 'IN_APP'],
  },
  APPOINTMENT_REMINDER_24H: {
    entity: 'Appointment',
    channels: ['EMAIL', 'SMS'],
  },
  APPOINTMENT_REMINDER_1H: {
    entity: 'Appointment',
    channels: ['EMAIL', 'SMS'],
  },
  LAB_REPORT_APPROVED: {
    entity: 'LabOrder',
    channels: ['EMAIL', 'IN_APP'],
  },
  PRESCRIPTION_READY: {
    entity: 'Prescription',
    channels: ['SMS', 'IN_APP'],
  },
  INVOICE_GENERATED: {
    entity: 'Invoice',
    channels: ['EMAIL', 'IN_APP'],
  },
  PAYMENT_RECEIVED: {
    entity: 'Payment',
    channels: ['EMAIL', 'SMS'],
  },
  LOW_STOCK: {
    entity: 'Medicine',
    channels: ['EMAIL', 'IN_APP'],
  },
  STOCK_EXPIRY_ALERT: {
    entity: 'MedicineBatch',
    channels: ['EMAIL', 'IN_APP'],
  },
  EMERGENCY_APPOINTMENT: {
    entity: 'Appointment',
    channels: ['SMS', 'IN_APP'],
  },
} as const satisfies Record<string, EventRule>;

export type NotificationEventType = keyof typeof rules;
export type NotificationEvent = {
  type: NotificationEventType;
  hospitalId: string;
  entityId: string;
  entityType: (typeof rules)[NotificationEventType]['entity'];
  channels: readonly NotificationChannel[];
};

/** Construct only from trusted, committed (or transactional outbox) domain state.
 * Recipient lookup, persistence and dispatch are separate; never accept a user
 * or tenant from an HTTP payload or send externally inside a domain transaction. */
export function notificationEvent(
  type: NotificationEventType,
  hospitalId: string,
  entityId: string,
): NotificationEvent {
  if (
    !Object.prototype.hasOwnProperty.call(rules, type) ||
    !isAuthId(hospitalId) ||
    !isAuthId(entityId)
  )
    throw new Error('Invalid notification event');
  const rule = rules[type];
  return Object.freeze({
    type,
    hospitalId,
    entityId,
    entityType: rule.entity,
    channels: Object.freeze([...rule.channels]),
  });
}
