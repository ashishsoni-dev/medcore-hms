import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { observeHttpFailure } from '../observability/safe-log';
import { MAX_GATEWAY_BODY_BYTES } from '../billing/gateway-adapters';
import { webhookGateway, webhookEnvelope, type WebhookHttpRequest } from '../billing/gateway-webhook-http';
import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { apiDocumentation } from '../openapi/serve';
import { AppModule } from '../app.module';
import { AuthRuntime } from './auth-runtime';
import { takeRateLimit } from './auth-redis';
import { MAX_SIGNATURE_BYTES } from '../prescriptions/prescription-policy';
import {
  MAX_ATTACHMENT_BYTES,
  multipartType,
  uploadPath,
} from '../medical-records/attachment-storage';
import {
  AuthHttpError,
  errorBody,
  header,
  isJson,
  type AuthResponse,
} from './http-policy';

@Catch()
class SafeHttpErrors implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<AuthResponse>();
    if (exception instanceof AuthHttpError) {
      response
        .status(exception.status)
        .json(errorBody(exception.code, exception.message));
      return;
    }
    const parser =
      exception && typeof exception === 'object'
        ? (exception as { type?: unknown; status?: unknown })
        : null;
    const parserStatus =
      parser?.type === 'entity.parse.failed'
        ? 400
        : parser?.type === 'entity.too.large'
          ? 413
          : parser?.type === 'encoding.unsupported' ||
              parser?.type === 'charset.unsupported'
            ? 415
            : 0;
    const status =
      exception instanceof HttpException ? exception.getStatus() : parserStatus;
    if (status >= 400 && status < 500) {
      response
        .status(status)
        .json(
          errorBody(
            status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
            status === 404 ? 'Resource not found.' : 'Invalid request.',
          ),
        );
      return;
    }
    response
      .status(503)
      .json(
        errorBody('SERVICE_UNAVAILABLE', 'Authentication service unavailable.'),
      );
  }
}
export async function createAuthApplication(
  runtime: AuthRuntime,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.withAuth(runtime),
    { logger: false, bodyParser: false, abortOnError: false },
  );
  app.set('trust proxy', false); // do not honor attacker-supplied forwarding headers
  app.use(
    helmet({
      strictTransportSecurity:
        runtime.config.mode === 'production' ? undefined : false,
    }),
  );
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => callback(null, origin === runtime.config.allowedOrigin),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    exposedHeaders: ['Retry-After', 'X-Request-Id'],
    maxAge: 600,
  });
  app.use((req: WebhookHttpRequest, res: AuthResponse & Pick<ServerResponse, 'statusCode' | 'once'>, next: () => void) => {
    const requestId = randomUUID();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Request-Id', requestId);
    observeHttpFailure(res, requestId);
    void (async () => {
      const ip = req.socket.remoteAddress;
      if (!ip) throw new Error('Missing client IP');
      req.authContext = { ip, requestId };
      const rate = await takeRateLimit(
        runtime.redis,
        runtime.config,
        'api',
        ip,
      );
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        res.status(429).json(errorBody('RATE_LIMITED', 'Too many requests.'));
        return;
      }
      const path = req.path.toLowerCase();
      if (
        path === '/csrf' ||
        path === '/csrf/' ||
        path === '/auth' ||
        path.startsWith('/auth/')
      ) {
        const authRate = await takeRateLimit(
          runtime.redis,
          runtime.config,
          'auth',
          ip,
        );
        if (!authRate.allowed) {
          res.setHeader('Retry-After', String(authRate.retryAfterSeconds));
          res.status(429).json(errorBody('RATE_LIMITED', 'Too many requests.'));
          return;
        }
      }
      const gateway = webhookGateway(req.method, req.originalUrl);
      if (gateway) {
        const envelope = webhookEnvelope(req, gateway);
        if ('error' in envelope) {
          const e = envelope.error;
          res.status(e.status).json(errorBody(e.code, e.message));
          return;
        }
        if (!runtime.gateways[gateway]) {
          res.status(503).json(errorBody('SERVICE_UNAVAILABLE', 'Payment verification unavailable.'));
          return;
        }
        next();
        return;
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        if (
          header(req.headers, 'origin') !== runtime.config.allowedOrigin ||
          !runtime.csrf.valid(req.headers)
        ) {
          res
            .status(403)
            .json(
              errorBody('CSRF_DENIED', 'Invalid request origin or CSRF token.'),
            );
          return;
        }
        const signatureUpload =
          /^\/doctors\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/signature$/.test(
            path,
          );
        if (
          req.method === 'POST' &&
          (uploadPath.test(path) || signatureUpload)
        ) {
          const length = header(req.headers, 'content-length');
          if (
            !multipartType(header(req.headers, 'content-type')) ||
            header(req.headers, 'content-encoding') !== undefined
          ) {
            res
              .status(415)
              .json(
                errorBody('UNSUPPORTED_MEDIA_TYPE', 'Use multipart/form-data.'),
              );
            return;
          }
          if (
            length !== undefined &&
            (!/^\d+$/.test(length) ||
              Number(length) >
                (signatureUpload ? MAX_SIGNATURE_BYTES : MAX_ATTACHMENT_BYTES) +
                  65536)
          ) {
            res
              .status(413)
              .json(
                errorBody('INVALID_REQUEST', 'File exceeds the upload limit.'),
              );
            return;
          }
        } else if (!isJson(req.headers)) {
          res
            .status(415)
            .json(errorBody('UNSUPPORTED_MEDIA_TYPE', 'Use application/json.'));
          return;
        }
      }
      next();
    })().catch(() => {
      res
        .status(503)
        .json(
          errorBody(
            'SERVICE_UNAVAILABLE',
            'Authentication service unavailable.',
          ),
        );
    });
  });
  const docs = apiDocumentation(runtime.config.mode, process.env.MEDCORE_API_DOCS);
  if (docs) app.use(docs);
  // The raw parser consumes only the two exact POST routes before JSON parsing.
  // It has its own bounded size and rejects compressed payloads. All ordinary
  // requests retain the existing 16kb JSON limit and browser CSRF middleware.
  app.useBodyParser('raw', {
    type: (req: IncomingMessage) => webhookGateway(req.method, req.url) !== null,
    limit: MAX_GATEWAY_BODY_BYTES,
    inflate: false,
  });
  app.useBodyParser('json', { limit: '16kb' });
  app.useGlobalFilters(new SafeHttpErrors());
  return app;
}
