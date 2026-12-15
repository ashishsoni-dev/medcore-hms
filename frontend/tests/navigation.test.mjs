import assert from 'node:assert/strict';
import test from 'node:test';
import {
  navigationFor,
  roleLabels,
  roles,
  sidebarAppearance,
} from '../constants/navigation.ts';

const expectedRoutes = {
  SUPER_ADMIN: ['/dashboard', '/hospitals', '/analytics', '/notifications'],
  HOSPITAL_ADMIN: [
    '/dashboard',
    '/hospital-admin',
    '/availability',
    '/patients',
    '/appointments',
    '/wards',
    '/billing',
    '/analytics',
    '/notifications',
  ],
  DOCTOR: [
    '/dashboard',
    '/availability',
    '/patients',
    '/appointments',
    '/medical-records',
    '/wards',
    '/notifications',
  ],
  NURSE: [
    '/dashboard',
    '/patients',
    '/medical-records',
    '/wards',
    '/notifications',
  ],
  RECEPTIONIST: [
    '/dashboard',
    '/patients',
    '/appointments',
    '/billing',
    '/notifications',
  ],
  LAB_TECHNICIAN: ['/dashboard', '/laboratory', '/notifications'],
  PHARMACIST: ['/dashboard', '/pharmacy', '/notifications'],
  ACCOUNTANT: ['/dashboard', '/billing', '/analytics', '/notifications'],
  PATIENT: ['/dashboard', '/portal', '/notifications'],
};

test('all nine roles have distinct, explicit route menus', () => {
  assert.equal(roles.length, 9);
  for (const role of roles) {
    const items = navigationFor(role);
    const actual = items.map((item) => item.href);
    assert.deepEqual(actual, expectedRoutes[role], role);
    assert.equal(new Set(actual).size, actual.length);
    assert.ok(roleLabels[role]);
  }
});

test('the shared sidebar appearance matches the approved universal Doctor theme', () => {
  assert.deepEqual(sidebarAppearance, {
    container:
      'bg-linear-to-b from-[#064c51] to-[#095e61] text-sidebar-foreground',
    active: 'bg-[#c7f4ef] font-semibold text-[#094b4e]',
    hover: 'hover:bg-white/10',
    workspace: 'border-white/20 bg-white/10',
    secondaryText: 'text-teal-100',
  });
});

test('role menus do not expose unrelated privileged workspaces', () => {
  for (const role of roles) {
    const paths = navigationFor(role).map((item) => item.href);
    if (role !== 'SUPER_ADMIN') assert.ok(!paths.includes('/hospitals'));
    if (role !== 'HOSPITAL_ADMIN')
      assert.ok(!paths.includes('/hospital-admin'));
    if (role !== 'PATIENT') assert.ok(!paths.includes('/portal'));
  }
  assert.ok(
    !navigationFor('RECEPTIONIST').some(
      (item) => item.href === '/medical-records',
    ),
  );
});
