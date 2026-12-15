/** Server-only demonstration mode. A simulated delivery never calls a provider. */
export const demoDeliveryPrefix = 'medcore-demo-v1-';
export function notificationDemoMode(mode: 'development' | 'production', value: string | undefined, external: boolean): boolean {
  if ((mode !== 'development' && mode !== 'production') || (value !== undefined && value !== 'true' && value !== 'false')) throw new Error('Invalid demo notification mode');
  const enabled = value === 'true' || (value === undefined && mode === 'development' && !external);
  if (enabled && external) throw new Error('Demo and external notification delivery cannot coexist');
  return enabled;
}

/** Explicit hybrid demo: real approved Brevo email, simulated fictional email
 * and SMS. Never reinterpret a failed real send as a simulation. */
export function brevoDemoFallback(mode: 'development' | 'production', value: string | undefined, email: string | undefined, sms: string | undefined, simulate: boolean): boolean {
  if (value === undefined || value === 'false') return false;
  if (value !== 'true' || mode !== 'production' || email !== 'brevo' || (sms ?? 'offline') !== 'offline' || simulate)
    throw new Error('Invalid Brevo demonstration fallback configuration');
  return true;
}
