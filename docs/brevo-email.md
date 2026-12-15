# Brevo transactional email — Phase 5

The offline stack remains provider-free: encrypted operator challenges, simulated notification delivery and the original nine-role accounts. This increment uses a native server-side HTTPS adapter with no new dependencies, migrations or endpoints. In a separately configured hosted fictional demonstration, it sends email verification codes, password reset/activation tokens and existing permitted notification templates through Brevo. It does not send real SMS, clinical details, uploaded files, or links containing credentials. The recovery page accepts the existing complete `challengeId.secret` token. The application still uses the existing authentication, challenge lifetime, resend, account, session, CSRF and tenant policies. Do not use real patient data.

## Hosted runtime settings (operator only)

Configure these values as deployment secrets/environment variables, not source files. Use the verified sender and a restricted Brevo API key with transactional email permissions only. Keep the account on the free plan. The allowlist is a comma-separated list of up to 20 canonical, consenting, reachable demo email addresses, without spaces, wildcards, duplicates or reserved `.invalid`, `.test`, `.example` or `.localhost` addresses. Do not copy the key or real email into this repository. API and worker services can receive only the relevant settings; processes that construct the shared AuthRuntime must have valid auth provider configuration if it is selected for them.

```
NODE_ENV=production
AUTH_EMAIL_PROVIDER=brevo
AUTH_EXTERNAL_ACTIVATION=approved-demo
AUTH_DEMO_MODE=true
NOTIFICATION_EMAIL_PROVIDER=brevo
NOTIFICATION_EXTERNAL_ACTIVATION=approved-demo
NOTIFICATION_SMS_PROVIDER=offline
NOTIFICATION_DEMO_MODE=false
NOTIFICATION_BREVO_DEMO_FALLBACK=true
BREVO_FROM_EMAIL=<verified-sender-email>
BREVO_ALLOWED_RECIPIENTS=<approved-test-email>
BREVO_API_KEY=<restricted-secret>
```

These are supplemental settings: the existing independently generated authentication secrets, HTTPS origin, authenticated TLS Redis, restricted database role, clinical encryption key and other production configuration are still mandatory. No hosting or production deployment is implied by the adapter test. Do not use `NEXT_PUBLIC_MEDCORE_LOCAL_DEMO=true` for the hosted frontend. Use the approved same-origin HTTPS proxy architecture for the API.

### Delivery routing and limitations

- Explicit production mode and activation are mandatory for real sends. Unset/offline provider selections require no Brevo credentials. Development cannot activate external sends. Offline images and compose services explicitly select offline auth and notification delivery.
- Approved reachable addresses receive actual email. In the optional hosted auth demo, reserved `.invalid` email accounts and phone challenges use the encrypted restricted operator inbox. Unapproved real addresses cannot use the local inbox; registration and new staff invitations fail before creating an undeliverable account, and recovery stays generic. Resend of an existing challenge still uses its original account contact. No authentication challenge secret appears in a browser response, source, or application log. The provider necessarily receives email content; use only consenting participants and fictional data. A verified provider acknowledgement is not proof of inbox delivery.
- The optional hosted notification hybrid flag is allowed only with Brevo email, offline SMS, global notification simulation disabled and explicit production mode. Fresh eligible `.invalid` email deliveries and eligible SMS are recorded through the existing labelled simulation path. Approved reachable recipients use the actual Brevo adapter. Unapproved real addresses, unavailable contacts and provider failures are not turned into successful simulations. Previous failed, unavailable or reserved attempts are not relabelled or replayed as simulated. In-app authorization and event/source/recipient checks remain unchanged.
- The API uses a fixed HTTPS URL, one exact recipient per request, plain-text templates, no redirects, a ten-second abort deadline and a 16 KiB response cap. A documented HTTP 201 receipt with a valid message ID is required. Only a hash of the provider reference is stored for background notifications. No automatic retries for Brevo, even on rate limits, quota exhaustion or ambiguous acceptance; avoid duplicate sends. Use the existing authorized resend workflow after its cooldown for a failed auth challenge. A provider error can leave an account saved but not yet verified or activated; do not repeatedly register the same email. Check provider availability and retry through the normal challenge/activation flow.
- Provider free quota and recipient restrictions still apply. Delivery can be blocked or delayed by the provider; no delivery webhooks are implemented. The Gmail sender may be rewritten by Brevo. Real sends are intended only for approved, controlled review participants. Existing `@example.invalid` role emails and offline credentials remain unchanged. Their email recovery is operator-assisted in the hosted demo; they cannot receive real email at these fictional addresses. The hosted demo is not a real hospital deployment.

## Testing

The backend test `tests/brevo-email.test.cjs` uses injected provider responses and no network. It verifies activation, recipient allowlist, exact requests, receipt validation, sanitized failures, challenge messages and offline encryption. Existing notification and auth tests remain applicable. `tests/external-delivery.test.cjs` includes hybrid simulation tests. Build and run the complete backend/frontend checks and CI before committing. No dependency install or database migration is required by this patch.

For a private live adapter smoke test, set the two provider activation settings and the three Brevo environment values temporarily, with the verified sender as the sole allowed recipient. Run `pnpm --filter @medcore/backend exec node scripts/check-brevo-live.cjs --approved-self-test`. It sends exactly two fictional messages: one OTP-format message through the auth adapter (not a valid code for any account), and one generic notification through the notification adapter. It does not access the database or Redis. Confirm both emails in the intended inbox, then remove the temporary secrets. Do not paste keys, tokens, or screenshots containing them into chat or GitHub. Full hosted registration, recovery, staff activation, notification dispatch, retry behavior and production environment verification remain separate deployment tests.

Official API contract: https://developers.brevo.com/reference/send-transac-email
