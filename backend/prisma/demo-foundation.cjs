// Fictional seed plan. Disposable verification by default; explicit Windows local CLI for permanent initialization.
// No hard-coded passwords, provider calls, destructive updates, or existing data changes.
const { createHash, randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');

const ROLES = Object.freeze(['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'LAB_TECHNICIAN', 'PHARMACIST', 'ACCOUNTANT', 'PATIENT']);
const TABLES = Object.freeze(['Hospital', 'Address', 'Department', 'User', 'HospitalMembership', 'StaffDepartment', 'Attachment', 'Doctor', 'DoctorDepartment', 'DoctorAvailability', 'Patient', 'PatientAccount', 'Ward', 'Room', 'Bed', 'WardNurseAssignment', 'Medicine', 'MedicineBatch', 'LabTest', 'LabReferenceRange', 'AppointmentSlot', 'Appointment', 'MedicalRecord', 'ClinicalNote', 'PatientCareAssignment', 'BedAllocation', 'Prescription', 'PrescriptionItem', 'Dispense', 'DispenseItem', 'StockMovement', 'LabOrder', 'LabOrderTest', 'LabResult', 'LabApproval', 'Invoice', 'InvoiceItem', 'Payment', 'InsuranceClaim', 'Notification', 'NotificationDelivery']);
const ENCRYPTED_COLUMNS = Object.freeze({ ClinicalNote: 'noteCiphertext', PrescriptionItem: 'instructionsCiphertext', LabResult: 'valueCiphertext', LabApproval: 'reasonCiphertext', InsuranceClaim: 'policyNumberCiphertext' });
function demoId(label) {
  const h = createHash('sha256').update('medcore-local-demo-v1:' + label).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function localDay(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function dayOffset(day, offset) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
// Match the publisher's deterministic event identifier, so later retries do not duplicate seeded inbox items.
function demoNotificationId(type, hospitalId, entityId, recipientId) {
  const bytes = createHash('sha256').update(JSON.stringify(['medcore-notification-v1', type, hospitalId, entityId, recipientId])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function money(cents) {
  assert.ok(Number.isSafeInteger(cents) && cents >= 0);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}
function demoSignatureBytes() {
  // A tiny fictional mark, identical to the validated browser fixture, not a real signature.
  return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkaGhgYGBgYmBgYGBgAAALqgEE5z0TngAAAABJRU5ErkJggg==', 'base64');
}
function addOperationalFixtures(tables, tenant, staff, doctors, add, now) {
  const hospitalId = demoId('hospital:' + tenant), scope = { hospitalId };
  const at = (base, minutes) => new Date(base.getTime() + minutes * 60000);
  const find = (table, id) => {
    const row = tables[table].find(r => r.id === id && r.hospitalId === hospitalId);
    assert.ok(row, `Missing ${table} fixture`);
    return row;
  };
  const visit = n => {
    const a = find('Appointment', demoId(`${tenant}:history:${n}`));
    assert.equal(a.status, 'COMPLETED');
    return a;
  };
  function notify(type, entity, id, userId, title, message, createdAt, read = false) {
    const notificationId = demoNotificationId(type, hospitalId, id, userId);
    assert.ok(tables.HospitalMembership.some(m => m.hospitalId === hospitalId && m.userId === userId));
    add('Notification', { id: notificationId, ...scope, userId, type, title, message, linkedEntityType: entity, linkedEntityId: id, createdAt, readAt: read ? at(createdAt, 1) : null }, false);
    // Historical fictional in-app data only. Do not queue or assert any email/SMS delivery.
    add('NotificationDelivery', { id: demoId(notificationId + ':in-app'), ...scope, notificationId, channel: 'IN_APP', status: 'SENT', attempts: 1, sentAt: createdAt, createdAt });
  }
  const patientUser = tables.PatientAccount.find(p => p.hospitalId === hospitalId);
  assert.ok(patientUser);
  // Active emergency visit today, distinct from the preceding 14 days and upcoming schedules.
  const liveId = demoId(`${tenant}:live-ward`), liveDoctor = doctors[2], livePatient = find('Patient', demoId(`${tenant}:patient:10`));
  const liveRecordId = demoId(`${tenant}:live-ward:record`);
  add('Appointment', { id: liveId, ...scope, patientId: livePatient.id, doctorId: liveDoctor.id, departmentId: liveDoctor.departmentId, slotId: null, emergency: true, startsAt: now, endsAt: at(now, 30), status: 'IN_PROGRESS', createdAt: now, createdById: staff.reception });
  add('MedicalRecord', { id: liveRecordId, ...scope, patientId: livePatient.id, doctorId: liveDoctor.id, appointmentId: liveId, createdAt: now, releasedAt: null });
  add('ClinicalNote', { id: demoId(liveId + ':note'), ...scope, medicalRecordId: liveRecordId, authorId: liveDoctor.userId, noteCiphertext: 'Fictional active ward encounter. No real medical advice.', createdAt: now }, false);
  add('PatientCareAssignment', { id: demoId(liveId + ':care'), ...scope, patientId: livePatient.id, staffId: liveDoctor.userId, startsAt: now, createdAt: now });
  add('BedAllocation', { id: demoId(liveId + ':stay'), ...scope, appointmentId: liveId, patientId: livePatient.id, bedId: demoId(`${tenant}:bed:0:0`), admittedAt: now, chargePerDay: '450.50', admittedById: staff.nurse, createdAt: now });
  // A historical closed ward stay. SQL seeding stages its linked encounter open first.
  const roomVisit = visit(6), roomStayId = demoId(`${tenant}:closed-stay`);
  add('BedAllocation', { id: roomStayId, ...scope, appointmentId: roomVisit.id, patientId: roomVisit.patientId, bedId: demoId(`${tenant}:bed:0:0`), admittedAt: at(roomVisit.startsAt, 5), dischargedAt: at(roomVisit.startsAt, 25), chargePerDay: '450.50', admittedById: staff.nurse, dischargedById: staff.nurse, createdAt: at(roomVisit.startsAt, 5) });
  const pharmacyLines = new Map();
  const png = demoSignatureBytes(), digest = createHash('sha256').update(png).digest('hex');
  for (const [n, status] of [[0, 'FULFILLED'], [8, 'VERIFIED'], [15, 'PENDING']]) {
    const a = visit(n), record = find('MedicalRecord', demoId(`${tenant}:history:${n}:record`));
    const doctor = find('Doctor', a.doctorId), doctorUser = tables.User.find(u => u.id === doctor.userId);
    const patient = find('Patient', a.patientId), hospital = tables.Hospital.find(h => h.id === hospitalId);
    const address = tables.Address.find(r => r.hospitalId === hospitalId);
    const id = demoId(`${tenant}:rx:${n}`), itemId = demoId(id + ':item'), signatureId = demoId(doctor.id + ':demo-signature');
    const signedAt = at(a.startsAt, 4);
    if (!doctor.signatureAttachmentId) {
      doctor.signatureAttachmentId = signatureId;
      add('Attachment', { id: signatureId, ...scope, storageKey: `local-v1/${hospitalId}/${signatureId}`, fileName: 'signature.png', mimeType: 'image/png', sizeBytes: png.length, sha256: digest, status: 'AVAILABLE', uploadedById: doctor.userId, createdAt: at(a.startsAt, 1) });
    }
    const medicine = find('Medicine', demoId(`${tenant}:medicine:0`));
    const item = { medicineId: medicine.id, medicineName: medicine.name, form: medicine.form, dosage: 'Fictional demo unit', frequency: 'OD', durationDays: 6, authorizedQuantity: 6, instructions: 'Demonstration only. Not a real medication or instruction.' };
    const document = { version: 1, id, ...scope, medicalRecordId: record.id, patientId: patient.id, doctorId: doctor.id, signatureId, signatureDigest: digest, hospitalName: hospital.name, hospitalAddress: [address.line1, address.city, address.state, address.postalCode, address.country].join(', '), timeZone: hospital.timeZone, patientName: patient.name, patientNumber: patient.patientNumber, doctorName: doctorUser.name, specialisation: doctor.specialisation, licenseNumber: null, issuedAt: signedAt.toISOString(), signedAt: signedAt.toISOString(), items: [item] };
    assert.ok(record.releasedAt && record.releasedAt >= signedAt);
    add('Prescription', { id, ...scope, medicalRecordId: record.id, signatureAttachmentId: signatureId, issuedAt: signedAt, signedAt, snapshotCiphertext: JSON.stringify(document), fulfillmentStatus: status, createdAt: signedAt });
    add('PrescriptionItem', { id: itemId, ...scope, prescriptionId: id, medicineId: medicine.id, form: item.form, dosage: item.dosage, frequency: item.frequency, durationDays: item.durationDays, instructionsCiphertext: item.instructions, createdAt: signedAt }, false);
    if (status !== 'PENDING') {
      const dispenseId = demoId(id + ':dispense'), verifiedAt = at(a.startsAt, 10), fulfilledAt = status === 'FULFILLED' ? at(a.startsAt, 15) : null;
      add('Dispense', { id: dispenseId, ...scope, prescriptionId: id, pharmacistId: staff.pharmacy, verifiedAt, fulfilledAt, createdAt: verifiedAt });
      if (fulfilledAt) {
        const batch = find('MedicineBatch', demoId(`${tenant}:batch:0`)), dispenseItemId = demoId(dispenseId + ':item');
        assert.ok(batch.quantity >= item.authorizedQuantity && !batch.quarantined);
        batch.quantity -= item.authorizedQuantity;
        add('DispenseItem', { id: dispenseItemId, ...scope, dispenseId, prescriptionItemId: itemId, batchId: batch.id, quantity: item.authorizedQuantity, unitPrice: batch.mrp, createdAt: fulfilledAt }, false);
        add('StockMovement', { id: demoId(dispenseItemId + ':movement'), ...scope, batchId: batch.id, dispenseItemId, actorId: staff.pharmacy, quantityDelta: -item.authorizedQuantity, reason: 'DISPENSE', reference: dispenseId, createdAt: fulfilledAt }, false);
        pharmacyLines.set(a.id, { sourceId: dispenseItemId, quantity: item.authorizedQuantity, unitPrice: batch.mrp, amount: money(item.authorizedQuantity * 800), createdAt: fulfilledAt });
        assert.equal(patient.id, patientUser.patientId);
        notify('PRESCRIPTION_READY', 'Prescription', id, patientUser.userId, 'Prescription ready', 'A fictional fulfilled prescription is available in your demo account.', record.releasedAt);
      }
    }
  }
  const approvedLines = new Map();
  for (const [n, i, status] of [[0, 0, 'APPROVED'], [2, 1, 'PENDING_APPROVAL'], [4, 2, 'ORDERED']]) {
    const a = visit(n), record = find('MedicalRecord', demoId(`${tenant}:history:${n}:record`));
    const test = find('LabTest', demoId(`${tenant}:lab:${i}`));
    const range = find('LabReferenceRange', demoId(`${tenant}:range:${i}`));
    const id = demoId(`${tenant}:order:${i}`), lineId = demoId(`${tenant}:order-test:${i}`), resultId = demoId(`${tenant}:result:${i}`);
    const orderedAt = at(a.startsAt, 3), collectedAt = status === 'ORDERED' ? null : at(a.startsAt, 10), approvedAt = status === 'APPROVED' ? at(a.startsAt, 25) : null;
    add('LabOrder', { id, ...scope, medicalRecordId: record.id, status, createdAt: orderedAt, sampleCollectedAt: collectedAt, collectedById: collectedAt ? staff.lab : null, approvedAt });
    add('LabOrderTest', { id: lineId, ...scope, orderId: id, testId: test.id, charge: test.charge, createdAt: orderedAt });
    if (status !== 'ORDERED') {
      const value = i === 0 ? '1.5000' : '2.5000';
      add('LabResult', { id: resultId, ...scope, orderTestId: lineId, revision: 1, recordedById: staff.lab, unit: range.unit, abnormal: i !== 0, valueCiphertext: JSON.stringify({ version: 1, value, referenceRange: { id: range.id, lower: range.lower, upper: range.upper } }), createdAt: at(a.startsAt, 20) }, false);
    }
    if (approvedAt) {
      add('LabApproval', { id: demoId(`${tenant}:approval:${i}`), ...scope, orderId: id, approved: true, reviewedById: staff['senior-lab'], reasonCiphertext: JSON.stringify({ version: 1, revision: 1, resultIds: [resultId], reason: null }), createdAt: approvedAt }, false);
      approvedLines.set(a.id, { sourceId: lineId, amount: test.charge, createdAt: approvedAt });
      assert.equal(record.patientId, patientUser.patientId);
      notify('LAB_REPORT_APPROVED', 'LabOrder', id, patientUser.userId, 'Laboratory report approved', 'A fictional laboratory report is available in your demo account.', approvedAt);
      const doctor = doctors.find(d => d.id === a.doctorId);
      assert.ok(doctor);
      notify('LAB_REPORT_APPROVED', 'LabOrder', id, doctor.userId, 'Laboratory report approved', 'A fictional laboratory report is available for review.', approvedAt, true);
    }
  }
  // One fully paid, one issued, one partially paid and one draft invoice per hospital.
  // No fake provider events: all historical ledger examples are explicitly fictional CASH rows.
  for (const [n, status] of [[0, 'PAID'], [15, 'ISSUED'], [8, 'PARTIALLY_PAID'], [6, 'DRAFT']]) {
    const a = visit(n), id = demoId(`${tenant}:invoice:${n}`);
    const doctor = find('Doctor', a.doctorId), lab = approvedLines.get(a.id);
    const createdAt = pharmacyLines.has(a.id) ? pharmacyLines.get(a.id).createdAt : lab ? lab.createdAt : a.endsAt, issuedAt = status === 'DRAFT' ? null : at(a.endsAt, 5);
    const cents = x => { assert.match(x, /^\d+\.\d{2}$/); return Number(x.replace('.', '')); };
    const pharmacy = pharmacyLines.get(a.id), room = n === 6;
    const total = cents(doctor.consultationFee) + (lab ? cents(lab.amount) : 0) + (pharmacy ? cents(pharmacy.amount) : 0) + (room ? 45050 : 0);
    add('Invoice', { id, ...scope, appointmentId: a.id, patientId: a.patientId, invoiceNumber: `DEMO-INV-${tenant.toUpperCase()}-${n}`, status, currency: 'INR', total: money(total), createdAt, issuedAt });
    const line = (source, sourceId, description, amount) => add('InvoiceItem', { id: demoId(id + ':' + source), ...scope, invoiceId: id, source, sourceId, description, quantity: 1, unitPrice: amount, amount, createdAt });
    line('CONSULTATION', a.id, 'Consultation', doctor.consultationFee);
    if (lab) add('InvoiceItem', { id: demoId(id + ':LAB'), ...scope, invoiceId: id, source: 'LAB', sourceId: lab.sourceId, description: 'Laboratory charge', quantity: 1, unitPrice: lab.amount, amount: lab.amount, createdAt: lab.createdAt });
    if (pharmacy) add('InvoiceItem', { id: demoId(id + ':PHARMACY'), ...scope, invoiceId: id, source: 'PHARMACY', sourceId: pharmacy.sourceId, description: 'Fictional pharmacy charge', quantity: pharmacy.quantity, unitPrice: pharmacy.unitPrice, amount: pharmacy.amount, createdAt: pharmacy.createdAt });
    if (room) line('ROOM', roomStayId, 'Fictional room charge', '450.50');
    const paid = status === 'PAID' ? total : status === 'PARTIALLY_PAID' ? 20000 : 0;
    if (paid) {
      const paymentId = demoId(id + ':cash'), captured = at(issuedAt, 2), reconciled = status === 'PAID' ? at(captured, 1) : null;
      add('Payment', { id: paymentId, ...scope, invoiceId: id, method: 'CASH', status: 'SUCCEEDED', amount: money(paid), idempotencyKey: `cash:v1:${hospitalId}:${demoId(paymentId + ':key')}`, recordedById: staff.accounts, createdAt: captured, confirmedAt: captured, reconciledAt: reconciled, reconciledById: reconciled ? staff.accounts : null });
    }
    if (status === 'ISSUED' || status === 'PARTIALLY_PAID') {
      const approved = status === 'PARTIALLY_PAID';
      assert.ok(total - paid >= 20000);
      add('InsuranceClaim', { id: demoId(id + ':claim'), ...scope, invoiceId: id, provider: 'Fictional Demo Insurance', policyNumberCiphertext: `FICTIONAL-${tenant.toUpperCase()}-${n}`, requestedAmount: '200.00', approvedAmount: approved ? '150.00' : null, status: approved ? 'APPROVED' : 'SUBMITTED', tpaReference: `DEMO-CLAIM-${tenant.toUpperCase()}-${n}`, createdAt: at(issuedAt, 5) });
    }
    if (issuedAt && a.patientId === patientUser.patientId) notify('INVOICE_GENERATED', 'Invoice', id, patientUser.userId, 'Invoice available', 'A fictional issued invoice is available in your demo account.', issuedAt, status === 'PAID');
  }
  const future = find('Appointment', demoId(`${tenant}:future:0`));
  assert.equal(future.status, 'CONFIRMED');
  assert.equal(future.patientId, patientUser.patientId);
  notify('APPOINTMENT_CONFIRMED', 'Appointment', future.id, patientUser.userId, 'Appointment confirmed', 'Your fictional demonstration appointment is confirmed.', future.createdAt);
}
function buildDemoPlan(now = new Date()) {
  assert.ok(now instanceof Date && Number.isFinite(now.getTime()));
  const day = localDay(now);
  const tables = Object.fromEntries(TABLES.map(t => [t, []]));
  const accounts = [];
  const add = (table, row, timed = true) => tables[table].push(timed ? { ...row, updatedAt: now } : row);
  function account(key, roleCode, hospitalId, name, departmentId = null, senior = false) {
    const id = demoId('user:' + key);
    const email = `demo.${key}@example.invalid`;
    accounts.push({ id, email, name, role: roleCode, hospitalId });
    add('User', { id, email, name, roleCode, active: true, emailVerifiedAt: now });
    if (hospitalId) add('HospitalMembership', { userId: id, hospitalId, labApprovalAllowed: senior });
    if (departmentId) add('StaffDepartment', { id: demoId('staff:' + key), hospitalId, userId: id, departmentId });
    return id;
  }
  const superAdmin = account('platform', 'SUPER_ADMIN', null, 'Fictional Platform Administrator');
  // Insert verified fictional hospitals; do not fabricate operational audit events.
  for (const tenant of ['a', 'b']) {
    const label = tenant.toUpperCase();
    const h = demoId('hospital:' + tenant);
    const hospital = { hospitalId: h };
    add('Hospital', { id: h, name: `MedCore Fictional Demo Hospital ${label}`, status: 'VERIFIED', timeZone: 'Asia/Kolkata', verifiedAt: now });
    add('Address', { id: demoId('address:' + tenant), ...hospital, kind: 'HOSPITAL', line1: 'Fictional Demo Campus', city: `Demo City ${label}`, state: 'Demo State', postalCode: '000000', country: 'India' });
    const depts = ['General Medicine', 'Cardiology', 'Laboratory', 'Pharmacy'].map((name, i) => {
      const id = demoId(`${tenant}:department:${i}`);
      add('Department', { id, ...hospital, name, consultationFee: i === 0 ? '500.00' : i === 1 ? '700.00' : '0.00' });
      return id;
    });
    const staff = {};
    for (const [key, role, name, dept, senior] of [
      ['admin', 'HOSPITAL_ADMIN', 'Hospital Administrator'], ['nurse', 'NURSE', 'Nurse', depts[0]],
      ['reception', 'RECEPTIONIST', 'Receptionist'], ['lab', 'LAB_TECHNICIAN', 'Lab Technician', depts[2]],
      ['senior-lab', 'LAB_TECHNICIAN', 'Senior Lab Technician', depts[2], true],
      ['pharmacy', 'PHARMACIST', 'Pharmacist', depts[3]], ['accounts', 'ACCOUNTANT', 'Accountant'],
    ]) staff[key] = account(`${tenant}.${key}`, role, h, `Fictional ${label} ${name}`, dept, senior);
    const doctors = Array.from({ length: 4 }, (_, i) => {
      const key = `${tenant}:doctor:${i}`;
      const departmentId = depts[i % 2];
      const userId = account(`${tenant}.doctor${i + 1}`, 'DOCTOR', h, `Fictional Doctor ${label}${i + 1}`, departmentId);
      const id = demoId(key);
      add('Doctor', { id, ...hospital, userId, specialisation: i % 2 ? 'Cardiology' : 'General Medicine', consultationFee: i % 2 ? '700.00' : '500.00', active: true });
      add('DoctorDepartment', { id: demoId(key + ':department'), ...hospital, doctorId: id, departmentId });
      for (let weekday = 0; weekday < 7; weekday++) add('DoctorAvailability', { id: demoId(`${key}:schedule:${weekday}`), ...hospital, doctorId: id, departmentId, weekday, startMinute: 540, endMinute: 720, slotMinutes: 30 });
      return { id, userId, departmentId };
    });
    const patients = Array.from({ length: 15 }, (_, i) => {
      const key = `${tenant}:patient:${i}`, id = demoId(key);
      const number = String(i + 1).padStart(2, '0');
      const name = `Fictional Patient ${label}${number}`;
      const email = i === 0 ? `demo.${tenant}.patient@example.invalid` : null;
      add('Patient', { id, ...hospital, patientNumber: `DEMO-${label}-${number}`, name, dateOfBirth: `${1980 + i}-01-01`, sex: ['female', 'male', 'unknown'][i % 3], email });
      if (i === 0) {
        const userId = account(`${tenant}.patient`, 'PATIENT', h, name);
        add('PatientAccount', { id: demoId(key + ':account'), ...hospital, patientId: id, userId });
      }
      return id;
    });
    const wardId = demoId(`${tenant}:ward`);
    add('Ward', { id: wardId, ...hospital, name: 'Fictional General Ward' });
    add('WardNurseAssignment', { ...hospital, wardId, nurseId: staff.nurse }, false);
    for (let r = 0; r < 2; r++) {
      const roomId = demoId(`${tenant}:room:${r}`);
      add('Room', { id: roomId, ...hospital, wardId, name: `Demo Room ${r + 1}`, chargePerDay: r ? '750.00' : '450.50' });
      for (let b = 0; b < 3; b++) add('Bed', { id: demoId(`${tenant}:bed:${r}:${b}`), ...hospital, roomId, name: `Bed ${b + 1}` });
    }
    for (const [i, form, quantity, expiry, quarantine] of [[0, 'TABLET', 80, 180, false], [1, 'SYRUP', 3, 25, false], [2, 'CAPSULE', 10, -2, false], [3, 'TOPICAL', 20, 180, true]]) {
      const medicineId = demoId(`${tenant}:medicine:${i}`), batchId = demoId(`${tenant}:batch:${i}`);
      const receivedAt = new Date(dayOffset(day, -20) + 'T09:00:00+05:30');
      add('Medicine', { id: medicineId, ...hospital, name: `Fictional Demo ${form[0]}${form.slice(1).toLowerCase()}`, form, category: 'Fictional catalogue', reorderLevel: 10 });
      add('MedicineBatch', { id: batchId, ...hospital, medicineId, batchNumber: `DEMO-${label}-${i + 1}`, manufacturedOn: dayOffset(day, -90), expiresOn: dayOffset(day, expiry), receivedAt, quantity, unitCost: '5.00', mrp: '8.00', quarantined: quarantine });
      add('StockMovement', { id: demoId(`${tenant}:receipt:${i}`), ...hospital, batchId, quantityDelta: quantity, reason: 'RECEIPT', reference: 'Fictional opening stock', actorId: staff.pharmacy, createdAt: receivedAt }, false);
    }
    for (let i = 0; i < 3; i++) {
      const testId = demoId(`${tenant}:lab:${i}`);
      add('LabTest', { id: testId, ...hospital, name: `Fictional Lab Test ${i + 1}`, category: 'Fictional catalogue', charge: ['120.50', '250.00', '400.00'][i] });
      add('LabReferenceRange', { id: demoId(`${tenant}:range:${i}`), ...hospital, testId, unit: 'fictional unit', lower: '1.0000', upper: '2.0000' });
    }
    function appointment(key, offset, timeIndex, doctorIndex, patientIndex, status) {
      const doc = doctors[doctorIndex], patientId = patients[patientIndex];
      const startsAt = new Date(dayOffset(day, offset) + (timeIndex ? 'T09:30:00+05:30' : 'T09:00:00+05:30'));
      const endsAt = new Date(startsAt.getTime() + 30 * 60000);
      const createdAt = new Date(startsAt.getTime() - 3 * 86400000);
      const slotId = demoId(key + ':slot'), id = demoId(key);
      add('AppointmentSlot', { id: slotId, ...hospital, doctorId: doc.id, departmentId: doc.departmentId, startsAt, endsAt, createdAt });
      add('Appointment', { id, ...hospital, patientId, doctorId: doc.id, departmentId: doc.departmentId, slotId, startsAt, endsAt, status, createdAt, createdById: staff.reception });
      if (status === 'COMPLETED') {
        const recordId = demoId(key + ':record');
        add('MedicalRecord', { id: recordId, ...hospital, patientId, doctorId: doc.id, appointmentId: id, createdAt: startsAt, releasedAt: patientIndex % 2 === 0 ? endsAt : null });
        add('ClinicalNote', { id: demoId(key + ':note'), ...hospital, medicalRecordId: recordId, authorId: doc.userId, noteCiphertext: 'Fictional demonstration encounter. No real medical advice.', createdAt: startsAt }, false);
      }
    }
    // Exactly the preceding 14 local calendar dates,
    // two historical visits per day per hospital, plus four future visits per hospital.
    for (let i = 0; i < 14; i++) for (let j = 0; j < 2; j++) {
      const n = i * 2 + j;
      const status = j === 1 && i % 5 === 0 ? 'CANCELLED' : j === 1 && i % 5 === 1 ? 'NO_SHOW' : 'COMPLETED';
      appointment(`${tenant}:history:${n}`, i - 14, j, n % 4, n % 15, status);
    }
    for (let i = 0; i < 4; i++) appointment(`${tenant}:future:${i}`, 1 + Math.floor(i / 2), i % 2, i, i, i % 2 ? 'PENDING' : 'CONFIRMED');
    addOperationalFixtures(tables, tenant, staff, doctors, add, now);
  }
  assert.equal(accounts[0].id, superAdmin);
  return { day, tables, accounts };
}

async function createDemoCredentials(plan, hashPassword) {
  const credentials = [];
  for (const account of plan.accounts) {
    const password = 'MedCoreDemo9!' + randomBytes(18).toString('hex');
    credentials.push({ id: account.id, email: account.email, role: account.role, hospitalId: account.hospitalId, password, hash: await hashPassword(password) });
  }
  return credentials;
}

// Identifiers are internal constant table/column names only. Values are bound separately.
function identifier(value) { assert.match(value, /^[A-Za-z][A-Za-z0-9]*$/); return '"' + value + '"'; }
async function insert(client, table, row, clinicalKey) {
  assert.ok(TABLES.includes(table));
  const columns = Object.keys(row);
  const values = Object.values(row);
  const placeholders = columns.map((column, i) => ENCRYPTED_COLUMNS[table] === column ? `pgp_sym_encrypt($${i + 1}::text,$${columns.length + 1}::text,'cipher-algo=aes256')` : '$' + (i + 1));
  if (Object.hasOwn(ENCRYPTED_COLUMNS, table)) { assert.ok(columns.includes(ENCRYPTED_COLUMNS[table])); values.push(clinicalKey); }
  await client.query(`INSERT INTO ${identifier(table)} (${columns.map(identifier).join(',')}) VALUES (${placeholders.join(',')})`, values);
}
async function seedDemoFoundation(client, database, plan, credentials, clinicalKey, storage, hooks) {
  // Preserve the disposable-only public test entry point. Permanent writes are available only
  // through the explicit local CLI below, which validates the real local connection itself.
  assert.match(database, /^medcore_test_seed_[0-9a-f]{24}$/);
  return insertDemoRows(client, database, plan, credentials, clinicalKey, storage, hooks);
}
async function insertDemoRows(client, database, plan, credentials, clinicalKey, storage, hooks, expectedUser = 'medcore') {
  if (typeof clinicalKey !== 'string' || !/^[0-9a-f]{64}$/.test(clinicalKey) || new Set(clinicalKey.match(/../g)).size < 8) throw new Error('Independent clinical key required.');
  const { rows: [scope] } = await client.query('SELECT current_database() AS db,current_user AS username');
  assert.deepEqual(scope, { db: database, username: expectedUser });
  assert.ok(storage && typeof storage.write === 'function', 'Private attachment storage required');
  const hashes = new Map(credentials.map(c => [c.id, c.hash]));
  assert.equal(hashes.size, plan.accounts.length);
  for (const account of plan.accounts) if (!/^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/.test(hashes.get(account.id))) throw new Error('Invalid password hash.');
  await client.query('BEGIN');
  let commitAttempted = false;
  try {
    await client.query('SELECT pg_advisory_xact_lock(73410692341001::bigint)');
    if (hooks?.beforeInsert) await hooks.beforeInsert();
    const collision = await client.query('SELECT 1 FROM "Hospital" WHERE "id"=ANY($1::uuid[]) OR "name"=ANY($2::text[]) UNION ALL SELECT 1 FROM "User" WHERE "id"=ANY($3::uuid[]) OR "email"=ANY($4::text[])', [plan.tables.Hospital.map(h => h.id), plan.tables.Hospital.map(h => h.name), plan.accounts.map(a => a.id), plan.accounts.map(a => a.email)]);
    if (collision.rowCount) throw Object.assign(new Error('Demo foundation already exists or reserved identities conflict; no changes made.'), { code: 'DEMO_SEED_CONFLICT' });
    for (const role of ROLES) await client.query('INSERT INTO "Role" ("code","name") VALUES ($1,$2) ON CONFLICT ("code") DO NOTHING', [role, role.toLowerCase().split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ')]);
    const closed = plan.tables.BedAllocation.filter(row => row.dischargedAt);
    const closedVisits = new Set(closed.map(row => row.appointmentId));
    for (const table of TABLES) {
      for (const row of (table === 'BedAllocation' ? [...closed, ...plan.tables.BedAllocation.filter(r => !r.dischargedAt)] : plan.tables[table])) {
        let staged = row;
        if (table === 'User') staged = { ...row, passwordHash: hashes.get(row.id) };
        if (table === 'Appointment' && closedVisits.has(row.id)) staged = { ...row, status: 'IN_PROGRESS' };
        if (table === 'MedicalRecord' && closedVisits.has(row.appointmentId)) staged = { ...row, releasedAt: null };
        if (table === 'BedAllocation' && row.dischargedAt) staged = { ...row, dischargedAt: null, dischargedById: null };
        if (table === 'Prescription') {
          const { signedAt, snapshotCiphertext, ...unsigned } = row;
          staged = { ...unsigned, fulfillmentStatus: 'PENDING' };
        }
        await insert(client, table, staged, clinicalKey);
        if (table === 'BedAllocation' && row.dischargedAt) {
          const stay = row;
          const discharged = await client.query('UPDATE "BedAllocation" SET "dischargedAt"=$1,"dischargedById"=$2 WHERE "hospitalId"=$3 AND id=$4 AND "dischargedAt" IS NULL', [stay.dischargedAt, stay.dischargedById, stay.hospitalId, stay.id]);
          assert.equal(discharged.rowCount, 1);
          const visit = await client.query(`UPDATE "Appointment" SET status='COMPLETED' WHERE "hospitalId"=$1 AND id=$2 AND status='IN_PROGRESS'`, [stay.hospitalId, stay.appointmentId]);
          assert.equal(visit.rowCount, 1);
          const record = plan.tables.MedicalRecord.find(r => r.appointmentId === stay.appointmentId && r.hospitalId === stay.hospitalId);
          assert.ok(record && record.releasedAt);
          const released = await client.query('UPDATE "MedicalRecord" SET "releasedAt"=$1 WHERE "hospitalId"=$2 AND id=$3 AND "releasedAt" IS NULL', [record.releasedAt, stay.hospitalId, record.id]);
          assert.equal(released.rowCount, 1);
        }
      }
      if (table === 'PrescriptionItem') for (const rx of plan.tables.Prescription) {
        const signed = await client.query(`UPDATE "Prescription" SET "signedAt"=$1,"snapshotCiphertext"=pgp_sym_encrypt($2::text,$3::text,'cipher-algo=aes256') WHERE "hospitalId"=$4 AND id=$5 AND "signedAt" IS NULL`, [rx.signedAt, rx.snapshotCiphertext, clinicalKey, rx.hospitalId, rx.id]);
        assert.equal(signed.rowCount, 1);
      }
      if (table === 'StockMovement') for (const rx of plan.tables.Prescription.filter(r => r.fulfillmentStatus !== 'PENDING')) {
        const updated = await client.query(`UPDATE "Prescription" SET "fulfillmentStatus"=$1 WHERE "hospitalId"=$2 AND id=$3 AND "fulfillmentStatus"='PENDING'`, [rx.fulfillmentStatus, rx.hospitalId, rx.id]);
        assert.equal(updated.rowCount, 1);
      }
    }
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    // Only after relational constraints pass. The permanent CLI journals its exclusively
    // created files; the disposable runner still owns and removes its temporary directory.
    for (const attachment of plan.tables.Attachment) {
      const bytes = demoSignatureBytes();
      assert.equal(createHash('sha256').update(bytes).digest('hex'), attachment.sha256);
      await storage.write(attachment.hospitalId, attachment.id, bytes, clinicalKey);
    }
    if (hooks) await hooks.prepareCommit();
    commitAttempted = true;
    const result = await client.query('COMMIT');
    assert.equal(result.command, 'COMMIT');
  } catch (error) {
    let rolledBack = false;
    try { await client.query('ROLLBACK'); rolledBack = true; } catch { /* preserve files when outcome is uncertain */ }
    if (commitAttempted || !rolledBack) throw Object.assign(new Error('Seed transaction outcome uncertain; retain files and inspect local state.'), { code: 'DEMO_OUTCOME_UNCERTAIN' });
    if (hooks) await hooks.rollback();
    throw error;
  }
}

// Explicit opt-in, additive initialization of the configured Windows development database.
// No exported function can select a normal database using the disposable seed entry point.
async function applyLocalDemo() {
  if (process.env.NODE_ENV !== 'development' || process.platform !== 'win32' || process.argv.length !== 3 || process.argv[2] !== '--apply-local')
    throw Object.assign(new Error('Explicit local development opt-in required.'), { code: 'DEMO_LOCAL_OPT_IN_REQUIRED' });
  const { withLocalClient } = require('./local-db.cjs');
  const { loadAuthConfig } = require('../dist/auth/auth-env.js');
  const { loadClinicalKey } = require('../dist/database/clinical-key.js');
  const { databaseUrl } = require('../dist/auth/auth-runtime.js');
  const { hashPassword } = require('../dist/auth/password.js');
  const { LocalAttachmentStorage } = require('../dist/medical-records/attachment-storage.js');
  const { createDemoFileJournal } = require('./demo-local-files.cjs');
  const { readdirSync } = require('node:fs');
  const { resolve, isAbsolute } = require('node:path');
  const { createServer } = require('node:net');
  // Normal API must be stopped. Workers must also be stopped by the operator.
  await new Promise((done, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(3001, '127.0.0.1', () => server.close(error => error ? reject(error) : done()));
  });
  const key = loadClinicalKey(loadAuthConfig('development'));
  const profile = process.env.LOCALAPPDATA;
  assert.ok(profile && isAbsolute(profile), 'Local Windows profile required.');
  const credentialFile = resolve(profile, 'MedCoreHMS', 'demo-credentials.dpapi');
  const attachmentRoot = process.env.MEDCORE_ATTACHMENT_DIR ?? resolve(profile, 'MedCoreHMS', 'attachments');
  assert.ok(isAbsolute(attachmentRoot));
  const storage = new LocalAttachmentStorage(attachmentRoot);
  await withLocalClient(async (client, config) => {
    // Use the same settings as the compiled API. Never accept a remote DB URL or new key.
    assert.equal(new URL(databaseUrl('development')).toString(), config.app.toString());
    if (process.env.DATABASE_URL !== undefined) assert.equal(new URL(process.env.DATABASE_URL).toString(), config.owner.toString());
    const migrationRoot = resolve(__dirname, 'migrations');
    const expected = readdirSync(migrationRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    assert.equal(expected.length, 9);
    const { rows: history } = await client.query('SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"');
    assert.ok(history.every(r => r.finished_at && !r.rolled_back_at));
    assert.deepEqual(history.map(r => r.migration_name).sort(), expected);
    const now = (await client.query('SELECT clock_timestamp() AS now')).rows[0].now;
    const plan = buildDemoPlan(now);
    const credentials = await createDemoCredentials(plan, hashPassword);
    const journal = createDemoFileJournal({ attachmentRoot, credentialFile, storage, plan, credentials, key });
    await journal.preflight();
    await insertDemoRows(client, 'medcore', plan, credentials, key, journal, {
      rollback: journal.rollback,
      prepareCommit: async () => {
        const hospitalIds = plan.tables.Hospital.map(h => h.id);
        for (const table of ['Doctor','Patient','Appointment','ClinicalNote','Prescription','LabOrder','Invoice','BedAllocation','Notification']) {
          const { rows: [count] } = await client.query(`SELECT count(*)::int AS n FROM ${identifier(table)} WHERE "hospitalId"=ANY($1::uuid[])`, [hospitalIds]);
          assert.equal(count.n, plan.tables[table].length);
        }
        const { rows: accounts } = await client.query('SELECT id,"passwordHash" FROM "User" WHERE id=ANY($1::uuid[])', [credentials.map(c => c.id)]);
        assert.equal(accounts.length, credentials.length);
        assert.ok(credentials.every(c => accounts.some(a => a.id === c.id && a.passwordHash === c.hash)));
        await journal.prepareCommit();
      },
    });
    // No password, key or decrypted payload is ever printed. Do not overwrite existing records.
    console.log('PASS two additional fictional demo hospitals, 25 accounts and linked clinical/operational records committed.');
    console.log('PASS private signature files and Windows-user-encrypted credentials saved.');
    console.log('Credentials: %LOCALAPPDATA%\\MedCoreHMS\\demo-credentials.dpapi');
  });
}
// Maintenance-only entry point for the separately generated Compose project.
// Windows protects the login payload before sending it via stdin. The existing
// transaction/file journal writes only the supplied DPAPI ciphertext to disk.
function offlineCredentialPayload(input, plan) {
  assert.deepEqual(Object.keys(input).sort(), ['accounts','createdAt','format']);
  assert.equal(input.format, 1);
  assert.equal(new Date(input.createdAt).toISOString(), input.createdAt);
  assert.ok(Array.isArray(input.accounts));
  assert.equal(input.accounts.length, plan.accounts.length);
  assert.equal(new Set(input.accounts.map(a => a.password)).size, plan.accounts.length);
  return plan.accounts.map(account => {
    const matches = input.accounts.filter(a => a.email === account.email);
    assert.equal(matches.length, 1);
    const supplied = matches[0];
    assert.deepEqual(Object.keys(supplied).sort(), ['email','hospitalId','password','role']);
    assert.equal(supplied.role, account.role);
    assert.equal(supplied.hospitalId, account.hospitalId);
    assert.match(supplied.password, /^MedCoreDemo9![0-9a-f]{36}$/);
    return { ...account, password: supplied.password };
  });
}
async function readOfflineEnvelope() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    assert.ok(size <= 1024 * 1024, 'Credential input too large');
    chunks.push(chunk);
  }
  const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.deepEqual(Object.keys(envelope).sort(), ['payload','protected']);
  assert.match(envelope.protected, /^01000000d08c9ddf[0-9a-f]+$/i);
  return envelope;
}
async function runOfflineDemo(mode) {
  const fs = require('node:fs');
  const { resolve } = require('node:path');
  const { withLocalClient } = require('./local-db.cjs');
  const { loadAuthConfig } = require('../dist/auth/auth-env.js');
  const { loadClinicalKey } = require('../dist/database/clinical-key.js');
  const { databaseUrl } = require('../dist/auth/auth-runtime.js');
  const { hashPassword } = require('../dist/auth/password.js');
  const { compare } = require('bcrypt');
  const { LocalAttachmentStorage } = require('../dist/medical-records/attachment-storage.js');
  const { createDemoFileJournal } = require('./demo-local-files.cjs');
  const attachmentRoot = '/var/lib/medcore/attachments';
  const credentialFile = '/var/lib/medcore/demo-credentials/demo-credentials.dpapi';
  assert.ok(process.platform === 'linux' && fs.existsSync('/.dockerenv') && process.env.NODE_ENV === 'development');
  assert.match(process.env.MEDCORE_OFFLINE_PROJECT || '', /^medcore-hms-offline-[0-9a-f]{16}$/);
  assert.equal(process.env.MEDCORE_OFFLINE_SEED, 'true');
  assert.equal(process.env.MEDCORE_ATTACHMENT_DIR, attachmentRoot);
  assert.ok(['--offline-plan','--apply-offline-container','--verify-offline-container'].includes(mode));
  assert.ok(!process.env.DEBUG && !process.env.NODE_DEBUG && !process.env.NODE_OPTIONS);
  const key = loadClinicalKey(loadAuthConfig('development'));
  const storage = new LocalAttachmentStorage(attachmentRoot);
  const envelope = mode === '--offline-plan' ? null : await readOfflineEnvelope();
  await withLocalClient(async (client, config) => {
    assert.equal(config.owner.port, '5432');
    assert.equal(new URL(databaseUrl('development')).toString(), config.app.toString());
    if (process.env.DATABASE_URL !== undefined) assert.equal(new URL(process.env.DATABASE_URL).toString(), config.owner.toString());
    const expected = fs.readdirSync(resolve(__dirname, 'migrations'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    assert.equal(expected.length, 9);
    const { rows: history } = await client.query('SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"');
    assert.ok(history.every(r => r.finished_at && !r.rolled_back_at));
    assert.deepEqual(history.map(r => r.migration_name).sort(), expected);
    const now = (await client.query('SELECT clock_timestamp() AS now')).rows[0].now;
    const plan = buildDemoPlan(envelope ? new Date(envelope.payload.createdAt) : now);
    async function requireEmpty() {
      for (const table of TABLES) {
        const { rows: [count] } = await client.query(`SELECT count(*)::int AS n FROM ${identifier(table)}`);
        if (count.n !== 0) throw Object.assign(new Error('Offline seed requires an empty installation'), { code: 'DEMO_SEED_CONFLICT' });
      }
    }
    if (mode === '--offline-plan') {
      await requireEmpty();
      assert.ok(!fs.existsSync(credentialFile));
      // Public metadata only; no passwords, keys, or database URLs.
      console.log(JSON.stringify({ format: 1, createdAt: now.toISOString(), accounts: plan.accounts.map(({ email, role, hospitalId }) => ({ email, role, hospitalId })) }));
      return;
    }
    const credentials = offlineCredentialPayload(envelope.payload, plan);
    async function verifyRecords() {
      const ids = plan.tables.Hospital.map(h => h.id);
      for (const table of ['Doctor','Patient','Appointment','MedicalRecord','ClinicalNote','Prescription','LabOrder','Invoice','Payment','InsuranceClaim','BedAllocation','MedicineBatch']) {
        const { rows: [count] } = await client.query(`SELECT count(*)::int AS n FROM ${identifier(table)} WHERE "hospitalId"=ANY($1::uuid[])`, [ids]);
        assert.equal(count.n, plan.tables[table].length);
      }
      const { rows: hospitals } = await client.query('SELECT id,name,status FROM "Hospital" WHERE id=ANY($1::uuid[])', [ids]);
      assert.equal(hospitals.length, 2);
      assert.ok(plan.tables.Hospital.every(h => hospitals.some(r => r.id === h.id && r.name === h.name && r.status === 'VERIFIED')));
      const { rows: accounts } = await client.query('SELECT u.id,u.email,u.name,u."roleCode",u."passwordHash",u.active,u."emailVerifiedAt",m."hospitalId" FROM "User" u LEFT JOIN "HospitalMembership" m ON m."userId"=u.id WHERE u.id=ANY($1::uuid[])', [credentials.map(c => c.id)]);
      assert.equal(accounts.length, credentials.length);
      for (const account of credentials) {
        const row = accounts.find(r => r.id === account.id);
        assert.ok(row && row.email === account.email && row.name === account.name && row.roleCode === account.role && row.hospitalId === account.hospitalId && row.active && row.emailVerifiedAt);
        if (account.hash) assert.equal(row.passwordHash, account.hash);
        else assert.ok(await compare(account.password, row.passwordHash));
      }
      for (const attachment of plan.tables.Attachment) {
        const { rows: [record] } = await client.query('SELECT id,"hospitalId","fileName","mimeType","sizeBytes",sha256 FROM "Attachment" WHERE id=$1 AND "hospitalId"=$2', [attachment.id, attachment.hospitalId]);
        assert.ok(record && record.sha256 === attachment.sha256);
        assert.deepEqual(await storage.read(record, key, attachment.sha256), demoSignatureBytes());
      }
      const { rows: notifications } = await client.query('SELECT id FROM "Notification" WHERE id=ANY($1::uuid[])', [plan.tables.Notification.map(r => r.id)]);
      assert.equal(notifications.length, plan.tables.Notification.length);
    }
    if (mode === '--verify-offline-container') {
      assert.equal(fs.readFileSync(credentialFile, 'utf8').trim(), envelope.protected);
      await client.query('BEGIN READ ONLY');
      try { await verifyRecords(); } finally { await client.query('ROLLBACK'); }
      console.log('PASS protected credentials match all 25 saved accounts, two hospitals, clinical/financial records and encrypted signatures.');
      return;
    }
    await requireEmpty();
    // Fresh fixture dates are required on initial apply; stale encrypted credentials are
    // never automatically reused for another installation.
    assert.ok(Math.abs(now.getTime() - new Date(envelope.payload.createdAt).getTime()) < 15 * 60 * 1000);
    for (const account of credentials) account.hash = await hashPassword(account.password);
    const journal = createDemoFileJournal({ attachmentRoot, credentialFile, storage, plan, credentials, key,
      protect: json => {
        const generated = JSON.parse(json);
        const projected = credentials.map(({ email, role, hospitalId, password }) => ({ email, role, hospitalId, password }));
        assert.equal(generated.format, 1);
        assert.deepEqual(generated.accounts, projected);
        return envelope.protected;
      },
    });
    await journal.preflight();
    await insertDemoRows(client, 'medcore', plan, credentials, key, journal, {
      rollback: journal.rollback,
      prepareCommit: async () => {
        await verifyRecords();
        await journal.prepareCommit();
        assert.equal(fs.readFileSync(credentialFile, 'utf8').trim(), envelope.protected);
      },
    });
    console.log('PASS offline demo transaction committed; encrypted credentials and private signature files saved.');
  });
}
if (require.main === module && process.argv.length === 3 && process.argv[2] === '--apply-hosted-fictional-demo') {
  require('./demo-hosted.cjs').runHostedDemo({ ROLES, TABLES, buildDemoPlan, demoSignatureBytes, insertDemoRows }).catch(error => {
    const known = new Set(['DEMO_SEED_CONFLICT','DEMO_OUTCOME_UNCERTAIN','DEMO_FILE_CLEANUP_FAILED','DEMO_CLOUD_NOT_EMPTY','DEMO_CLOUD_VERIFY_FAILED','23503','23505','23514','42501']);
    console.error('HOSTED DEMO STOPPED: ' + (known.has(error?.code) ? error.code : 'PREFLIGHT_OR_SEED_FAILURE') + '. No secrets logged. Inspect database and storage before retrying.');
    process.exitCode = 1;
  });
} else if (require.main === module && process.argv.length === 3 && ['--offline-plan','--apply-offline-container','--verify-offline-container'].includes(process.argv[2])) {
  runOfflineDemo(process.argv[2]).catch(error => {
    const known = new Set(['DEMO_SEED_CONFLICT','DEMO_CREDENTIAL_FILE_EXISTS','DEMO_ATTACHMENT_EXISTS','DEMO_DIRECTORY_REFUSED','DEMO_OUTCOME_UNCERTAIN','DEMO_FILE_CLEANUP_FAILED','23503','23505','23514','42501']);
    console.error('OFFLINE DEMO STOPPED: ' + (known.has(error?.code) ? error.code : 'PREFLIGHT_OR_SEED_FAILURE') + '. No credentials logged; preserve state and inspect before retrying.');
    process.exitCode = 1;
  });
} else if (require.main === module) {
  applyLocalDemo().then(() => console.log('STEP 4.4d LOCAL DEMO INITIALIZATION PASSED')).catch(error => {
    const known = new Set(['DEMO_LOCAL_OPT_IN_REQUIRED','DEMO_SEED_CONFLICT','DEMO_CREDENTIAL_FILE_EXISTS','DEMO_ATTACHMENT_EXISTS','DEMO_CREDENTIAL_PROTECTION_FAILED','DEMO_DIRECTORY_REFUSED','DEMO_OUTCOME_UNCERTAIN','DEMO_FILE_CLEANUP_FAILED','EADDRINUSE','23503','23505','23514','42501']);
    const code = known.has(error?.code) ? error.code : 'PREFLIGHT_OR_SEED_FAILURE';
    console.error('LOCAL DEMO INITIALIZATION STOPPED: ' + code + '. No secrets logged. Retain any existing credentials/files; inspect before retrying.');
    process.exitCode = 1;
  });
}
module.exports = { ROLES, TABLES, demoId, localDay, dayOffset, buildDemoPlan, createDemoCredentials, seedDemoFoundation, demoNotificationId, demoSignatureBytes };
