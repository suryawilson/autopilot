// Postgres storage: people, invites, sign-ins, and tasks/chats with their full event history.
// Used when DATABASE_URL is set. Without it Autopilot runs as before: one person, nothing kept after a restart.
import pg from "pg";
import crypto from "node:crypto";

let pool = null;
export const on = () => !!pool;
const q = async (text, params = []) => (await pool.query(text, params)).rows;

// Ordered migrations. Each runs once, inside a transaction, recorded in schema_migrations.
const MIGRATIONS = [
  `create table users (
     id uuid primary key, email text not null unique, name text not null, role text not null check (role in ('admin','member')),
     pw text not null, disabled boolean not null default false, created bigint not null, last_seen bigint)`,
  `create table invites (
     id uuid primary key, token_hash text not null unique, email text not null, role text not null check (role in ('admin','member')),
     created_by uuid references users(id), created bigint not null, expires bigint not null, used_at bigint, used_by uuid references users(id), revoked boolean not null default false)`,
  `create table logins (
     token_hash text primary key, user_id uuid not null references users(id) on delete cascade, created bigint not null, expires bigint not null)`,
  `create table sessions (
     id uuid primary key, user_id uuid references users(id), kind text not null, title text not null, env text not null, model text,
     agent text, repo text, tone text, flow text, cost double precision not null default 0, created bigint not null, updated bigint,
     meta jsonb not null default '{}')`,
  `create index sessions_user on sessions(user_id, created desc)`,
  `create table events (session_id uuid not null references sessions(id) on delete cascade, seq int not null, ev jsonb not null, primary key (session_id, seq))`,
];

export async function connect(url = process.env.DATABASE_URL, opts = {}) {
  pool = new pg.Pool({ connectionString: url, max: Number(process.env.PGPOOL_MAX) || 5, ...opts });
  await q("select 1");
  await q("create table if not exists schema_migrations (n int primary key, at bigint not null)");
  const done = new Set((await q("select n from schema_migrations")).map((r) => r.n));
  for (const [i, sql] of MIGRATIONS.entries()) {
    if (done.has(i)) continue;
    const c = await pool.connect();
    try { await c.query("begin"); await c.query(sql); await c.query("insert into schema_migrations values ($1,$2)", [i, Date.now()]); await c.query("commit"); }
    catch (e) { await c.query("rollback"); throw new Error(`migration ${i} failed: ${e.message}`); }
    finally { c.release(); }
  }
}
export const close = () => pool?.end();

// ---- passwords and tokens
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => e ? rej(e) : res(k)));
export async function hashPw(pw) { const salt = crypto.randomBytes(16); return `scrypt$${salt.toString("base64")}$${(await scrypt(pw, salt)).toString("base64")}`; }
async function checkPw(pw, stored) {
  const [alg, salt, key] = String(stored).split("$"); if (alg !== "scrypt") return false;
  const k = await scrypt(pw, Buffer.from(salt, "base64")), want = Buffer.from(key, "base64");
  return k.length === want.length && crypto.timingSafeEqual(k, want);
}
const sha = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const token = () => crypto.randomBytes(32).toString("base64url");
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
function checkNew(name, email, pw) {
  if (!EMAIL.test(email)) throw new Error("enter a valid email");
  if (!String(name).trim()) throw new Error("enter your name");
  if (String(pw).length < 10) throw new Error("the password needs at least 10 characters");
}
const pub = (u) => u && ({ id: u.id, email: u.email, name: u.name, role: u.role, disabled: u.disabled, created: Number(u.created), lastSeen: Number(u.last_seen) || null });

// ---- people
export const userCount = async () => Number((await q("select count(*)::int n from users"))[0].n);
export const users = async () => (await q("select * from users order by created")).map(pub);
export async function createFirstAdmin({ name, email, password }) {
  email = String(email || "").trim().toLowerCase(); checkNew(name, email, password);
  const c = await pool.connect();
  try {
    await c.query("begin"); await c.query("lock table users in exclusive mode");
    if ((await c.query("select 1 from users limit 1")).rows.length) throw new Error("Autopilot already has an admin; sign in instead");
    const id = crypto.randomUUID();
    await c.query("insert into users (id,email,name,role,pw,created) values ($1,$2,$3,'admin',$4,$5)", [id, email, String(name).trim().slice(0, 80), await hashPw(password), Date.now()]);
    await c.query("commit"); return id;
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}
export async function login(email, password) {
  const u = (await q("select * from users where email=$1", [String(email || "").trim().toLowerCase()]))[0];
  // Same work whether or not the person exists, so timing doesn't reveal accounts.
  const ok = await checkPw(String(password || ""), u?.pw || "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==");
  if (!u || !ok || u.disabled) throw new Error("wrong email or password");
  return newLogin(u.id);
}
async function newLogin(userId) {
  const t = token(), now = Date.now();
  await q("insert into logins values ($1,$2,$3,$4)", [sha(t), userId, now, now + 30 * 864e5]);
  await q("delete from logins where expires < $1", [now]);
  return t;
}
export async function whoami(t) {
  if (!t) return null;
  const u = (await q("select u.* from logins l join users u on u.id=l.user_id where l.token_hash=$1 and l.expires>$2 and not u.disabled", [sha(t), Date.now()]))[0];
  if (u && (!u.last_seen || Date.now() - u.last_seen > 60e3)) q("update users set last_seen=$1 where id=$2", [Date.now(), u.id]).catch(() => {});
  return pub(u);
}
export const logout = (t) => t && q("delete from logins where token_hash=$1", [sha(t)]);
export async function setRole(id, role, by) {
  if (!["admin", "member"].includes(role)) throw new Error("role must be admin or member");
  if (id === by && role !== "admin") throw new Error("you can't remove your own admin role");
  await q("update users set role=$1 where id=$2", [role, id]);
}
export async function setDisabled(id, disabled, by) {
  if (id === by) throw new Error("you can't disable yourself");
  await q("update users set disabled=$1 where id=$2", [!!disabled, id]);
  if (disabled) await q("delete from logins where user_id=$1", [id]);
}

// ---- invites: a link with a one-time token; only its hash is stored. Valid 7 days.
export async function invite(email, role, by) {
  email = String(email || "").trim().toLowerCase(); if (!EMAIL.test(email)) throw new Error("enter a valid email");
  if (!["admin", "member"].includes(role)) role = "member";
  if ((await q("select 1 from users where email=$1", [email])).length) throw new Error("that person already has an account");
  await q("update invites set revoked=true where email=$1 and used_at is null", [email]);
  const t = token(), now = Date.now();
  await q("insert into invites (id,token_hash,email,role,created_by,created,expires) values ($1,$2,$3,$4,$5,$6,$7)",
    [crypto.randomUUID(), sha(t), email, role, by, now, now + 7 * 864e5]);
  return t;
}
export const invites = async () => (await q(`select i.id,i.email,i.role,i.created,i.expires,i.used_at,i.revoked,u.name by_name from invites i left join users u on u.id=i.created_by order by i.created desc limit 100`))
  .map((r) => ({ id: r.id, email: r.email, role: r.role, created: Number(r.created), expires: Number(r.expires), by: r.by_name,
    status: r.used_at ? "joined" : r.revoked ? "revoked" : Number(r.expires) < Date.now() ? "expired" : "pending" }));
export const revokeInvite = (id) => q("update invites set revoked=true where id=$1 and used_at is null", [id]);
async function openInvite(c, t) {
  const r = (await c.query("select * from invites where token_hash=$1 for update", [sha(t)])).rows[0];
  if (!r || r.revoked || r.used_at || Number(r.expires) < Date.now()) throw new Error("this invite link is no longer valid; ask for a new one");
  return r;
}
export async function peekInvite(t) {
  const r = (await q("select email, role, revoked, used_at, expires from invites where token_hash=$1", [sha(t)]))[0];
  return r && !r.revoked && !r.used_at && Number(r.expires) > Date.now() ? { email: r.email, role: r.role } : null;
}
export async function acceptInvite(t, { name, password }) {
  const c = await pool.connect();
  try {
    await c.query("begin"); const inv = await openInvite(c, t); checkNew(name, inv.email, password);
    if ((await c.query("select 1 from users where email=$1", [inv.email])).rows.length) throw new Error("that person already has an account; sign in instead");
    const id = crypto.randomUUID(), now = Date.now();
    await c.query("insert into users (id,email,name,role,pw,created) values ($1,$2,$3,$4,$5,$6)", [id, inv.email, String(name).trim().slice(0, 80), inv.role, await hashPw(password), now]);
    await c.query("update invites set used_at=$1, used_by=$2 where id=$3", [now, id, inv.id]);
    await c.query("commit"); return newLogin(id);
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}

// ---- tasks and chats
const META = ["status", "steps", "doing", "runStart", "lastText", "sdkId", "wt", "failed", "lastCtx"];
export async function saveSession(s) {
  const meta = Object.fromEntries(META.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
  await q(`insert into sessions (id,user_id,kind,title,env,model,agent,repo,tone,flow,cost,created,updated,meta) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    on conflict (id) do update set title=$4, model=$6, cost=$11, updated=$13, meta=$14`,
    [s.id, s.user || null, s.kind, s.title, s.env, s.model, s.agent, s.repo, s.tone, s.flow, s.cost || 0, s.created, s.updated || s.created, meta]);
}
export const saveEvent = (id, e) => q("insert into events values ($1,$2,$3) on conflict do nothing", [id, e.seq, e]);
export async function loadSessions() {
  const rows = await q("select * from sessions order by created");
  const evs = await q("select session_id, ev from events order by session_id, seq");
  const by = new Map(); for (const r of evs) { if (!by.has(r.session_id)) by.set(r.session_id, []); by.get(r.session_id).push(r.ev); }
  return rows.map((r) => ({ ...r.meta, id: r.id, user: r.user_id, kind: r.kind, title: r.title, env: r.env, model: r.model, agent: r.agent, repo: r.repo,
    tone: r.tone, flow: r.flow, cost: r.cost, created: Number(r.created), updated: Number(r.updated), events: by.get(r.id) || [] }));
}

// ---- read-only data browser for admins (Setup → database). Secrets are masked, never sent to the browser.
const HIDE = { users: ["pw"], invites: ["token_hash"], logins: ["token_hash"] };
export async function tables() {
  const t = await q(`select c.relname as name, c.reltuples::bigint as est from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' order by c.relname`);
  return Promise.all(t.map(async (x) => ({ name: x.name, rows: Number((await q(`select count(*)::int n from "${x.name}"`))[0].n),
    columns: (await q("select column_name, data_type from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position", [x.name]))
      .map((c) => ({ name: c.column_name, type: c.data_type, hidden: (HIDE[x.name] || []).includes(c.column_name) })) })));
}
export async function rows(name, { offset = 0, limit = 50, search = "" } = {}) {
  const known = (await q("select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'")).map((r) => r.table_name);
  if (!known.includes(name)) throw new Error("unknown table");
  const cols = (await q("select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position", [name])).map((r) => r.column_name);
  const show = cols.map((c) => (HIDE[name] || []).includes(c) ? `'••••••'::text as "${c}"` : `"${c}"`).join(", ");
  const where = search ? `where (${cols.filter((c) => !(HIDE[name] || []).includes(c)).map((c) => `"${c}"::text ilike $3`).join(" or ")})` : "";
  const order = cols.includes("created") ? `order by "created" desc` : cols.includes("seq") ? `order by 1, "seq"` : "";
  const lim = Math.max(1, Math.min(200, Number(limit) || 50)), off = Math.max(0, Number(offset) || 0);
  const params = [lim, off, ...(search ? [`%${search}%`] : [])];
  const total = Number((await q(`select count(*)::int n from "${name}" ${where.replace(/\$3/g, "$1")}`, search ? [`%${search}%`] : []))[0].n);
  return { columns: cols, total, rows: await q(`select ${show} from "${name}" ${where} ${order} limit $1 offset $2`, params) };
}
