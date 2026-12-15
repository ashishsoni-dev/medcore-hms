export const notificationSubject = 'MedCore HMS notification';
export const notificationText = 'MedCore HMS: An update is available in your account. Sign in to review it.';
export const reminderText = 'MedCore HMS: Your appointment is approaching. Sign in to check the current booking.';
export const receiptSubject = 'MedCore HMS payment receipt';
export const receiptSms = 'MedCore HMS: Your payment has been confirmed. Sign in to view your receipt.';

/** A receipt email includes only the immutable financial confirmation, not
 * the patient name, clinical services, contact fields, provider keys or PDF.
 * The complete receipt remains downloadable through authenticated billing. */
export function receiptText(invoiceNumber: unknown, amount: unknown, method: unknown, confirmedAt: unknown): string | null {
  if (typeof invoiceNumber !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(invoiceNumber)
    || typeof amount !== 'string' || !/^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(amount) || amount === '0.00'
    || (method !== 'CASH' && method !== 'STRIPE' && method !== 'RAZORPAY')
    || typeof confirmedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(confirmedAt)) return null;
  const date = new Date(confirmedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== confirmedAt) return null;
  return `MedCore HMS payment receipt\nInvoice: ${invoiceNumber}\nConfirmed amount: INR ${amount}\nMethod: ${method}\nConfirmed at (UTC): ${confirmedAt}\nSign in to view or download the full receipt.`;
}

/** Defense in depth: allow only generated message templates at the transport
 * boundary. Do not send arbitrary stored message content or extra fields. */
export function validDeliveryText(channel: 'EMAIL' | 'SMS', subject: unknown, text: unknown): boolean {
  if (subject === notificationSubject && (text === notificationText || text === reminderText)) return true;
  if (subject !== receiptSubject || typeof text !== 'string' || text.length > 512) return false;
  if (channel === 'SMS') return text === receiptSms;
  const fields = /^MedCore HMS payment receipt\nInvoice: ([A-Za-z0-9_-]{1,64})\nConfirmed amount: INR (\d{1,12}\.\d{2})\nMethod: (CASH|STRIPE|RAZORPAY)\nConfirmed at \(UTC\): (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\nSign in to view or download the full receipt\.$/.exec(text);
  return !!fields && receiptText(fields[1], fields[2], fields[3], fields[4]) === text;
}
