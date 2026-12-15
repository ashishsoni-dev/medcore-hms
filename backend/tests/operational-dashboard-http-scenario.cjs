const assert = require('node:assert/strict');

async function operationalDashboardScenario({ db, clients, request }) {
  async function load(client) {
    const { data } = await request(client, '/dashboard?core=true');
    const core = data.core;
    assert.ok(core);
    assert.equal(core.role, client.role);
    assert.equal(core.hospitalId, client.tenant);
    assert.match(core.asOf, /^\d{4}-\d{2}-\d{2}T/);
    for (const group of Object.values(core.groups)) {
      assert.equal(group.rows.length, Math.min(group.total, 8));
      assert.equal(new Set(group.rows.map(r => r.id)).size, group.rows.length);
      for (const row of group.rows) {
        if (client.tenant) assert.equal(row.hospitalId, client.tenant);
        assert.deepEqual(Object.keys(row).sort(), ['amount','at','balance','capacity','detail','hospitalId','id','label','quantity','status'].sort());
      }
    }
    return core;
  }
  const platform = await load(clients.platform);
  const hospitals = await db.$queryRaw`SELECT status::text AS status,count(*)::int AS total FROM "Hospital" WHERE "createdAt"<=${platform.asOf}::timestamptz GROUP BY status`;
  assert.equal(platform.counts.registeredHospitals, hospitals.reduce((n,r) => n+r.total,0));
  for (const [status,key] of [['VERIFIED','verifiedHospitals'],['PENDING','pendingHospitals'],['SUSPENDED','suspendedHospitals']]) {
    assert.equal(platform.counts[key], hospitals.find(r => r.status === status)?.total ?? 0);
  }
  assert.equal(platform.groups.hospitals.total, platform.counts.registeredHospitals);
  assert.ok(platform.groups.hospitals.rows.every(r => r.id === r.hospitalId));
  assert.ok(!('patients' in platform.groups) && !('payments' in platform.groups));
  const admin = await load(clients.admin);
  assert.equal(admin.trend.length, 7);
  for (const day of admin.trend) {
    const [r] = await db.$queryRaw`SELECT count(*)::int AS total FROM "Appointment" WHERE "hospitalId"=${clients.admin.tenant}::uuid AND "deletedAt" IS NULL AND ("startsAt" AT TIME ZONE ${admin.timeZone}::text)::date=${day.date}::date`;
    assert.equal(day.count,r.total);
  }
  assert.equal(admin.trend[6].date,admin.today);
  assert.equal(admin.counts.appointmentsToday,admin.trend[6].count);
  const [beds] = await db.$queryRaw`SELECT count(*)::int AS capacity,(count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "BedAllocation" a WHERE a."hospitalId"=b."hospitalId" AND a."bedId"=b.id AND a."dischargedAt" IS NULL AND a."admittedAt"<=${admin.asOf}::timestamptz)))::int AS occupied FROM "Bed" b JOIN "Room" r ON r."hospitalId"=b."hospitalId" AND r.id=b."roomId" AND r.active JOIN "Ward" w ON w."hospitalId"=r."hospitalId" AND w.id=r."wardId" AND w.active WHERE b."hospitalId"=${clients.admin.tenant}::uuid AND b.active`;
  assert.equal(admin.counts.activeBeds,beds.capacity);
  assert.equal(admin.counts.occupiedBeds,beds.occupied);
  for (const client of [clients.lab, clients.foreignSeniorLab]) {
    const lab = await load(client);
    for (const [status,key] of [['ORDERED','ordered'],['SAMPLE_COLLECTED','sampleCollected'],['PROCESSING','processing'],['PENDING_APPROVAL','pendingApproval'],['APPROVED','approved'],['REJECTED','rejected']]) {
      const page = await request(client, `/lab-orders?status=${status}&limit=1`);
      assert.equal(lab.counts[key],page.meta.total);
    }
  }
  for (const client of [clients.pharmacist,clients.foreignPharmacist]) {
    const pharmacy = await load(client);
    const queue = await request(client,'/prescriptions?pharmacyView=queue&limit=1');
    const lowStock = await request(client,'/medicines?lowStock=true&limit=1');
    assert.equal(pharmacy.groups.queue.total,queue.meta.total);
    assert.equal(pharmacy.groups.lowStock.total,lowStock.meta.total);
    if (client === clients.pharmacist) assert.equal(admin.groups.lowStock.total,lowStock.meta.total);
  }
  for (const client of [clients.accountant,clients.foreignAccountant]) {
    const finance = await load(client);
    const [ledger] = await db.$queryRaw`SELECT count(*)::int AS total,(count(*) FILTER (WHERE p."reconciledAt" IS NULL))::int AS unreconciled,coalesce(sum(p.amount) FILTER (WHERE p.method='CASH' AND (p."confirmedAt" AT TIME ZONE ${finance.timeZone}::text)::date=${finance.today}::date),0)::numeric(24,2)::text AS cash,coalesce(sum(p.amount) FILTER (WHERE p.method<>'CASH' AND p."idempotencyKey" LIKE 'online:demo:v1:%' AND (p."confirmedAt" AT TIME ZONE ${finance.timeZone}::text)::date=${finance.today}::date),0)::numeric(24,2)::text AS simulated,coalesce(sum(p.amount) FILTER (WHERE p.method<>'CASH' AND p."idempotencyKey" NOT LIKE 'online:demo:v1:%' AND (p."confirmedAt" AT TIME ZONE ${finance.timeZone}::text)::date=${finance.today}::date),0)::numeric(24,2)::text AS provider FROM "Payment" p JOIN "Invoice" i ON i."hospitalId"=p."hospitalId" AND i.id=p."invoiceId" WHERE p."hospitalId"=${client.tenant}::uuid AND p.status='SUCCEEDED' AND p."confirmedAt"<=${finance.asOf}::timestamptz AND i."issuedAt"<=${finance.asOf}::timestamptz AND i.status IN ('ISSUED','PARTIALLY_PAID','PAID') AND i.currency='INR'`;
    assert.equal(finance.groups.payments.total,ledger.total);
    assert.equal(finance.counts.unreconciledPayments,ledger.unreconciled);
    assert.equal(finance.amounts.cashToday,ledger.cash);
    assert.equal(finance.amounts.simulatedToday,ledger.simulated);
    assert.equal(finance.amounts.providerTestToday,ledger.provider);
    if (client === clients.accountant && finance.today === admin.today) {
      for (const key of ['cashToday','simulatedToday','providerTestToday']) assert.equal(finance.amounts[key],admin.amounts[key]);
    }
  }
  console.log('PASS five live operational dashboards, bounded scope, seven-day activity, ward occupancy, lab and pharmacy directories, separated confirmed payment totals');
}
module.exports = { operationalDashboardScenario };
