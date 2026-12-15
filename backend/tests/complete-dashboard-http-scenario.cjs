const assert = require('node:assert/strict');

async function completeDashboardScenario({ clients, request }) {
  const statuses = ['ORDERED','SAMPLE_COLLECTED','PROCESSING','PENDING_APPROVAL','APPROVED','REJECTED'];
  for (const client of [clients.doctor1, clients.doctor2]) {
    const { data: { core } } = await request(client, '/dashboard?core=true');
    assert.equal(core.role, 'DOCTOR');
    assert.equal(core.hospitalId, client.tenant);
    assert.deepEqual(Object.keys(core.labStatusCounts).sort(), [...statuses].sort());
    for (const status of statuses) {
      const page = await request(client, `/lab-orders?status=${status}&limit=1`);
      assert.equal(core.labStatusCounts[status], page.meta.total);
    }
    assert.ok(!('outstandingBalance' in core));
  }
  for (const client of [clients.patient1, clients.patient2, clients.foreignPatient]) {
    const { data: { core } } = await request(client, '/dashboard?core=true');
    assert.equal(core.role, 'PATIENT');
    assert.equal(core.patientId, client.patientId);
    assert.equal(core.hospitalId, client.tenant);
    const reports = await request(client, '/lab-orders?status=APPROVED&limit=1');
    assert.equal(core.approvedLabReports, reports.meta.total);
    const invoices = await request(client, '/invoices?limit=100');
    assert.equal(invoices.meta.total, invoices.data.length, 'Fixture invoices must fit in one page');
    const issued = invoices.data.filter(i => ['ISSUED','PARTIALLY_PAID','PAID'].includes(i.status));
    const total = issued.reduce((sum, invoice) => sum + BigInt(invoice.outstanding.replace('.', '')), 0n);
    assert.equal(core.issuedInvoices, issued.length);
    assert.equal(core.outstandingBalance, `${total / 100n}.${String(total % 100n).padStart(2,'0')}`);
    assert.ok(!('labStatusCounts' in core));
  }
  for (const client of [clients.reception, clients.foreign, clients.nurse, clients.foreignNurse]) {
    const { data: { core } } = await request(client, '/dashboard?core=true');
    assert.ok(!('labStatusCounts' in core) && !('outstandingBalance' in core) && !('approvedLabReports' in core));
  }
  console.log('PASS complete doctor lab status and patient approved reports, exact issued-invoice balances, role and tenant isolation');
}
module.exports = { completeDashboardScenario };
