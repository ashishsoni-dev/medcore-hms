/** Server-only demonstration mode. A simulated delivery never calls a provider. */
export const demoDeliveryPrefix = 'medcore-demo-v1-';
export function notificationDemoMode(mode: 'development' | 'production', value: string | undefined, external: boolean): boolean {
  if ((mode !== 'development' && mode !== 'production') || (value !== undefined && value !== 'true' && value !== 'false')) throw new Error('Invalid demo notification mode');
  const enabled = value === 'true' || (value === undefined && mode === 'development' && !external);
  if (enabled && external) throw new Error('Demo and external notification delivery cannot coexist');
  return enabled;
}
