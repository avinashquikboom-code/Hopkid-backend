/**
 * Sign-in with Google. The client ID is set once, on the Integrations page of the ecommerce admin, and
 * is shared by every panel. Without a client ID that is switched on, the panels show no Google button.
 */
const { OAuth2Client } = require('google-auth-library');
const { main } = require('../../database');
const { logger } = require('../../common/logging');
const { ApiError, badRequest, notFound, unauthorized } = require('../../common/http/errors');

const PROVIDER = 'google_signin';
const CLIENT_ID = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

const google = new OAuth2Client();

async function clientId() {
  const row = await main.ecomIntegration.findUnique({ where: { provider: PROVIDER } });
  const id = String(row?.publicConfig?.clientId || '');
  return row?.isEnabled && CLIENT_ID.test(id) ? id : null;
}

/** What a sign-in page needs to know. The client ID is public by design. */
async function publicConfig() {
  const id = await clientId();
  return { enabled: Boolean(id), clientId: id };
}

/** Checks the ID token that Google gave the browser, and answers whose it is. */
async function verifyCredential(credential) {
  const audience = await clientId();
  if (!audience) throw notFound('Google sign-in is not set up.', { code: 'GOOGLE_SIGN_IN_OFF' });
  if (typeof credential !== 'string' || !credential || credential.length > 5000) throw badRequest('The answer of Google is missing. Please try again.');

  let certs;
  try {
    ({ certs } = await google.getFederatedSignonCertsAsync());
  } catch (err) {
    logger.warn('The keys of Google could not be read', { category: 'AUTH', errorMessage: err.message });
    throw new ApiError(503, 'Google cannot be reached right now. Please sign in with your password.');
  }
  let claims;
  try {
    claims = (await google.verifySignedJwtWithCertsAsync(credential, certs, audience, ISSUERS)).getPayload();
  } catch {
    throw unauthorized('Google could not confirm this sign-in. Please try again.');
  }
  const email = String(claims.email || '').trim().toLowerCase();
  return {
    id: claims.sub,
    email,
    // Google only vouches for the owner of Gmail and Google Workspace addresses. Any other address
    // may have changed hands since Google checked it.
    ownsEmail: claims.email_verified === true && (email.endsWith('@gmail.com') || Boolean(claims.hd)),
  };
}

module.exports = { PROVIDER, CLIENT_ID, publicConfig, verifyCredential };
