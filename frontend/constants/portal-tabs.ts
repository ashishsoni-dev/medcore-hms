export const portalTabs = [
  { id: 'overview', label: 'My health' },
  { id: 'appointments', label: 'Appointments' },
  { id: 'records', label: 'Medical records' },
  { id: 'prescriptions', label: 'Prescriptions' },
  { id: 'reports', label: 'Lab reports' },
  { id: 'billing', label: 'Invoices & payments' },
  { id: 'insurance', label: 'Insurance' },
  { id: 'profile', label: 'My profile' },
  { id: 'notifications', label: 'Notifications' },
] as const;
export type PortalTab = (typeof portalTabs)[number]['id'];
