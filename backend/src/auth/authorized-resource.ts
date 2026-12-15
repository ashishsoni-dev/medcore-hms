import type { CurrentUser } from '@medcore/types';
import type { AccountAuth } from './account-auth';
import type { AuthTransaction } from './account-challenges';
import { AuthHttpError, unauthorized } from './http-policy';
import { permits } from './rbac-policy';

/** Recheck current grants inside the same account-locked transaction as the resource query/write.
 * The guard alone does not authorize a particular record or mutation. */
export async function authorizedResource<T>(
  accounts: Pick<AccountAuth, 'authorized'>,
  token: unknown,
  permission: string,
  work: (tx: AuthTransaction, actor: CurrentUser) => Promise<T>,
): Promise<T> {
  const result = await accounts.authorized(token, async (tx, account) => {
    if (!permits(account.profile, permission))
      throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
    return { value: await work(tx, account.profile) };
  });
  if (!result) unauthorized();
  return result.value;
}
