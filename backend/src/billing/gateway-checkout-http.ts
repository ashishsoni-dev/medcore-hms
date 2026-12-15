import type { AccountDatabase } from '../auth/account-challenges';
import { authorizedResource } from '../auth/authorized-resource';
import { isAuthId } from '../auth/auth-secrets';
import { AuthHttpError, bearer, invalidRequest, ok, unauthorized, type AuthRequest } from '../auth/http-policy';
import type { GatewayAdapters } from './gateway-adapters';
import { beginTestCheckout, checkoutInput, checkoutPermission, demoCheckoutInput, resumeInput, resumeTestCheckout, simulateCheckout, type CheckoutAccess } from './gateway-checkout';

export type CheckoutHttpRequest = AuthRequest & { originalUrl: string };
type Runtime = {
  accounts: Parameters<typeof authorizedResource>[0];
  db: AccountDatabase;
  gateways: GatewayAdapters;
  demoPayments?: boolean;
};

/** The approved patient checkout route accepts exactly one of three disjoint
 * request bodies. The ordinary browser middleware and role guard remain in
 * force. All service calls reauthorize the same bearer inside each database
 * transaction; no provider work runs inside a request-wide transaction. */
export async function receiveTestCheckout(runtime: Runtime, id: string, req: CheckoutHttpRequest, raw: unknown) {
  if (!isAuthId(id) || req.method !== 'POST' || req.originalUrl !== `/invoices/${id}/checkout`) invalidRequest();
  const start = checkoutInput(raw);
  const resume = resumeInput(raw);
  const demo = demoCheckoutInput(raw);
  if (Number(!!start) + Number(!!resume) + Number(!!demo) !== 1) invalidRequest();
  const token = bearer(req.headers);
  if (!token) unauthorized();
  const context = req.authContext;
  if (!context) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
  const access: CheckoutAccess = work => authorizedResource(runtime.accounts, token, checkoutPermission, work);
  if (demo) {
    if (runtime.demoPayments !== true || Object.keys(runtime.gateways).length !== 0) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Simulated payments are disabled.');
    return ok(await simulateCheckout(access,id,raw,context));
  }
  if (start) return ok(await beginTestCheckout(access, runtime.db, runtime.gateways, id, start, context));
  return ok(await resumeTestCheckout(access, runtime.gateways, id, resume, context));
}
