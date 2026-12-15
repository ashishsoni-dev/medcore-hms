import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import type { AuthMode } from '../auth/auth-config';

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MedCore HMS API documentation</title><link rel="stylesheet" href="./docs-assets/swagger-ui.css"></head>
<body><main id="swagger-ui"></main><script src="./docs-assets/swagger-ui-bundle.js"></script><script src="./docs-assets/init.js"></script></body></html>`;
const initializer = `window.addEventListener('load', function () {
  window.ui = SwaggerUIBundle({url: './docs-json', dom_id: '#swagger-ui',
    supportedSubmitMethods: [], tryItOutEnabled: false, persistAuthorization: false,
    validatorUrl: null, queryConfigEnabled: false, filter: true, docExpansion: 'none',
    showExtensions: true, deepLinking: true});
});`;

/** Documentation is a read-only static reference, never a bypass of a resource route.
 * Production is opt-in. Only exact paths and GET/HEAD are handled. No CDN, credentials,
 * arbitrary file access, proxy, unsafe inline scripts or relaxed global security policy. */
export function apiDocumentation(mode: AuthMode, enabled: string | undefined) {
  if (enabled !== undefined && enabled !== 'true' && enabled !== 'false')
    throw new Error('Invalid MEDCORE_API_DOCS setting');
  if (enabled !== 'true' && (mode !== 'development' || enabled === 'false')) return undefined;
  const documentPath = join(__dirname, 'document.json');
  // nest start --watch can run before the full pnpm build; do not break existing dev startup.
  if (mode === 'development' && enabled === undefined && !existsSync(documentPath)) return undefined;
  const assetDir = dirname(require.resolve('swagger-ui-dist'));
  const document: unknown = JSON.parse(readFileSync(documentPath, 'utf8'));
  if (!document || typeof document !== 'object' || Array.isArray(document))
    throw new Error('Invalid API documentation build');
  const spec = JSON.stringify({ ...document, servers: [{ url: mode === 'production' ? '/api' : '/' }] });
  const assets = new Map<string, { type: string; body: string | Buffer }>([
    ['/api/docs', { type: 'text/html; charset=utf-8', body: page }],
    ['/api/docs-json', { type: 'application/json; charset=utf-8', body: spec }],
    ['/api/docs-assets/swagger-ui.css', { type: 'text/css; charset=utf-8', body: readFileSync(join(assetDir, 'swagger-ui.css')) }],
    ['/api/docs-assets/swagger-ui-bundle.js', { type: 'application/javascript; charset=utf-8', body: readFileSync(join(assetDir, 'swagger-ui-bundle.js')) }],
    ['/api/docs-assets/init.js', { type: 'application/javascript; charset=utf-8', body: initializer }],
  ]);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { next(); return; }
    if (req.path === '/api/docs/') { res.redirect(308, '/api/docs'); return; }
    const asset = assets.get(req.path);
    if (!asset) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', asset.type);
    res.status(200).send(asset.body);
  };
}
