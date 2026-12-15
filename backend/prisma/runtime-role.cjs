const { withLocalClient, fail } = require('./local-db.cjs');
withLocalClient(async (client, { app }) => {
  await client.query('BEGIN');
  try {
    // format() quotes the random secret on the server; no credential is logged here.
    const existing = await client.query(
      "SELECT rolname FROM pg_roles WHERE rolname = 'medcore_app'",
    );
    const verb = existing.rowCount ? 'ALTER ROLE' : 'CREATE ROLE';
    const { rows } = await client.query(
      `SELECT format('${verb} medcore_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L', $1::text) AS ddl`,
      [app.password],
    );
    await client.query(rows[0].ddl);
    await client.query(`GRANT CONNECT ON DATABASE medcore TO medcore_app;
      GRANT USAGE ON SCHEMA public TO medcore_app;
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM medcore_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO medcore_app;
      REVOKE ALL ON TABLE "_prisma_migrations" FROM medcore_app;
      REVOKE INSERT, UPDATE, DELETE ON TABLE "Role" FROM medcore_app;
      REVOKE UPDATE, DELETE ON TABLE "ClinicalNote", "Vitals", "MedicationAdministration", "MedicalRecordAttachment", "LabResult", "LabApproval", "AuditLog", "StockMovement", "Allergy", "MedicationHistory", "Vaccination", "FamilyHistory", "PrescriptionItem" FROM medcore_app;
      REVOKE DELETE ON TABLE "MedicalRecord", "Prescription", "BedAllocation" FROM medcore_app;`);
    await client.query('COMMIT');
    console.log('Restricted local application role configured.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}).catch(fail);
