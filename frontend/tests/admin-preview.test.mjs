import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  adminPreviews,
  resolveAdminRole,
  resolveAdminState,
} from '../constants/admin-preview.ts';
import { previewNavigationHref, roles } from '../constants/navigation.ts';

test('administration previews fail closed outside development and reject wrong roles', () => {
  for (const [route, definition] of Object.entries(adminPreviews)) {
    assert.equal(
      resolveAdminRole('development', route, undefined),
      definition.role,
    );
    assert.equal(resolveAdminRole('production', route, definition.role), null);
    assert.equal(resolveAdminRole('test', route, definition.role), null);
    assert.equal(
      resolveAdminRole('development', route, [definition.role]),
      null,
    );
    for (const role of roles)
      assert.equal(
        resolveAdminRole('development', route, role),
        role === definition.role ? role : null,
      );
  }
});

test('preview sidebar links are limited to existing routes and the selected role', () => {
  for (const role of roles) {
    assert.equal(
      previewNavigationHref(role, '/dashboard'),
      `/dashboard?preview=${role}`,
    );
    assert.equal(
      previewNavigationHref(role, '/hospitals'),
      role === 'SUPER_ADMIN' ? '/hospitals?preview=SUPER_ADMIN' : null,
    );
    assert.equal(
      previewNavigationHref(role, '/hospital-admin'),
      role === 'HOSPITAL_ADMIN'
        ? '/hospital-admin?preview=HOSPITAL_ADMIN'
        : null,
    );
    assert.equal(
      previewNavigationHref(role, '/patients'),
      ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST'].includes(role)
        ? `/patients?preview=${role}`
        : null,
    );
    assert.equal(previewNavigationHref(role, 'https://example.invalid'), null);
  }
});

test('both administration layouts cover the roadmap sections with consistent row schemas', () => {
  assert.deepEqual(
    adminPreviews['/hospitals'].tabs.map((tab) => tab.id),
    ['directory', 'subscriptions', 'billing-history'],
  );
  assert.deepEqual(
    adminPreviews['/hospital-admin'].tabs.map((tab) => tab.id),
    ['profile', 'departments', 'staff', 'doctors', 'billing', 'activity'],
  );
  for (const definition of Object.values(adminPreviews))
    for (const tab of definition.tabs) {
      assert.equal(
        new Set(tab.rows.map((row) => row.id)).size,
        tab.rows.length,
      );
      assert.ok(
        tab.rows.every((row) => row.values.length === tab.columns.length),
      );
      if (tab.phase === 3) assert.equal(tab.create, undefined);
    }
});

test('filters, pagination, invalid input and record selection remain coherent', () => {
  const definition = adminPreviews['/hospital-admin'];
  const initial = resolveAdminState(definition, {});
  assert.equal(initial.tab.id, 'staff');
  assert.equal(initial.total, 8);
  assert.equal(initial.rows.length, 4);
  const second = resolveAdminState(definition, {
    page: '999',
    record: 'ST-1006',
  });
  assert.equal(second.page, 2);
  assert.equal(second.selected.id, 'ST-1006');
  const scoped = resolveAdminState(definition, {
    group: 'Doctor',
    status: 'Active',
    q: 'arjun',
  });
  assert.equal(scoped.total, 1);
  assert.equal(scoped.rows[0].id, 'ST-1001');
  assert.equal(
    resolveAdminState(definition, { record: 'H-02' }).selected,
    null,
  );
  assert.equal(
    resolveAdminState(definition, {
      page: '-1',
      tab: ['profile'],
      state: 'not-real',
    }).mode,
    'ready',
  );
  assert.equal(
    resolveAdminState(definition, { tab: 'profile', q: 'nonexistent' }).total,
    0,
  );
  assert.equal(resolveAdminState(definition, { state: 'error' }).mode, 'error');
});

test('live billing configuration reuses scoped fee-only directories and does not overwrite profile fields', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const admin = read('../components/administration/hospital-admin-live.tsx');
  assert.match(admin, /<DoctorDirectory key=\{`billing-doctors:\$\{hospitalId\}`}[^>]*feesOnly/);
  assert.match(admin, /<DepartmentDirectory key=\{`billing-departments:\$\{hospitalId\}`}[^>]*feesOnly/);
  assert.doesNotMatch(admin, /Billing configuration will be connected/);
  for (const name of ['doctor-directory', 'department-directory']) {
    const directory = read(`../components/administration/${name}.tsx`);
    assert.match(directory, /feesOnly && \(!row \|\| Object.keys\(input\).length !== 1 \|\| input.consultationFee === undefined\)/);
    assert.match(directory, /feesOnly && editor.row/);
    assert.match(directory, /!feesOnly && <ConfirmDialog/);
  }
  const editor = read('../components/administration/consultation-fee-editor.tsx');
  assert.match(editor, /departmentFee\(fee.trim\(\)\)/);
  assert.match(editor, /await onSave\(\{ consultationFee }\)/);
});

test('staff provisioning does not offer privileged roles or collect credentials', () => {
  const staff = adminPreviews['/hospital-admin'].tabs.find(
    (tab) => tab.id === 'staff',
  );
  const role = staff.create.fields.find(
    (field) => field.label === 'Staff role',
  );
  assert.deepEqual(role.options, [
    'Doctor',
    'Nurse',
    'Receptionist',
    'Lab Technician',
    'Pharmacist',
    'Accountant',
  ]);
  assert.ok(
    staff.create.fields.every((field) => !/password/i.test(field.label)),
  );
  const profile = adminPreviews['/hospital-admin'].tabs.find(
    (tab) => tab.id === 'profile',
  );
  assert.equal(profile.extra, undefined);
});

// Source regression for the live detail panel's React sibling identity.
test('hospital detail panels use separate hospital-specific React keys', () => {
  const source = readFileSync(
    new URL(
      '../components/administration/hospital-directory.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(
    source,
    /<HospitalAdministrators\s+key=\{`hospital-administrators:\$\{selected\.id\}`\}/,
  );
  assert.match(
    source,
    /<DepartmentDirectory\s+key=\{`hospital-departments:\$\{selected\.id\}`\}/,
  );
});

test('live staff panel uses a distinct hospital key and renders only role-authorized management controls', () => {
  const hospital = readFileSync(
    new URL(
      '../components/administration/hospital-directory.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  const admin = readFileSync(
    new URL(
      '../components/administration/hospital-admin-live.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  const staff = readFileSync(
    new URL(
      '../components/administration/staff-directory.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(
    hospital,
    /<StaffDirectory\s+key=\{`hospital-staff:\$\{selected\.id\}`\}/,
  );
  assert.match(admin, /staffView\s*===\s*'staff'\s*\?\s*\(?\s*<StaffDirectory/);
  assert.match(
    staff,
    /const canCreate\s*=\s*user\.role\s*===\s*'HOSPITAL_ADMIN'/,
  );
  assert.match(
    staff,
    /const canEdit\s*=\s*user\.role\s*===\s*'HOSPITAL_ADMIN'/,
  );
  assert.match(staff, /<DepartmentPicker\b/);
});

test('doctor profiles remain in the approved Staff & Doctors tab with distinct keys and role-bound actions', () => {
  const hospital = readFileSync(
    new URL(
      '../components/administration/hospital-directory.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  const admin = readFileSync(
    new URL(
      '../components/administration/hospital-admin-live.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  const doctors = readFileSync(
    new URL(
      '../components/administration/doctor-directory.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(
    hospital,
    /<DoctorDirectory\s+key=\{`hospital-doctors:\$\{selected\.id\}`\}/,
  );
  assert.match(admin, /<DoctorDirectory\s+key=\{`doctors:\$\{hospitalId\}`\}/);
  assert.match(admin, /Staff & Doctors/);
  assert.match(
    doctors,
    /const canCreate\s*=\s*user\.role\s*===\s*'HOSPITAL_ADMIN'/,
  );
  assert.match(
    doctors,
    /const canEdit\s*=\s*user\.role\s*===\s*'HOSPITAL_ADMIN'/,
  );
  assert.match(doctors, /<DoctorAccountPicker\b/);
  assert.match(doctors, /authClient\(\)\s*\.\s*staff\([\s\S]*?'DOCTOR',?\s*\)/);
});

test('live administrative activity uses distinct tenant keys, read-only display and pre-paint refresh clearing', () => {
  const hospital = readFileSync(
    new URL(
      '../components/administration/hospital-directory.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  const admin = readFileSync(
    new URL(
      '../components/administration/hospital-admin-live.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  const activity = readFileSync(
    new URL(
      '../components/administration/activity-history.tsx',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(
    hospital,
    /<ActivityHistory\s+key=\{`hospital-activity:\$\{selected\.id\}`\}/,
  );
  assert.match(admin, /<ActivityHistory\s+key=\{`activity:\$\{hospitalId\}`\}/);
  assert.match(
    activity,
    /useLayoutEffect\(\(\)\s*=>\s*\{[\s\S]*?setResult\(null\);[\s\S]*?directoryReads\s*\.\s*run\(/,
  );
  assert.match(activity, /authClient\(\)\s*\.\s*auditEntries\(/);
  assert.doesNotMatch(
    activity,
    /authClient\(\)\s*\.\s*(?:create|update|delete)/,
  );
  assert.match(activity, /timeZone:\s*'UTC'/);
});

test('subscription workspace uses the existing platform tabs, hospital-specific keys and read-only billing history', () => {
  const hospital=readFileSync(new URL('../components/administration/hospital-directory.tsx',import.meta.url),'utf8');
  const workspace=readFileSync(new URL('../components/administration/subscription-workspace.tsx',import.meta.url),'utf8');
  assert.match(hospital,/key=\{`hospital-subscriptions:\$\{subscriptionHospital\.id\}:\$\{tab\}`\}/);
  assert.match(hospital,/historyOnly=\{tab === 'billing'\}/);
  assert.match(workspace,/const canCreate = !historyOnly && canManageSubscriptions/);
  assert.match(workspace,/const canUpdate = !historyOnly && canManageSubscriptions/);
  assert.match(workspace,/useLayoutEffect\(\(\) => \{[\s\S]*?setResult\(null\);[\s\S]*?reads\.run/);
  assert.match(workspace,/authClient\(\)\.subscriptions\(user, hospital\.id, page\)/);
  assert.match(workspace,/authClient\(\)\.updateSubscription\(user, hospital\.id, row, next, true\)/);
  assert.match(workspace,/authClient\(\)\.createSubscription\(user, hospital\.id, input, true\)/);
});
