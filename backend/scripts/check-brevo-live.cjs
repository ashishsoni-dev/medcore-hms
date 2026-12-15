const { randomUUID, randomBytes, randomInt } = require('node:crypto');
const { authBrevoMailer } = require('../dist/notifications/brevo-email.js');
const { LocalDelivery } = require('../dist/auth/local-delivery.js');
const { deliveryTransports } = require('../dist/notifications/delivery-providers.js');
const { notificationSubject, notificationText } = require('../dist/notifications/delivery-templates.js');
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--approved-self-test') throw new Error('Explicit self-test required');
  const env = process.env;
  const email = env.BREVO_FROM_EMAIL;
  if (!email || env.BREVO_ALLOWED_RECIPIENTS !== email) throw new Error('Self-test requires sender as sole recipient');
  const mailer = authBrevoMailer('production', env);
  const transport = deliveryTransports('production', env).EMAIL;
  if (!mailer || !transport || env.NOTIFICATION_EMAIL_PROVIDER !== 'brevo') throw new Error('Brevo must be selected for both paths');
  const localForbidden = async () => { throw new Error('No local inbox in self-test'); };
  const delivery = new LocalDelivery({ mode: 'production', challengeSecret: randomBytes(32) }, { get: localForbidden, eval: localForbidden }, mailer);
  const fixture = { purpose: 'EMAIL_VERIFICATION', contact: email, challengeId: randomUUID(), secret: String(randomInt(0,1000000)).padStart(6,'0'), expiresAt: new Date(Date.now()+600000) };
  // This randomly generated code is not connected to any account or database.
  await delivery.send(fixture);
  console.log('PASS: Brevo accepted fictional OTP through MedCore auth adapter');
  const result = await transport({ id: randomUUID(), channel: 'EMAIL', to: email, subject: notificationSubject, text: notificationText });
  if (result.status !== 'accepted') throw new Error('Notification not accepted');
  console.log('PASS: Brevo accepted MedCore notification adapter message');
  console.log('Check inbox for both messages. This is not a live account verification or password reset.');
}
main().catch(() => { console.error('Brevo adapter self-test failed. No provider secrets or response details logged.'); process.exitCode = 1; });
