import dotenv from 'dotenv';
import { defineConfig } from 'prisma/config';

const local = dotenv.config();
if (
  local.parsed?.DATABASE_URL &&
  local.parsed.DATABASE_URL !== process.env.DATABASE_URL
) {
  throw new Error(
    'DATABASE_URL conflicts with backend/.env; refusing to connect.',
  );
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'node prisma/seed.cjs' },
  datasource: { url: process.env.DATABASE_URL },
});
