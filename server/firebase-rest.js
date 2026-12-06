const IDENTITY_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';

export class FirebaseRestError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = 'FirebaseRestError';
    this.statusCode = statusCode;
  }
}

function firebaseApiKey(explicitApiKey) {
  const key = explicitApiKey || process.env.FIREBASE_WEB_API_KEY || 'AIzaSyDcDlz44ddsdxe6P5XsyISu54Xs4PURd5g';
  if (!key) {
    throw new FirebaseRestError(
      'Google sign-in is not configured on the multiplayer server. Set FIREBASE_WEB_API_KEY.',
      503
    );
  }
  return key;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function firebaseErrorMessage(payload, fallback) {
  const message = payload?.error?.message;
  return typeof message === 'string' && message.length <= 180 ? message : fallback;
}

/** Validate a Firebase Authentication ID token against the configured Firebase project. */
export async function verifyFirebaseIdToken(idToken, options = {}) {
  if (typeof idToken !== 'string' || idToken.length < 100 || idToken.length > 16_384) {
    throw new FirebaseRestError('A valid Firebase ID token is required.', 401);
  }

  const key = firebaseApiKey(options.apiKey);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new FirebaseRestError('Server-side fetch is unavailable.', 500);
  }

  let response;
  try {
    response = await fetchImpl(
      `${IDENTITY_TOOLKIT_BASE}/accounts:lookup?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(10_000),
      }
    );
  } catch {
    throw new FirebaseRestError('Could not contact Firebase Authentication. Please retry.', 502);
  }

  const payload = await readJson(response);
  const user = payload?.users?.[0];
  if (!response.ok || !user?.localId) {
    throw new FirebaseRestError(
      firebaseErrorMessage(payload, 'Firebase ID token is invalid or expired.'),
      response.status === 429 ? 429 : 401
    );
  }

  return {
    uid: String(user.localId),
    email: typeof user.email === 'string' ? user.email.trim().toLowerCase() : '',
    emailVerified: Boolean(user.emailVerified),
    displayName: typeof user.displayName === 'string' ? user.displayName : '',
  };
}

/** Remove the user's Realtime Database subtree and Firebase Auth identity. */
export async function deleteFirebaseIdentity(idToken, expectedUid, options = {}) {
  const identity = await verifyFirebaseIdToken(idToken, options);
  if (!expectedUid || identity.uid !== expectedUid) {
    throw new FirebaseRestError('The Firebase account does not match the signed-in Chess Knockz account.', 403);
  }

  const databaseUrl = (options.databaseUrl || process.env.FIREBASE_DATABASE_URL || '').replace(/\/+$/, '');
  if (!databaseUrl) {
    throw new FirebaseRestError(
      'Firebase account deletion is not configured on the server. Set FIREBASE_DATABASE_URL.',
      503
    );
  }

  let parsedDatabaseUrl;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new FirebaseRestError('FIREBASE_DATABASE_URL is not a valid URL.', 503);
  }
  if (parsedDatabaseUrl.protocol !== 'https:') {
    throw new FirebaseRestError('FIREBASE_DATABASE_URL must use HTTPS.', 503);
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const profileUrl = new URL(`${databaseUrl}/users/${encodeURIComponent(identity.uid)}.json`);
  profileUrl.searchParams.set('auth', idToken);

  let profileResponse;
  try {
    profileResponse = await fetchImpl(profileUrl, {
      method: 'DELETE',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new FirebaseRestError('Could not remove the Firebase profile data. Please retry.', 502);
  }
  if (!profileResponse.ok) {
    const details = await readJson(profileResponse);
    throw new FirebaseRestError(
      firebaseErrorMessage(details, 'Firebase profile data could not be deleted. Check Realtime Database rules.'),
      502
    );
  }

  let authResponse;
  try {
    const key = firebaseApiKey(options.apiKey);
    authResponse = await fetchImpl(
      `${IDENTITY_TOOLKIT_BASE}/accounts:delete?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(10_000),
      }
    );
  } catch {
    throw new FirebaseRestError('Could not delete the Firebase Authentication account. Please retry.', 502);
  }

  if (!authResponse.ok) {
    const details = await readJson(authResponse);
    throw new FirebaseRestError(
      firebaseErrorMessage(details, 'Firebase Authentication account deletion failed. Please retry.'),
      502
    );
  }

  return { uid: identity.uid, email: identity.email };
}
