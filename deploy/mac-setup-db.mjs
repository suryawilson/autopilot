// One-time: create the autopilot database in a local Postgres (Postgres.app) and point .env at it.
// Run from the project folder:  node deploy/mac-setup-db.mjs
// Connects as your Mac user to 127.0.0.1:5432 (Postgres.app's default, no password), creates the role and
// database "autopilot" with a random password, and writes DATABASE_URL, TEAM_LINK=1 and ADMIN_SETUP_CODE to .env.
import pg from "pg";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";

const admin = new pg.Client({ host: "127.0.0.1", port: Number(process.env.PGPORT) || 5432, user: process.env.PGUSER || os.userInfo().username, database: "postgres" });
try { await admin.connect(); } catch (e) {
  console.error(`Can't reach Postgres on 127.0.0.1:5432 (${e.message}). Open Postgres.app and make sure it says Running.`); process.exit(1);
}
const env = fs.existsSync(".env") ? fs.readFileSync(".env", "utf8") : "";
if (/^DATABASE_URL=/m.test(env)) { console.log("DATABASE_URL is already set in .env; nothing to do."); await admin.end(); process.exit(0); }
const pw = crypto.randomBytes(24).toString("hex");
const exists = (await admin.query("select 1 from pg_roles where rolname='autopilot'")).rowCount;
await admin.query(exists ? `alter role autopilot with login password '${pw}'` : `create role autopilot with login password '${pw}'`);
if (!(await admin.query("select 1 from pg_database where datname='autopilot'")).rowCount) await admin.query("create database autopilot owner autopilot");
await admin.end();
const code = crypto.randomBytes(4).toString("hex");
const add = `\n# Local Postgres (Postgres.app) - written by deploy/mac-setup-db.mjs\nDATABASE_URL=postgres://autopilot:${pw}@127.0.0.1:5432/autopilot\nTEAM_LINK=1\nADMIN_SETUP_CODE=${code}\n`;
fs.writeFileSync(".env", env.replace(/\n*$/, "\n") + add, { mode: 0o600 }); fs.chmodSync(".env", 0o600);
console.log("Database ready and .env updated (DATABASE_URL, TEAM_LINK=1, ADMIN_SETUP_CODE). Restart Autopilot with ./start.sh");
