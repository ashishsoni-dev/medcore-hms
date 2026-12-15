import { OAuth2Client } from 'google-auth-library';
import { identityFromClaims, type GoogleConfig } from './google-policy';
import type { GoogleProvider } from './google-flow';
/** Provider exchanges and validates tokens server-side. Google tokens are never persisted or returned. */
export function googleProvider(config: GoogleConfig): GoogleProvider {
  const client = new OAuth2Client({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: config.redirectUri,
  });
  return async (code, verifier, nonce) => {
    try {
      // Bound the exchange request; no caller-supplied endpoints or redirects.
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: config.clientId,
          client_secret: config.clientSecret,
          redirect_uri: config.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: verifier,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) return null;
      const data: unknown = await response.json();
      if (
        !data ||
        typeof data !== 'object' ||
        !('id_token' in data) ||
        typeof data.id_token !== 'string' ||
        data.id_token.length > 16384
      )
        return null;
      const ticket = await client.verifyIdToken({
        idToken: data.id_token,
        audience: config.clientId,
      });
      return identityFromClaims(ticket.getPayload(), config, nonce);
    } catch {
      return null;
    }
  };
}
