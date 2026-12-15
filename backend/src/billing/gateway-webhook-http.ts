import type { AccountDatabase } from '../auth/account-challenges';
import { AuthHttpError, header, isJson, ok, type AuthRequest } from '../auth/http-policy';
import { MAX_GATEWAY_BODY_BYTES, type Gateway, type GatewayAdapters } from './gateway-adapters';
import { settleTestWebhook } from './gateway-settlement';

export interface WebhookHttpRequest extends AuthRequest {
  originalUrl: string;
  rawHeaders: string[];
}
export function webhookGateway(method: unknown, url: unknown): Gateway | null {
  if (method !== 'POST') return null;
  if (url === '/payments/webhook/stripe') return 'STRIPE';
  if (url === '/payments/webhook/razorpay') return 'RAZORPAY';
  return null;
}
function reject(status: number, code: string, message: string) {
  return { error: new AuthHttpError(status, code, message) } as const;
}
const badRequest = () => reject(400, 'VALIDATION_ERROR', 'Invalid webhook request.');
const browserHeaders = ['origin','cookie','authorization','x-csrf-token'];
const uniqueHeaders = ['content-type','content-length','transfer-encoding','content-encoding','content-transfer-encoding','stripe-signature','x-razorpay-signature'];

/** Only canonical server-to-server routes are exempt from browser CSRF. Check
 * Node's original header lines too: normalized headers can hide duplicates. */
export function webhookEnvelope(req: WebhookHttpRequest, method: Gateway): { signature: string } | ReturnType<typeof reject> {
  if (webhookGateway(req.method, req.originalUrl) !== method || webhookGateway(req.method, req.path) !== method || !Array.isArray(req.rawHeaders) || req.rawHeaders.length % 2 !== 0) return badRequest();
  const counts = new Map<string, number>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const present = (name: string) => req.headers[name] !== undefined || counts.has(name);
  if (browserHeaders.some(present)) return reject(403, 'FORBIDDEN', 'Browser credentials are not accepted by webhook routes.');
  if (uniqueHeaders.some(name => (counts.get(name) ?? 0) > 1)) return badRequest();
  if (!isJson(req.headers) || counts.get('content-type') !== 1 || present('content-encoding') || present('content-transfer-encoding')) return reject(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use uncompressed application/json.');
  const length = header(req.headers, 'content-length');
  if (present('content-length')) {
    if (!length || !/^[1-9][0-9]*$/.test(length) || counts.get('content-length') !== 1 || present('transfer-encoding')) return badRequest();
    if (Number(length) > MAX_GATEWAY_BODY_BYTES) return reject(413, 'INVALID_REQUEST', 'Webhook body exceeds the limit.');
  } else if (header(req.headers, 'transfer-encoding') !== 'chunked' || counts.get('transfer-encoding') !== 1) return badRequest();
  const name = method === 'STRIPE' ? 'stripe-signature' : 'x-razorpay-signature';
  const other = method === 'STRIPE' ? 'x-razorpay-signature' : 'stripe-signature';
  const signature = header(req.headers, name);
  if (present(other) || counts.get(name) !== 1 || !signature || signature.length > (method === 'STRIPE' ? 4096 : 64)) return badRequest();
  return { signature };
}

export async function receiveGatewayWebhook(db: AccountDatabase, adapters: GatewayAdapters, method: Gateway, req: WebhookHttpRequest, body: unknown) {
  const envelope = webhookEnvelope(req, method);
  if ('error' in envelope) throw envelope.error;
  if (!adapters[method]) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Payment verification unavailable.');
  // An already parsed JSON object is never acceptable, even if it could be
  // serialized to identical-looking JSON. Verification uses exact bytes.
  if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MAX_GATEWAY_BODY_BYTES) throw badRequest().error;
  const length = header(req.headers, 'content-length');
  if (length !== undefined && Number(length) !== body.length) throw badRequest().error;
  const context = req.authContext;
  if (!context) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
  await settleTestWebhook(db, adapters, method, body, envelope.signature, context);
  // Do not return payment IDs, invoice details or duplicate/settlement state.
  return ok({ accepted: true as const });
}
