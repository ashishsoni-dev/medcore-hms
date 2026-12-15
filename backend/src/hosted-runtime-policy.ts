import type { AuthRuntime } from './auth/auth-runtime';

/** Read-only startup gates, before creating queues or serving the demo. */
export async function verifyHostedRuntime(runtime: Pick<AuthRuntime, 'db' | 'redis' | 'clinicalKey'>): Promise<void> {
  const key = runtime.clinicalKey;
  if (!key) throw new Error('Hosted clinical key required');
  await runtime.db.$transaction(async tx => {
    const [row] = await tx.$queryRaw<{ username: string; restricted: boolean }[]>`
      SELECT current_user AS username,
        NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) AS restricted
      FROM pg_roles WHERE rolname = current_user`;
    if (row?.username !== 'medcore_app' || row.restricted !== true)
      throw new Error('Restricted runtime role required');
    const [note] = await tx.$queryRaw<{ valid: boolean }[]>`
      SELECT length(pgp_sym_decrypt("noteCiphertext", ${key}::text)) > 0 AS valid
      FROM "ClinicalNote" LIMIT 1`;
    if (note?.valid !== true) throw new Error('Hosted seed encryption check failed');
  });
  const memory = await runtime.redis.info('memory');
  if (!/^maxmemory_policy:noeviction\r?$/m.test(memory)) throw new Error('Redis eviction policy unsafe');
}
