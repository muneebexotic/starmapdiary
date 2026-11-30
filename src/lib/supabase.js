const { createClient } = require("@supabase/supabase-js");
const { env } = require("../config/env");

// Sign-up is requested here but the confirmation link is opened over in the reader's browser,
// so the two halves of a PKCE exchange would never meet: the verifier would be stranded on this
// server. Implicit flow hands the finished session to the browser in the URL fragment instead,
// which is the half the frontend can actually pick up. Password recovery links work the same way.
const baseClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
  auth: { persistSession: false, autoRefreshToken: false, flowType: "implicit" }
});

function getBearerToken(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return null;
  return auth.slice("Bearer ".length).trim();
}

// Every API call used to ask Supabase Auth who a token belongs to, which put a network round trip
// in front of everything, including flipping a switch. A verified token is remembered for a
// minute (never past its own expiry). That opens no new hole: the database accepts the same
// token on its signature alone until it expires anyway, and signing out drops it from here.
const VERIFIED_TTL_MS = 60 * 1000;
// A token this close to expiry is refused outright, so the browser renews before it starts a
// request rather than having the database turn it away halfway through.
const EXPIRY_MARGIN_MS = 15 * 1000;
const MAX_VERIFIED = 1000;
const verified = new Map();

function tokenExpiryMs(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
    return Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch (_error) {
    return null;
  }
}

function forgetToken(token) {
  if (token) verified.delete(token);
}

async function getUserFromToken(token) {
  if (!token) return null;

  const now = Date.now();
  const expiry = tokenExpiryMs(token);
  if (expiry !== null && expiry - now < EXPIRY_MARGIN_MS) {
    verified.delete(token);
    return null;
  }

  const hit = verified.get(token);
  if (hit && hit.until > now) return hit.user;
  if (hit) verified.delete(token);

  const { data, error } = await baseClient.auth.getUser(token);
  if (error || !data.user) return null;

  if (verified.size >= MAX_VERIFIED) verified.delete(verified.keys().next().value);
  verified.set(token, {
    user: data.user,
    until: Math.min(now + VERIFIED_TTL_MS, expiry === null ? Infinity : expiry - EXPIRY_MARGIN_MS)
  });
  return data.user;
}

function createUserScopedClient(token) {
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
}

// supabase-js only updates a user through a session it holds itself, and this server holds none:
// the token arrives on each request. GoTrue's own endpoint takes the token directly, so call it.
async function updatePasswordWithToken(token, password) {
  let response;
  try {
    response = await fetch(`${env.supabaseUrl}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: env.supabaseAnonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ password })
    });
  } catch (error) {
    return { error: { status: 502, code: "unreachable", message: error.message } };
  }

  if (response.ok) return { error: null };

  const body = await response.json().catch(() => ({}));
  return {
    error: {
      status: response.status,
      code: body.error_code || body.code || "",
      message: body.msg || body.message || body.error_description || "Could not update the password."
    }
  };
}

// Ends this one session on Supabase's side, so its refresh token stops working. Other devices
// stay signed in.
async function revokeSession(token) {
  if (!token) return;
  forgetToken(token);
  try {
    await baseClient.auth.admin.signOut(token, "local");
  } catch (_error) {
    // Already gone, or Supabase unreachable. Either way the browser forgets it.
  }
}

module.exports = {
  baseClient,
  getBearerToken,
  getUserFromToken,
  forgetToken,
  createUserScopedClient,
  updatePasswordWithToken,
  revokeSession
};
