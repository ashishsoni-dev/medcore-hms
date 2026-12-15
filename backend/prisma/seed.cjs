const { withLocalClient, fail } = require('./local-db.cjs');
const roles = [
  ['SUPER_ADMIN', 'Super Admin'],
  ['HOSPITAL_ADMIN', 'Hospital Admin'],
  ['DOCTOR', 'Doctor'],
  ['NURSE', 'Nurse'],
  ['RECEPTIONIST', 'Receptionist'],
  ['LAB_TECHNICIAN', 'Lab Technician'],
  ['PHARMACIST', 'Pharmacist'],
  ['ACCOUNTANT', 'Accountant'],
  ['PATIENT', 'Patient'],
];
const hospitals = [
  [
    '10000000-0000-4000-8000-000000000001',
    'MedCore Fictional Hospital A',
    'Demo City A',
  ],
  [
    '10000000-0000-4000-8000-000000000002',
    'MedCore Fictional Hospital B',
    'Demo City B',
  ],
];
withLocalClient(async (client) => {
  await client.query('BEGIN');
  try {
    for (const [code, name] of roles)
      await client.query(
        'INSERT INTO "Role" ("code", "name") VALUES ($1::"RoleCode", $2) ON CONFLICT ("code") DO NOTHING',
        [code, name],
      );
    for (const [i, [id, name, city]] of hospitals.entries()) {
      await client.query(
        'INSERT INTO "Hospital" ("id", "name", "updatedAt") VALUES ($1, $2, now()) ON CONFLICT ("id") DO NOTHING',
        [id, name],
      );
      await client.query(
        `INSERT INTO "Address" ("id", "hospitalId", "kind", "line1", "city", "state", "postalCode", "country", "updatedAt") VALUES ($1, $2, 'HOSPITAL', 'Fictional Demo Address', $3, 'Demo State', '000000', 'India', now()) ON CONFLICT DO NOTHING`,
        [`20000000-0000-4000-8000-00000000000${i + 1}`, id, city],
      );
      for (const [j, dept] of ['General Medicine', 'Cardiology'].entries()) {
        await client.query(
          'INSERT INTO "Department" ("id", "hospitalId", "name", "updatedAt") VALUES ($1, $2, $3, now()) ON CONFLICT DO NOTHING',
          [`30000000-0000-4000-8000-0000000000${i + 1}${j + 1}`, id, dept],
        );
      }
      // Fictional catalogue entries only for the two fixed seeded hospitals. No stock or real medication/dose claims.
      for (const [j, medicine] of [
        ['Fictional Demo Tablet', 'TABLET'],
        ['Fictional Demo Syrup', 'SYRUP'],
      ].entries()) {
        await client.query(
          'INSERT INTO "Medicine" ("id", "hospitalId", "name", "form", "category", "updatedAt") SELECT $1::uuid, $2::uuid, $3::text, $4::"MedicineForm", $6::text, now() WHERE EXISTS (SELECT 1 FROM "Hospital" WHERE "id"=$2::uuid AND "name"=$5) ON CONFLICT DO NOTHING',
          [
            `40000000-0000-4000-8000-0000000000${i + 1}${j + 1}`,
            id,
            medicine[0],
            medicine[1],
            name,
            'Fictional demo',
          ],
        );
      }
    }
    await client.query('COMMIT');
    console.log(
      'Nine roles and two fictional hospital foundations seeded with demo medicine catalogue (idempotent; no login accounts or stock).',
    );
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}).catch(fail);
