// Explicit private operator workflow. Never run with a transcript or share the output.
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis } = require('../dist/auth/auth-redis.js');
const { LocalDelivery, localDeliveryAvailable } = require('../dist/auth/local-delivery.js');
const { authBrevoMailer } = require('../dist/notifications/brevo-email.js');
const {
  normalizeEmail,
  normalizePhone,
} = require('../dist/auth/account-input.js');
async function main() {
  const mode = process.env.NODE_ENV;
  if (mode !== 'development' && mode !== 'production') throw new Error('Explicit mode required');
  // Hosted secrets may only be read by an interactive server operator, not CI or a pipe.
  if (mode === 'production' && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new Error('Private interactive terminal required');
  const [kind, raw, ...extra] = process.argv.slice(2);
  const purpose = {
    email: 'EMAIL_VERIFICATION',
    phone: 'PHONE_VERIFICATION',
    reset: 'PASSWORD_RESET',
    invite: 'STAFF_INVITATION',
  }[kind];
  if (!purpose || !raw || extra.length)
    throw new Error('Usage: auth:read-local email|phone|reset|invite contact');
  const contact =
    purpose === 'PHONE_VERIFICATION'
      ? normalizePhone(raw)
      : normalizeEmail(raw);
  if (!contact) throw new Error('Invalid contact');
  const config = loadAuthConfig(mode);
  if (!localDeliveryAvailable(config)) throw new Error('Demonstration inbox disabled');
  const redis = await connectAuthRedis(config);
  try {
    const delivery = await new LocalDelivery(config, redis, authBrevoMailer(mode, process.env)).read(
      purpose,
      contact,
    );
    if (!delivery) {
      console.log('No unexpired local delivery found.');
      process.exitCode = 1;
      return;
    }
    // A private inbox result, NOT server logging; do not paste this output into chat.
    console.log('PRIVATE LOCAL DELIVERY — DO NOT SHARE');
    console.log(
      purpose === 'PASSWORD_RESET' || purpose === 'STAFF_INVITATION'
        ? `${purpose === 'STAFF_INVITATION' ? 'Activation' : 'Reset'} token: ${delivery.challengeId}.${delivery.secret}`
        : `Challenge: ${delivery.challengeId}\nOTP: ${delivery.secret}`,
    );
    console.log(`Expires: ${delivery.expiresAt.toISOString()}`);
  } finally {
    if (redis.isOpen) redis.destroy();
  }
}
main().catch(() => {
  console.error('Local inbox unavailable or invalid input. No secrets logged.');
  process.exitCode = 1;
});
