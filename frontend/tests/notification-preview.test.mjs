import assert from 'node:assert/strict';
import test from 'node:test';
import { roles, previewNavigationHref } from '../constants/navigation.ts';
import {
  notificationsFor,
  resolveNotificationRole,
  notificationHref,
  defaultReadIds,
  sanitizeReadIds,
  changeReadIds,
  buildNotificationView,
} from '../constants/notification-preview.ts';
import { buildPortalState, portalRows } from '../constants/portal-preview.ts';
import {
  buildClinicalState,
  demoDate,
  scopedVisits,
  patientUpcoming,
  demoPatients,
} from '../constants/clinical-preview.ts';
import { buildCareState, ownPrescriptions } from '../constants/care-preview.ts';
import {
  buildServiceState,
  ownLabReports,
  expiryAlerts,
  activeLabOrders,
} from '../constants/service-preview.ts';
import {
  buildBillingState,
  ownInvoices,
  recordedPayments,
  reconciliationQueue,
  pendingClaims,
} from '../constants/billing-preview.ts';
import {
  adminPreviews,
  resolveAdminState,
} from '../constants/admin-preview.ts';

const messages = roles.flatMap((role) => notificationsFor(role));

test('all nine inbox roles resolve in development only; unknown and duplicate inputs fail closed', () => {
  for (const role of roles) {
    assert.equal(resolveNotificationRole('development', role), role);
    assert.equal(
      previewNavigationHref(role, '/notifications'),
      `/notifications?preview=${role}`,
    );
    for (const env of [undefined, 'test', 'production'])
      assert.equal(resolveNotificationRole(env, role), null);
    assert.equal(resolveNotificationRole('development', [role]), null);
  }
  for (const role of ['constructor', '__proto__', '', null, 'INVALID'])
    assert.equal(resolveNotificationRole('development', role), null);
  assert.equal(resolveNotificationRole('development', undefined), 'PATIENT');
});
test('notification IDs are unique, role-bound and deterministic, with no fabricated delivery timestamps', () => {
  assert.equal(new Set(messages.map((n) => n.id)).size, messages.length);
  for (const role of roles) {
    const list = notificationsFor(role);
    assert.ok(list.length > 0);
    assert.deepEqual(list, notificationsFor(role));
    for (const n of list) {
      assert.ok(n.id.startsWith(`${role}:`));
      assert.ok(n.date <= demoDate);
      assert.ok(['Snapshot', 'Source record'].includes(n.dateKind));
      assert.ok(n.title && n.description && n.category);
      assert.ok(
        !/sent successfully|delivered successfully/i.test(
          `${n.title} ${n.description}`,
        ),
      );
    }
    for (const n of messages.filter((n) => !n.id.startsWith(`${role}:`)))
      assert.equal(notificationHref(role, n.id), null);
  }
});
test('every linked notification resolves to a real authorized workspace or scoped record', () => {
  for (const role of roles)
    for (const n of notificationsFor(role)) {
      const href = notificationHref(role, n.id);
      if (!n.target) {
        assert.equal(href, null);
        continue;
      }
      assert.ok(href, n.id);
      const url = new URL(href, 'http://localhost:3000');
      const query = Object.fromEntries(url.searchParams);
      const target = n.target;
      assert.equal(query.preview, role);
      assert.equal(url.pathname, target.path);
      assert.ok(previewNavigationHref(role, url.pathname));
      switch (url.pathname) {
        case '/portal':
          assert.equal(
            buildPortalState(role, query).selected?.id,
            target.record,
            n.id,
          );
          break;
        case '/appointments':
        case '/patients':
          assert.equal(
            buildClinicalState(url.pathname, role, query).selected?.id,
            target.record,
            n.id,
          );
          break;
        case '/medical-records':
          assert.equal(
            buildCareState(url.pathname, role, query).recordId,
            target.record,
            n.id,
          );
          break;
        case '/wards': {
          const state = buildCareState(url.pathname, role, query);
          assert.equal(state.tab.id, target.tab, n.id);
          if (target.item) assert.equal(state.selected?.id, target.item, n.id);
          break;
        }
        case '/laboratory':
        case '/pharmacy':
          assert.equal(
            buildServiceState(url.pathname, role, query).selected?.id,
            target.item,
            n.id,
          );
          break;
        case '/billing':
          assert.equal(
            buildBillingState(role, query).selected?.id,
            target.item,
            n.id,
          );
          break;
        case '/hospitals':
        case '/hospital-admin':
          assert.equal(
            resolveAdminState(adminPreviews[url.pathname], query).selected?.id,
            target.record,
            n.id,
          );
          break;
        default:
          assert.fail(`Unexpected link: ${href}`);
      }
      assert.ok(
        !url.searchParams.has('review'),
        'No senior permissions granted by notification link',
      );
    }
});
test('patient alerts contain only own appointments, approved reports, released prescriptions and issued billing', () => {
  const expected = [
    ...patientUpcoming,
    ...ownLabReports,
    ...ownPrescriptions,
    ...ownInvoices,
    ...recordedPayments.filter((p) =>
      ownInvoices.some((i) => i.id === p.invoice),
    ),
  ]
    .map((r) => `PATIENT:${r.id}`)
    .sort();
  const list = notificationsFor('PATIENT');
  assert.deepEqual(list.map((n) => n.id).sort(), expected);
  for (const p of demoPatients.filter((p) => p.id !== 'DEMO-P-001')) {
    assert.ok(!JSON.stringify(list).includes(p.name));
    assert.ok(!JSON.stringify(list).includes(p.id));
    assert.ok(!JSON.stringify(list).includes(p.email));
  }
  const activity = portalRows('notifications');
  assert.deepEqual(
    activity.map((n) => n.id),
    list.map((n) => n.id),
  );
  for (const row of activity)
    assert.equal(
      buildPortalState('PATIENT', {
        tab: row.target.tab,
        record: row.target.record,
      }).selected?.id,
      row.target.record,
    );
});
test('staff messages reconcile to the underlying scoped queues without leaking unrelated records', () => {
  const list = (role) => notificationsFor(role);
  const ids = (role, category) =>
    list(role)
      .filter((n) => n.category === category)
      .map((n) => n.id.split(':')[1])
      .sort();
  assert.deepEqual(
    ids('DOCTOR', 'Appointments'),
    scopedVisits('DOCTOR')
      .filter(
        (v) =>
          v.date >= demoDate && ['Pending', 'Confirmed'].includes(v.status),
      )
      .map((v) => v.id)
      .sort(),
  );
  assert.deepEqual(
    ids('LAB_TECHNICIAN', 'Laboratory'),
    activeLabOrders.map((o) => o.id).sort(),
  );
  assert.deepEqual(
    ids('ACCOUNTANT', 'Billing'),
    [...reconciliationQueue, ...pendingClaims].map((r) => r.id).sort(),
  );
  assert.ok(
    expiryAlerts.every((b) =>
      list('PHARMACIST').some((n) => n.id === `PHARMACIST:${b.id}`),
    ),
  );
  assert.ok(list('SUPER_ADMIN').every((n) => n.category === 'Administration'));
  assert.ok(
    list('HOSPITAL_ADMIN').every(
      (n) => !n.target || n.target.path !== '/pharmacy',
    ),
  );
});
test('read and unread transitions, bulk marks and invalid stored IDs remain role-scoped and non-mutating', () => {
  for (const role of roles) {
    const all = notificationsFor(role),
      initial = defaultReadIds(role);
    const first = all[0];
    const read = changeReadIds(role, initial, first.id, true);
    assert.ok(read.includes(first.id));
    const unread = changeReadIds(role, read, first.id, false);
    assert.ok(!unread.includes(first.id));
    assert.deepEqual(
      changeReadIds(role, initial, 'OTHER:untrusted', true),
      initial,
    );
    assert.deepEqual(
      sanitizeReadIds(role, [first.id, first.id, 'OTHER:untrusted', 42, null]),
      [first.id],
    );
    assert.deepEqual(sanitizeReadIds(role, 'bad'), initial);
    assert.equal(
      buildNotificationView(
        role,
        {},
        all.map((n) => n.id),
      ).unread,
      0,
    );
    assert.equal(
      buildNotificationView(
        role,
        { filter: 'unread' },
        all.map((n) => n.id),
      ).count,
      0,
    );
    assert.deepEqual(notificationsFor(role), all);
  }
});
test('all roles, filters, categories, pagination and simulated states reconcile', () => {
  for (const role of roles) {
    const all = notificationsFor(role),
      read = defaultReadIds(role);
    for (const filter of ['all', 'unread', 'read'])
      for (const category of ['', ...new Set(all.map((n) => n.category))]) {
        const expected = all.filter(
          (n) =>
            (!category || n.category === category) &&
            (filter === 'all' ||
              (filter === 'read' ? read.includes(n.id) : !read.includes(n.id))),
        );
        const first = buildNotificationView(role, { filter, category }, read);
        const rows = [];
        for (let page = 1; page <= first.pageCount; page++)
          rows.push(
            ...buildNotificationView(
              role,
              { filter, category, page: String(page) },
              read,
            ).rows,
          );
        assert.deepEqual(rows, expected);
        assert.equal(first.count, expected.length);
        assert.equal(first.read + first.unread, first.all);
      }
    assert.equal(
      buildNotificationView(role, { q: '__missing__' }, read).count,
      0,
    );
    assert.equal(
      buildNotificationView(
        role,
        { filter: ['read'], category: ['Clinical'], page: '-1' },
        read,
      ).page,
      1,
    );
    for (const mode of ['empty', 'loading', 'error'])
      assert.equal(
        buildNotificationView(role, { state: mode }, read).mode,
        mode,
      );
  }
});
