import type { Role } from '@medcore/types';

export const roles = [
  'SUPER_ADMIN',
  'HOSPITAL_ADMIN',
  'DOCTOR',
  'NURSE',
  'RECEPTIONIST',
  'LAB_TECHNICIAN',
  'PHARMACIST',
  'ACCOUNTANT',
  'PATIENT',
] as const satisfies readonly Role[];

export const roleLabels: Record<Role, string> = {
  SUPER_ADMIN: 'Super Admin',
  HOSPITAL_ADMIN: 'Hospital Admin',
  DOCTOR: 'Doctor',
  NURSE: 'Nurse',
  RECEPTIONIST: 'Receptionist',
  LAB_TECHNICIAN: 'Lab Technician',
  PHARMACIST: 'Pharmacist',
  ACCOUNTANT: 'Accountant',
  PATIENT: 'Patient',
};

const pages = {
  dashboard: { href: '/dashboard', label: 'Dashboard', icon: 'dashboard' },
  hospitals: { href: '/hospitals', label: 'Hospitals', icon: 'hospital' },
  administration: {
    href: '/hospital-admin',
    label: 'Administration',
    icon: 'settings',
  },
  availability: {
    href: '/availability',
    label: 'Doctor Availability',
    icon: 'calendar',
  },
  patients: { href: '/patients', label: 'Patients', icon: 'patients' },
  appointments: {
    href: '/appointments',
    label: 'Appointments',
    icon: 'calendar',
  },
  records: {
    href: '/medical-records',
    label: 'EMR & Prescriptions',
    icon: 'records',
  },
  wards: { href: '/wards', label: 'Nursing & Wards', icon: 'bed' },
  laboratory: { href: '/laboratory', label: 'Laboratory', icon: 'lab' },
  pharmacy: { href: '/pharmacy', label: 'Pharmacy', icon: 'pill' },
  billing: { href: '/billing', label: 'Billing & Insurance', icon: 'billing' },
  analytics: {
    href: '/analytics',
    label: 'Reports & Analytics',
    icon: 'analytics',
  },
  portal: { href: '/portal', label: 'Patient Portal', icon: 'records' },
  notifications: {
    href: '/notifications',
    label: 'Notifications',
    icon: 'notifications',
  },
} as const;

type PageKey = keyof typeof pages;
export type NavigationItem = (typeof pages)[PageKey];

// One shared visual policy for every role and authenticated workspace.
export const sidebarAppearance = {
  container:
    'bg-linear-to-b from-[#064c51] to-[#095e61] text-sidebar-foreground',
  active: 'bg-[#c7f4ef] font-semibold text-[#094b4e]',
  hover: 'hover:bg-white/10',
  workspace: 'border-white/20 bg-white/10',
  secondaryText: 'text-teal-100',
} as const;

// Route-level display hints from docs/architecture.md and the endpoint matrix.
// A menu entry never authorizes a request. Server guards must enforce actual grants and scope.
const menus: Record<Role, readonly PageKey[]> = {
  SUPER_ADMIN: ['dashboard', 'hospitals', 'analytics', 'notifications'],
  HOSPITAL_ADMIN: [
    'dashboard',
    'administration',
    'availability',
    'patients',
    'appointments',
    'wards',
    'billing',
    'analytics',
    'notifications',
  ],
  DOCTOR: [
    'dashboard',
    'availability',
    'patients',
    'appointments',
    'records',
    'wards',
    'notifications',
  ],
  NURSE: ['dashboard', 'patients', 'records', 'wards', 'notifications'],
  RECEPTIONIST: [
    'dashboard',
    'patients',
    'appointments',
    'billing',
    'notifications',
  ],
  LAB_TECHNICIAN: ['dashboard', 'laboratory', 'notifications'],
  PHARMACIST: ['dashboard', 'pharmacy', 'notifications'],
  ACCOUNTANT: ['dashboard', 'billing', 'analytics', 'notifications'],
  PATIENT: ['dashboard', 'portal', 'notifications'],
};

export function navigationFor(role: Role): readonly NavigationItem[] {
  return menus[role].map((key) => pages[key]);
}

// Layout-only navigation. This allowlist is not an authorization mechanism.
export const previewWorkspacePaths = [
  '/dashboard',
  '/hospitals',
  '/hospital-admin',
  '/availability',
  '/patients',
  '/appointments',
  '/medical-records',
  '/wards',
  '/laboratory',
  '/pharmacy',
  '/billing',
  '/analytics',
  '/portal',
  '/notifications',
] as const;

export function previewNavigationHref(role: Role, href: string): string | null {
  return previewWorkspacePaths.some((path) => path === href) &&
    navigationFor(role).some((item) => item.href === href)
    ? `${href}?preview=${role}`
    : null;
}
