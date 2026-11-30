// Fills an existing account with a few months of sample entries, for working on the galaxy and
// the streak locally. Writes straight to Supabase with the service-role key, because the API
// (rightly) refuses to back-date entries.
//
//   SEED_EMAIL=you@example.com SEED_PASSWORD=... npm run seed
//
// Never point this at an account you care about: it adds rows, it doesn't replace them.

require("dotenv").config({ quiet: true });
const { createClient } = require("@supabase/supabase-js");

const EMAIL = process.env.SEED_EMAIL;
const PASSWORD = process.env.SEED_PASSWORD;
const DAYS = Number(process.env.SEED_DAYS || 90);
const SKIP_CHANCE = 0.18;

for (const name of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) {
  if (!process.env[name]) {
    console.error(`${name} is missing from .env.`);
    process.exit(1);
  }
}
if (!EMAIL || !PASSWORD) {
  console.error("Set SEED_EMAIL and SEED_PASSWORD to the account to fill.");
  process.exit(1);
}

const thoughts = [
  "Today I felt grounded after a long walk and I want to keep this calm energy.",
  "I keep overthinking one conversation and I am not sure why it still bothers me.",
  "Small win: I finished a task I had postponed for weeks.",
  "I felt anxious before the meeting but it went better than expected.",
  "I am grateful for how supportive my friends have been this month.",
  "Why do I judge myself so harshly when I am learning something new?",
  "I miss home more than usual tonight.",
  "I noticed I focus better when I plan only three priorities.",
  "I am excited about the direction this project is taking.",
  "I felt drained all afternoon and could not explain it.",
  "I learned that saying no can also be a form of self-respect.",
  "I am proud that I stayed consistent even when motivation dropped.",
  "I felt lonely in a crowded room today.",
  "What if progress is just repeating small actions on hard days?",
  "I had a genuinely peaceful morning with no rush.",
  "I keep worrying about outcomes I cannot control.",
  "I am thankful for a quiet evening and a clear mind.",
  "I snapped at someone and regret it now.",
  "I realized I need better boundaries with my time.",
  "Today felt bright and full of momentum.",
  "I am carrying stress in my body and should slow down.",
  "I found joy in a tiny routine: tea, notes, and music.",
  "I wonder what version of me this season is shaping.",
  "I felt stuck but still showed up, and that counts.",
  "I am hopeful after seeing steady improvements this week.",
  "I felt overwhelmed by how many decisions needed my attention.",
  "I noticed comparison steals energy from my own progress.",
  "I laughed a lot today and it felt like a reset.",
  "I am afraid of failing publicly, even when I prepare well.",
  "I learned that rest is productive when used intentionally.",
  "I felt calm after writing everything down.",
  "I keep questioning whether I am moving fast enough.",
  "I am grateful for the mentor who gave me honest feedback.",
  "I felt disconnected and scrolled too much to avoid thinking.",
  "I realized I do better when I define done before I start.",
  "Today I felt genuinely confident in my decisions.",
  "I am carrying frustration from things that are not urgent.",
  "I noticed how much better I feel after a short workout.",
  "I am excited to share this build with people.",
  "I felt uncertain, but I kept moving anyway.",
  "I wonder how future me will view this current challenge.",
  "I am proud of handling a difficult conversation with respect.",
  "I felt tired and negative by evening.",
  "I learned I need deeper focus blocks and fewer context switches.",
  "Today felt meaningful even though nothing dramatic happened.",
  "I felt pressure to be perfect and it slowed me down.",
  "I noticed gratitude shifts my mood faster than I expect.",
  "I am hopeful that consistency will beat intensity over time.",
  "I felt heavy this morning but lighter after talking it out.",
  "What am I avoiding that would actually help me grow?"
];

function mood(text) {
  const s = text.toLowerCase();
  if (/(grateful|proud|joy|hopeful|excited|peaceful|thankful)/.test(s)) return "positive";
  if (/(why|wonder|learned|realized|question)/.test(s)) return "reflective";
  if (/(anxious|worry|lonely|overwhelmed|afraid|tired|frustration|pressure)/.test(s)) return "negative";
  return "neutral";
}

(async () => {
  const anon = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data: login, error: loginError } = await anon.auth.signInWithPassword({
    email: EMAIL,
    password: PASSWORD
  });
  if (loginError) throw new Error(`Sign-in failed: ${loginError.message}`);

  const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const rows = [];
  for (let daysBack = DAYS; daysBack >= 1; daysBack -= 1) {
    // Some gaps, so rest nights and broken runs show up too.
    if (Math.random() < SKIP_CHANCE) continue;
    const at = new Date(Date.now() - daysBack * 86400000);
    at.setHours(19 + Math.floor(Math.random() * 4), Math.floor(Math.random() * 60), 0, 0);
    const text = thoughts[rows.length % thoughts.length];
    rows.push({
      user_id: login.user.id,
      text,
      sentiment: mood(text),
      created_at: at.toISOString(),
      // The app positions stars from the timestamp; the column is only NOT NULL.
      position: { x: 0, y: 0, z: 0 }
    });
  }

  const { error } = await admin.from("diary_entries").insert(rows);
  if (error) throw new Error(error.message);
  console.log(`Added ${rows.length} entries over the last ${DAYS} days to ${EMAIL}.`);
})().catch((error) => {
  console.error("Seed failed:", error.message);
  process.exit(1);
});
