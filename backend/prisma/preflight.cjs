const { withLocalClient, fail } = require('./local-db.cjs');
withLocalClient(async (client, { owner }) => {
  if (process.env.DATABASE_URL && process.env.DATABASE_URL !== owner.toString())
    throw new Error('Conflicting inherited DATABASE_URL.');
  const { rows } = await client.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  if (!rows.length) {
    console.log('Confirmed empty MedCore local database.');
    return;
  }
  if (!rows.some((row) => row.tablename === '_prisma_migrations'))
    throw new Error('Unmanaged tables detected; do not apply migration.');
  const history = await client.query(
    'SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"',
  );
  const allowed = new Set([
    '20261210000100_initial',
    '20261210000200_native_integrity',
    '20261212000300_appointment_reminders',
    '20261212000400_emr_history_source',
    '20261212000500_prescription_snapshot',
    '20261212000600_ward_assignments',
    '20261212000700_admission_visit',
    '20261212000800_medication_administration',
    '20261213000900_notification_realtime',
  ]);
  if (
    !history.rows.length ||
    history.rows.some(
      (row) =>
        !allowed.has(row.migration_name) ||
        !row.finished_at ||
        row.rolled_back_at,
    )
  )
    throw new Error('Unexpected or unfinished migration history.');
  console.log('Existing MedCore migration history verified.');
}).catch(fail);
