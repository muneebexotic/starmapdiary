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

async function getUserFromToken(token) {
  if (!token) return null;
  const { data, error } = await baseClient.auth.getUser(token);
  if (error || !data.user) return null;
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
  createUserScopedClient,
  updatePasswordWithToken,
  revokeSession
};
