// Isolated local documentation preview: no application controllers or database.
const { ExpressAdapter } = require('@nestjs/platform-express');
const helmet = require('helmet');
const { apiDocumentation } = require('../dist/openapi/serve.js');
const app = new ExpressAdapter().getInstance();
app.use(helmet({ strictTransportSecurity: false }));
app.use(apiDocumentation('development', 'true'));
app.use((_req, res) => res.status(404).end());
const server = app.listen(3002, '127.0.0.1', () => console.log('Swagger preview: http://127.0.0.1:3002/api/docs (Ctrl+C to stop)'));
server.on('error', () => { console.error('Swagger preview could not bind loopback port 3002.'); process.exitCode = 1; });
