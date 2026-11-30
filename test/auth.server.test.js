const test = require("node:test");
const assert = require("node:assert/strict");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://localhost";
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "anon";

const supabase = require("../src/lib/supabase");
const { sendDataError } = require("../src/middleware/auth");

const jwt = (secondsFromNow) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const nonce = Math.random().toString(36).slice(2);
  return `${b64({ alg: "HS256" })}.${b64({ sub: "u1", nonce, exp: Math.floor(Date.now() / 1000) + secondsFromNow })}.sig`;
};

function stubGetUser() {
  const calls = [];
  supabase.baseClient.auth.getUser = async (token) => {
    calls.push(token);
    return { data: { user: { id: "u1", email: "a@b.c" } }, error: null };
  };
  return calls;
}

test("a verified token is remembered, so the next request skips Supabase Auth", async () => {
  const calls = stubGetUser();
  const token = jwt(3600);
  assert.equal((await supabase.getUserFromToken(token)).id, "u1");
  assert.equal((await supabase.getUserFromToken(token)).id, "u1");
  assert.equal(calls.length, 1);
});

test("signing out forgets the token", async () => {
  const calls = stubGetUser();
  const token = jwt(3600);
  await supabase.getUserFromToken(token);
  supabase.forgetToken(token);
  await supabase.getUserFromToken(token);
  assert.equal(calls.length, 2);
});

test("a token in its last seconds is refused, so the browser renews first", async () => {
  const calls = stubGetUser();
  assert.equal(await supabase.getUserFromToken(jwt(5)), null);
  assert.equal(calls.length, 0);
});

test("a refused token is never remembered", async () => {
  const calls = [];
  supabase.baseClient.auth.getUser = async (token) => {
    calls.push(token);
    return { data: { user: null }, error: { message: "bad" } };
  };
  const token = jwt(3600);
  assert.equal(await supabase.getUserFromToken(token), null);
  assert.equal(await supabase.getUserFromToken(token), null);
  assert.equal(calls.length, 2);
});

function fakeRes() {
  return {
    statusCode: 0,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("the database turning a token away reaches the browser as 401, so it renews", () => {
  for (const error of [{ code: "PGRST301", message: "JWT expired" }, { message: "JWT expired" }, { code: "PGRST303" }]) {
    const res = fakeRes();
    sendDataError({ auth: { token: "t" } }, res, error);
    assert.equal(res.statusCode, 401);
  }
});

test("other data errors stay 400 with their message", () => {
  const res = fakeRes();
  sendDataError({}, res, { code: "23514", message: "check constraint violated" });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "check constraint violated");
});
