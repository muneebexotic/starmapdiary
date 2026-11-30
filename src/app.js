const path = require("path");
const express = require("express");
const cors = require("cors");

const { env } = require("./config/env");
const healthRoutes = require("./routes/health.routes");
const authRoutes = require("./routes/auth.routes");
const entriesRoutes = require("./routes/entries.routes");
const remindersRoutes = require("./routes/reminders.routes");
const streakRoutes = require("./routes/streak.routes");
const cronRoutes = require("./routes/cron.routes");

const app = express();
const publicDir = path.resolve(__dirname, "..", "public");

app.disable("x-powered-by");
app.use(cors({ origin: env.frontendOrigin, credentials: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(publicDir));

// Vercel serves these scripts itself in production. Running locally there is nothing to load,
// and without this the requests would 404 in the console on every page load.
app.get(["/_vercel/insights/script.js", "/_vercel/speed-insights/script.js"], (_req, res) => {
  res.type("application/javascript").send("");
});

app.use("/api/health", healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/entries", entriesRoutes);
app.use("/api/reminders", remindersRoutes);
app.use("/api/streak", streakRoutes);
app.use("/api/cron", cronRoutes);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error." });
});

// Unknown page paths get the app; unknown files get a real 404. Answering a missing script or
// image with index.html hides the mistake and breaks in confusing ways.
app.use((req, res) => {
  if (path.extname(req.path)) return res.status(404).type("text/plain").send("Not found");
  return res.sendFile(path.resolve(publicDir, "index.html"));
});

module.exports = { app };
