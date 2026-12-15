import type { PrismaClient } from '../generated/prisma/client';

/** Keys come from protected server configuration. Never log arguments or query parameters. */
export async function encryptClinicalText(
  db: PrismaClient,
  plaintext: string,
  key: string,
): Promise<Uint8Array> {
  if (key.length < 32) throw new Error('Invalid encryption key');
  const [row] = await db.$queryRaw<{ value: Uint8Array }[]>`
    SELECT pgp_sym_encrypt(${plaintext}::text, ${key}::text, 'cipher-algo=aes256') AS value
  `;
  return row.value;
}

export async function decryptClinicalText(
  db: PrismaClient,
  ciphertext: Uint8Array,
  key: string,
): Promise<string> {
  if (key.length < 32) throw new Error('Invalid encryption key');
  const [row] = await db.$queryRaw<{ value: string }[]>`
    SELECT pgp_sym_decrypt(${ciphertext}::bytea, ${key}::text) AS value
  `;
  return row.value;
}
