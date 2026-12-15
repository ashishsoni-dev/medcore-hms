import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

/** Use a restricted runtime login, not the migration owner. */
export function createDatabaseClient(connectionString: string): PrismaClient {
  if (!connectionString) {
    throw new Error('Application database configuration is missing');
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
