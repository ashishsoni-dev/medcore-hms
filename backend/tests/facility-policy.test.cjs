const { test } = require('./unit-runner.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  facilityInput,
  facilityQuery,
  facilityScope,
} = require('../dist/wards/facility-policy.js');
const {
  listFacilities,
  createFacility,
  updateFacility,
} = require('../dist/wards/facility-service.js');
const { ROLES, roleGrants } = require('../dist/auth/role-grants.js');
const hospitalId = randomUUID(),
  wardId = randomUUID(),
  roomId = randomUUID(),
  nurseId = randomUUID(),
  uid = randomUUID();
const actor = (role) => ({
  id: uid,
  hospitalId: role === 'SUPER_ADMIN' ? null : hospitalId,
  role,
  active: true,
  emailVerified: true,
  permissions: roleGrants(role, false),
  ...(role === 'DOCTOR' ? { doctorId: randomUUID() } : {}),
});
const admin = actor('HOSPITAL_ADMIN'),
  ctx = { ip: '127.0.0.1', requestId: randomUUID() };
const ward = {
  id: wardId,
  hospitalId,
  kind: 'WARD',
  name: 'Fictional Ward',
  active: true,
  parentId: null,
  wardId,
  chargePerDay: null,
  activeBeds: 0,
  occupiedBeds: 0,
  nurses: [],
};
const room = {
  ...ward,
  id: roomId,
  kind: 'ROOM',
  name: 'Fictional Room',
  parentId: wardId,
  chargePerDay: '500.00',
};
const page = (items) => [{ total: items.length, items }];
function fake(answers = []) {
  const calls = [];
  return {
    calls,
    tx: {
      $queryRaw: async (parts, ...params) => {
        calls.push({ kind: 'query', sql: parts.join('?'), params });
        assert.ok(answers.length, 'Unexpected query');
        const next = answers.shift();
        return typeof next === 'function' ? next(params) : next;
      },
      $executeRaw: async (parts, ...params) => {
        calls.push({ kind: 'execute', sql: parts.join('?'), params });
        return 1;
      },
    },
  };
}
test('facility inputs are kind-specific, exact decimals, immutable parents and separate nurse assignment actions', () => {
  assert.deepEqual(facilityInput('WARD', { name: ' Ward A ' }, false), {
    name: 'Ward A',
  });
  assert.deepEqual(
    facilityInput(
      'ROOM',
      { name: 'Room A', parentId: wardId, chargePerDay: '250.5' },
      false,
    ),
    { name: 'Room A', parentId: wardId, chargePerDay: '250.50' },
  );
  assert.deepEqual(facilityInput('WARD', { addNurseId: nurseId }, true), {
    addNurseId: nurseId,
  });
  for (const [kind, raw, edit] of [
    ['WARD', { name: 'W', hospitalId }, false],
    ['WARD', { name: 'W', active: true }, false],
    ['ROOM', { name: 'R', parentId: wardId }, false],
    ['ROOM', { name: 'R', parentId: wardId, chargePerDay: 10 }, false],
    ['BED', { name: 'B', parentId: roomId, chargePerDay: '1' }, false],
    ['BED', { parentId: roomId }, true],
    ['WARD', { addNurseId: nurseId, removeNurseId: uid }, true],
    ['WARD', { addNurseId: nurseId, name: 'W' }, true],
    ['WARD', { name: 'bad\u0000' }, false],
    ['ROOM', { active: 'false' }, true],
  ])
    assert.equal(facilityInput(kind, raw, edit), null);
});
test('facility query uses approved parent filters and bounded literal search', () => {
  assert.deepEqual(
    facilityQuery('ROOM', { wardId, page: '2', limit: '20', search: ' 10% ' }),
    { parentId: wardId, page: 2, limit: 20, search: '10%' },
  );
  assert.equal(facilityQuery('BED', { wardId }), null);
  assert.equal(facilityQuery('ROOM', { wardId: null }), null);
  assert.equal(facilityQuery('WARD', { hospitalId }), null);
  assert.equal(facilityQuery('WARD', { page: ['1', '2'] }), null);
  assert.equal(facilityQuery('WARD', { limit: '101' }), null);
});
test('all nine roles have explicit facility grants; doctor requires live profile and only hospital admin mutates', () => {
  for (const role of ROLES)
    for (const kind of ['WARD', 'ROOM', 'BED']) {
      const a = actor(role);
      assert.equal(
        facilityScope(a, kind, 'read'),
        ['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE'].includes(role),
      );
      assert.equal(facilityScope(a, kind, 'create'), role === 'HOSPITAL_ADMIN');
      assert.equal(facilityScope(a, kind, 'edit'), role === 'HOSPITAL_ADMIN');
    }
  assert.equal(
    facilityScope({ ...actor('DOCTOR'), doctorId: undefined }, 'WARD', 'read'),
    false,
  );
  assert.equal(
    facilityScope({ ...admin, active: false }, 'BED', 'read'),
    false,
  );
});
test('directory SQL binds tenant and actor, current care and ward scope before aggregation and pagination', async () => {
  const f = fake([page([room])]);
  const result = await listFacilities(
    f.tx,
    actor('NURSE'),
    'ROOM',
    facilityQuery('ROOM', { wardId }),
  );
  assert.deepEqual(result.data, [room]);
  assert.equal(result.meta.total, 1);
  const { sql, params } = f.calls[0];
  assert.match(sql, /WardNurseAssignment/);
  assert.match(sql, /PatientCareAssignment/);
  assert.match(sql, /"dischargedAt" IS NULL/);
  assert.match(sql, /"hospitalId"=\?::uuid/);
  assert.match(sql, /OFFSET \? LIMIT \?/);
  assert.ok(
    params.includes(hospitalId) &&
      params.includes(uid) &&
      params.includes(wardId),
  );
  assert.doesNotMatch(sql, /patientName|patientNumber|"email"|"phone"/);
  const denied = fake();
  await assert.rejects(
    listFacilities(
      denied.tx,
      actor('PATIENT'),
      'WARD',
      facilityQuery('WARD', {}),
    ),
    (e) => e.status === 404,
  );
  assert.equal(denied.calls.length, 0);
});
test('create serializes hierarchy, rejects missing and inactive parent, audits same transaction', async () => {
  const f = fake([
    [{ locked: 1 }],
    [{ active: true }],
    [{ used: false }],
    page([room]),
  ]);
  assert.equal(
    (
      await createFacility(
        f.tx,
        admin,
        'ROOM',
        { name: room.name, parentId: wardId, chargePerDay: '500.00' },
        ctx,
      )
    ).id,
    roomId,
  );
  assert.match(f.calls[0].sql, /pg_advisory_xact_lock/);
  assert.ok(
    f.calls.some(
      (c) =>
        c.kind === 'execute' &&
        c.sql.includes('INSERT INTO "Room"') &&
        c.params.includes('500.00'),
    ),
  );
  assert.ok(f.calls.some((c) => c.params.includes('ROOM_CREATED')));
  for (const rows of [[], [{ active: false }]]) {
    const g = fake([[{ locked: 1 }], rows]);
    await assert.rejects(
      createFacility(
        g.tx,
        admin,
        'ROOM',
        { name: 'R', parentId: wardId, chargePerDay: '1.00' },
        ctx,
      ),
    );
    assert.equal(g.calls.filter((c) => c.kind === 'execute').length, 0);
  }
  const dupe = fake([[{ locked: 1 }], [{ used: true }]]);
  await assert.rejects(
    createFacility(dupe.tx, admin, 'WARD', { name: 'W' }, ctx),
    (e) => e.code === 'FACILITY_NAME_EXISTS',
  );
  assert.equal(dupe.calls.filter((c) => c.kind === 'execute').length, 0);
});
test('deactivation protects children and open allocations, reactivation requires active parent, no-op does not write', async () => {
  const blocked = fake([[{ locked: 1 }], page([room]), [{ used: true }]]);
  await assert.rejects(
    updateFacility(blocked.tx, admin, 'ROOM', roomId, { active: false }, ctx),
    (e) => e.code === 'FACILITY_IN_USE',
  );
  assert.equal(blocked.calls.filter((c) => c.kind === 'execute').length, 0);
  assert.match(blocked.calls.at(-1).sql, /BedAllocation/);
  const inactive = fake([
    [{ locked: 1 }],
    page([{ ...room, active: false }]),
    [{ active: false }],
  ]);
  await assert.rejects(
    updateFacility(inactive.tx, admin, 'ROOM', roomId, { active: true }, ctx),
    (e) => e.code === 'FACILITY_PARENT_INACTIVE',
  );
  const no = fake([[{ locked: 1 }], page([room])]);
  assert.deepEqual(
    await updateFacility(
      no.tx,
      admin,
      'ROOM',
      roomId,
      { name: room.name },
      ctx,
    ),
    room,
  );
  assert.equal(no.calls.filter((c) => c.kind === 'execute').length, 0);
  const yes = fake([
    [{ locked: 1 }],
    page([room]),
    [{ used: false }],
    page([{ ...room, active: false }]),
  ]);
  assert.equal(
    (
      await updateFacility(
        yes.tx,
        admin,
        'ROOM',
        roomId,
        { active: false },
        ctx,
      )
    ).active,
    false,
  );
  assert.ok(yes.calls.some((c) => c.params.includes('ROOM_DEACTIVATED')));
});
test('nurse assignment validates active tenant nurse, adds/removes separately and audits safe identities', async () => {
  const assigned = {
    ...ward,
    nurses: [{ id: nurseId, name: 'Fictional Nurse', active: true }],
  };
  const f = fake([
    [{ locked: 1 }],
    page([ward]),
    [{ locked: 1 }],
    [{ id: nurseId }],
    page([assigned]),
  ]);
  assert.deepEqual(
    await updateFacility(
      f.tx,
      admin,
      'WARD',
      wardId,
      { addNurseId: nurseId },
      ctx,
    ),
    assigned,
  );
  assert.match(f.calls[2].sql, /94672778/);
  assert.match(f.calls[3].sql, /"roleCode"='NURSE'/);
  assert.ok(f.calls[3].params.includes(hospitalId));
  assert.ok(f.calls.some((c) => c.params.includes('WARD_NURSE_ASSIGNED')));
  const absent = fake([[{ locked: 1 }], page([ward]), [{ locked: 1 }], []]);
  await assert.rejects(
    updateFacility(
      absent.tx,
      admin,
      'WARD',
      wardId,
      { addNurseId: nurseId },
      ctx,
    ),
    (e) => e.status === 404,
  );
  assert.equal(absent.calls.filter((c) => c.kind === 'execute').length, 0);
  const remove = fake([
    [{ locked: 1 }],
    page([assigned]),
    [{ locked: 1 }],
    page([ward]),
  ]);
  assert.deepEqual(
    await updateFacility(
      remove.tx,
      admin,
      'WARD',
      wardId,
      { removeNurseId: nurseId },
      ctx,
    ),
    ward,
  );
  assert.ok(
    remove.calls.some(
      (c) =>
        c.sql.includes('DELETE FROM "WardNurseAssignment"') &&
        c.params.includes(nurseId),
    ),
  );
});
