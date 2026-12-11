import express from "express";
import { query } from "@anthropic-ai/claude-agent-sdk";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import * as C from "./connectors.mjs";

const WS = path.resolve(process.env.WORKSPACE_DIR || "workspace");
const SCRATCH = path.join(WS, "scratch");
fs.mkdirSync(SCRATCH, { recursive: true });
const SYS = fs.readFileSync("CLAUDE.md", "utf8");
const MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

// ---- environments (${VAR} substitution, disabled ones greyed out in UI)
const sub = (v) => typeof v === "string" ? v.replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? "")
  : Array.isArray(v) ? v.map(sub) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)])) : v;
const ENVS = Object.fromEntries(fs.readdirSync("config/environments").map((f) => {
  const c = sub(JSON.parse(fs.readFileSync(`config/environments/${f}`, "utf8"))); return [c.name, c]; }));

// refuse to start if an enabled postgres MCP is not in restricted (read-only) mode
for (const e of Object.values(ENVS)) for (const [k, v] of Object.entries(e.mcpServers || {}))
  if (v.enabled !== false && /postgres-mcp/.test((v.args || []).join(" ")) && !(v.args || []).includes("--access-mode=restricted"))
    throw new Error(`env ${e.name}: MCP server "${k}" must use --access-mode=restricted`);

// ---- guards: layer 3 (PreToolUse allowlist) ----
const real = (p) => { const a = path.resolve(WS, p); try { return fs.realpathSync(a); } catch { try { return path.join(fs.realpathSync(path.dirname(a)), path.basename(a)); } catch { return a; } } };
const inside = (p, root) => { const r = real(p), b = fs.realpathSync(root); return r === b || r.startsWith(b + path.sep); };
const SAFE_BIN = /^(rg|grep|cat|ls|head|tail|wc|jq|find|sort|uniq|git\s+(log|show|diff|status|blame)|curl\s+(-s\s+)?(-X\s+GET\s+)?https?:)/;
// Flags that write files, run other programs or send data, per allowed binary.
const BAD_FLAGS = {
  curl: /^(-o|-O|--output|--output-dir|--remote-name|--remote-name-all|-T|--upload-file|-d|--data.*|-F|--form.*|--json|-X|--request|-K|--config)$/,
  sort: /^(-o|--output|--compress-program)$/,
  find: /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/,
  rg: /^(--pre|--pre-glob)$/,
  git: /^(--output|--ext-diff|--textconv)$/,
};
const unquote = (t) => t.replace(/^['"]|['"]$/g, "");
const segOk = (seg) => {
  const m = seg.match(SAFE_BIN); if (!m) return false;
  const bin = seg.split(/\s+/)[0], rest = seg.slice(m[0].length).trim();
  const toks = rest ? rest.split(/\s+/).map(unquote) : [];
  for (const t of toks) {
    const flag = t.split("=")[0];
    if (BAD_FLAGS[bin]?.test(flag)) return false;
    if (/^~/.test(t) || /(^|[\/=])\.\.([\/]|$)/.test(t)) return false;      // no home dir or parent traversal
    if (t.startsWith("/") && !t.startsWith("//") && !inside(t, WS)) return false;   // "//" = rest of a curl URL              // absolute paths must stay in the workspace
  }
  if (bin === "uniq" && toks.filter((t) => !t.startsWith("-")).length > 1) return false;   // uniq IN OUT writes OUT
  return true;
};
const bashOk = (cmd) => !/[\r\n><`$\\]|\b(rm|mv|cp|chmod|sudo|tee|dd|kill)\b/.test(cmd)
  && !cmd.replace(/&&/g, "").includes("&")                              // no background jobs
  && cmd.split(/\|\||&&|;|\|/).every((s) => segOk(s.trim()));
const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
// A person approves each connector write (chat card or the Approve page). No answer in 10 minutes = deny.
const APPROVAL_MS = 10 * 60 * 1000;
const askApproval = (s, tool, input) => new Promise((resolve) => {
  const aid = randomUUID(), done = (allow, by) => { if (!s.pending.has(aid)) return; s.pending.delete(aid); clearTimeout(timer);
    emit(s, { type: "approval_done", aid, allow, by }); resolve(allow); };
  const timer = setTimeout(() => done(false, "timeout"), APPROVAL_MS);
  s.pending.set(aid, { done, tool, input: clip(input, 3000), ts: Date.now() });
  emit(s, { type: "approval", aid, tool, input: clip(input, 3000) });
});
const makeGuard = (rules = {}, s) => async ({ tool_name: t, tool_input: i }) => {
  const [, srv, tool = ""] = t.split("__");
  if (t.startsWith("mcp__") && rules[srv]) {                         // connectors: allow list, writes need a person
    const R = rules[srv];
    if (R.deny?.test(tool)) return deny(`connectorGuard: ${tool} is never allowed for ${srv} (merges, deletes and admin changes stay with people)`);
    const br = [i?.branch, i?.base, i?.ref, i?.head].filter((b) => typeof b === "string").map((b) => b.replace(/^refs\/heads\//, ""));
    const target = tool === "create_pull_request" ? [i?.head] : tool === "create_branch" ? [] : br;    // a PR *into* main is fine; its head branch must not be protected
    if (C.MUTATING.test(tool) && R.protected && target.some((b) => typeof b === "string" && R.protected.test(b)))
      return deny(`connectorGuard: ${tool} would write to protected branch ${target.join(", ")}. Work on a new branch and open a PR.`);
    if (rules[srv].read.has(tool) && !C.MUTATING.test(tool)) return {};
    if (rules[srv].write.has(tool)) return (await askApproval(s, t, i))
      ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "approved by user" } }
      : deny("approvalGuard: the user denied this write (or did not answer in 10 minutes). Do not retry it unless they ask.");
    if (C.MUTATING.test(tool)) return deny(rules[srv].writesOn ? `connectorGuard: write tool ${tool} is not ticked for ${srv} (Setup → Connectors)`
      : `readonlyGuard: ${tool} changes data and writes are off for ${srv} (Setup → Connectors)`);
    return deny(`connectorGuard: ${tool} is not on the allow list for ${srv} (Setup → Connectors)`);
  }
  if (["Read", "Glob", "Grep"].includes(t) && !inside(i.file_path || i.path || ".", WS)) return deny("fsGuard: outside workspace");
  if (["Write", "Edit"].includes(t) && !inside(i.file_path, SCRATCH)) return deny("fsGuard: writes only in workspace/scratch");
  if (t === "Bash" && !bashOk(i.command || "")) return deny("readonlyGuard: command not on read-only allowlist");
  // execute_sql (postgres-mcp) is allowed on purpose: it is the read path, and --access-mode=restricted
  // (checked at startup) makes the server itself reject writes.
  if (t.startsWith("mcp__") && /(create|update|delete|write|insert|drop|push|merge)/i.test(t)) return deny("readonlyGuard: mutating MCP tool");
  return {};
};
// strip secrets from agent subprocess env (layer: no infra secrets for the agent)
const cleanEnv = () => { const conn = C.secretKeys();
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PRE_|PROD_|ADO_|DATABASE_)/.test(k) && !conn.has(k))); };

// ---- sessions + run events (in-memory; swap for Postgres later) ----
const sessions = new Map();
const emit = (s, e) => { e.seq = s.events.length; e.ts = Date.now(); s.events.push(e); s.clients.forEach((r) => send(r, e)); };
const send = (res, e) => res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
const clip = (x, n = 4000) => { const s = typeof x === "string" ? x : JSON.stringify(x); return s.length > n ? s.slice(0, n) + "…[truncated]" : s; };

async function run(s, prompt) {
  s.status = "running"; emit(s, { type: "user", text: prompt });
  const env = ENVS[s.env];
  const conn = C.forEnv(s.env);
  const mcpServers = { ...conn.servers, ...Object.fromEntries(Object.entries(env.mcpServers || {}).filter(([, v]) => v.enabled !== false)) };
  const envTools = Object.keys(mcpServers).filter((k) => !conn.rules[k]).map((k) => `mcp__${k}`);
  try {
    const q = query({ prompt, options: {
      cwd: WS, model: s.model, resume: s.sdkId, env: cleanEnv(), mcpServers, settingSources: [],
      systemPrompt: { type: "preset", preset: "claude_code", append: SYS + (s.kind === "chat"
        ? "\n\nThis is a chat, not an investigation task: answer conversationally and briefly, and use tools only when the question needs them." : "") },
      allowedTools: ["Read", "Glob", "Grep", "Bash", "Write", "Edit", ...envTools, ...conn.allowed],
      disallowedTools: ["WebFetch", "WebSearch", "NotebookEdit", "Task"],         // layer 2: tool hiding
      hooks: { PreToolUse: [{ hooks: [makeGuard(conn.rules, s)], timeout: 900 }] } } });
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init") { s.sdkId = m.session_id; }
      else if (m.type === "assistant") for (const b of m.message.content) {
        if (b.type === "text" && b.text.trim()) emit(s, { type: "text", text: b.text });
        if (b.type === "tool_use") emit(s, { type: "tool_use", id: b.id, name: b.name, input: clip(b.input, 1500) });
      } else if (m.type === "user" && Array.isArray(m.message.content)) {
        for (const b of m.message.content)
          if (b.type === "tool_result") emit(s, { type: "tool_result", id: b.tool_use_id, error: !!b.is_error, output: clip(b.content) });
      } else if (m.type === "result") { s.cost = (s.cost || 0) + (m.total_cost_usd || 0); emit(s, { type: "result", ms: m.duration_ms, turns: m.num_turns, cost: m.total_cost_usd,
        ctx: (m.usage?.input_tokens || 0) + (m.usage?.cache_read_input_tokens || 0) + (m.usage?.cache_creation_input_tokens || 0), out: m.usage?.output_tokens }); }
    }
  } catch (e) { emit(s, { type: "error", text: String(e.message || e) }); }
  s.status = "idle"; emit(s, { type: "status", status: "idle" });
}

// ---- HTTP ----
const app = express(); app.use(express.json());
// Local tool with no login yet: refuse cross-site writes (a web page in your browser POSTing to localhost).
app.use((q, r, n) => { if (q.method === "GET") return n(); const o = q.get("origin");
  if (o && new URL(o).host !== q.get("host")) return r.status(403).json({ error: "cross-origin request refused" });
  if (!q.is("application/json")) return r.status(415).json({ error: "JSON only" }); n(); });
app.use(express.static("public", { setHeaders: (r) => r.setHeader("Cache-Control", "no-cache") }));
const BOOT = randomUUID();
const envNames = () => Object.values(ENVS).filter((e) => e.enabled).map((e) => e.name);
const safe = (f) => async (q, r) => { try { r.json((await f(q)) ?? { ok: true }); } catch (e) { r.status(400).json({ error: String(e.message || e) }); } };
app.get("/api/connectors", (_, r) => r.json({ envs: Object.values(ENVS).map(({ name, enabled }) => ({ name, enabled })), connectors: C.list() }));
app.post("/api/connectors", safe((q) => ({ id: C.add(q.body) })));
app.post("/api/connectors/:id", safe((q) => C.update(q.params.id, q.body, envNames())));
app.post("/api/connectors/:id/secrets", safe((q) => C.setSecrets(q.params.id, q.body)));
app.post("/api/connectors/:id/test", safe(async (q) => ({ tools: await C.test(q.params.id) })));
app.post("/api/connectors/:id/delete", safe((q) => C.remove(q.params.id)));
app.get("/api/health", (_, r) => r.json({ ok: true, envs: Object.values(ENVS).map(({ name, enabled }) => ({ name, enabled })), models: MODELS, version: "0.2.0", boot: BOOT, running: [...sessions.values()].filter((s) => s.status === "running").length, approvals: [...sessions.values()].reduce((n, s) => n + s.pending.size, 0) }));
app.get("/api/sessions", (_, r) => r.json([...sessions.values()].map(({ id, title, env, status, model, created, cost, kind }) => ({ id, title, env, status, model, created, cost, kind })).reverse()));
app.post("/api/sessions", (q, r) => {
  const env = q.body.env || "pre"; if (!ENVS[env]?.enabled) return r.status(400).json({ error: "environment disabled" });
  const s = { id: randomUUID(), title: "New investigation", env, model: q.body.model || process.env.MODEL || MODELS[0], events: [], clients: new Set(), status: "idle", created: Date.now(), pending: new Map(), kind: q.body.kind === "chat" ? "chat" : "task" };
  sessions.set(s.id, s); r.json({ id: s.id });
});
app.post("/api/sessions/:id/messages", (q, r) => {
  const s = sessions.get(q.params.id); if (!s) return r.sendStatus(404); if (s.status === "running") return r.status(409).json({ error: "busy" });
  if (q.body.model) s.model = q.body.model;
  if (s.title === "New investigation") s.title = q.body.text.slice(0, 60);
  run(s, q.body.text); r.json({ ok: true });
});
app.post("/api/sessions/:id/approvals/:aid", (q, r) => {
  const p = sessions.get(q.params.id)?.pending.get(q.params.aid); if (!p) return r.status(404).json({ error: "already answered" });
  p.done(q.body.allow === true, "you"); r.json({ ok: true });
});
app.get("/api/approvals", (_, r) => r.json([...sessions.values()].flatMap((s) => [...s.pending].map(([aid, p]) =>
  ({ aid, session: s.id, title: s.title, tool: p.tool, input: p.input, ts: p.ts })))));
app.get("/api/sessions/:id/stream", (q, r) => {
  const s = sessions.get(q.params.id); if (!s) return r.sendStatus(404);
  r.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" }); r.flushHeaders();
  const after = Number(q.get("last-event-id") ?? q.query.after ?? -1);       // replay after reconnect
  s.events.filter((e) => e.seq > after).forEach((e) => send(r, e)); s.clients.add(r);
  q.on("close", () => s.clients.delete(r));
});
app.listen(process.env.PORT || 4747, process.env.HOST || "127.0.0.1", () => console.log(`Autopilot proto on http://localhost:${process.env.PORT || 4747}  workspace=${WS}`));
