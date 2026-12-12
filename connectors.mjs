// Connectors: MCP servers (Jira, GitHub, ...) the agent can use, with tokens kept out of git and out of the agent.
//
// config/connectors.json   what each connector is, where it lives, which environments may use it and which
//                          tools are allowed. Committed. Holds only ${PLACEHOLDERS}, never a secret.
// .connectors.env          the secret values (KEY=value lines). Gitignored, chmod 600, written by the
//                          Connectors page or by hand. Values are never sent back to the browser and never
//                          put in process.env, so the agent subprocess cannot read them.
import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const CFG = "config/connectors.json", SECRETS = process.env.CONNECTORS_ENV_FILE || ".connectors.env";
const ID = /^[a-z][a-z0-9_-]{1,30}$/, KEY = /^[A-Z][A-Z0-9_]{1,63}$/;
// Tool names that change things. These are blocked even if someone ticks them in the allow list.
const VERBS = new Set("create update delete remove write insert drop push merge edit add transition assign move post send upload set archive put patch replace rename execute exec run publish approve close reopen".split(" "));
const words = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const MUTATING = { test: (name) => words(String(name)).some((w) => VERBS.has(w)) };

export const readCfg = () => (fs.existsSync(CFG) ? JSON.parse(fs.readFileSync(CFG, "utf8")) : {});
const writeCfg = (c) => fs.writeFileSync(CFG, JSON.stringify(c, null, 2) + "\n");

export const readSecrets = () => {
  if (!fs.existsSync(SECRETS)) return {};
  return Object.fromEntries(fs.readFileSync(SECRETS, "utf8").split("\n")
    .map((l) => l.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
};
const writeSecrets = (s) => {
  const body = "# Connector secrets. Local only: never commit or share this file.\n" +
    Object.entries(s).filter(([, v]) => v !== "").map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  fs.writeFileSync(SECRETS, body, { mode: 0o600 }); fs.chmodSync(SECRETS, 0o600);
};

// A secret can come from .connectors.env, or from .env (process.env) as a fallback.
const val = (sec, k) => sec[k] ?? process.env[k] ?? "";
// ${KEY} is the value; ${b64:A:B} is base64("A-value:B-value"), for Basic auth headers.
const fill = (v, sec) => typeof v === "string"
  ? v.replace(/\$\{b64:(\w+):(\w+)\}/g, (_, a, b) => Buffer.from(`${val(sec, a)}:${val(sec, b)}`).toString("base64"))
     .replace(/\$\{(\w+)\}/g, (_, k) => val(sec, k))
  : Array.isArray(v) ? v.map((x) => fill(x, sec))
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, sec)])) : v;

// Every env var a connector needs. The server strips these from the agent's environment.
export const secretKeys = (cfg = readCfg()) => new Set(Object.values(cfg).flatMap((c) => (c.secrets || []).map((s) => s.key)));

const missing = (c, sec) => (c.secrets || []).filter((s) => !s.optional && !val(sec, s.key)).map((s) => s.key);
const deny = (c) => (c.denyTools ? new RegExp(c.denyTools, "i") : null);
const toServer = (c, sec) => {
  const t = fill(c.transport, sec);
  if (c.readonlyHeaders && !(c.writable && c.allowWrites)) t.headers = { ...(t.headers || {}), ...c.readonlyHeaders };
  if (t.type === "stdio") return { type: "stdio", command: t.command, args: t.args || [], env: t.env || {} };
  return { type: t.type || "http", url: t.url, headers: t.headers || {} };
};

// What the UI sees: everything except secret values.
export const list = () => {
  const cfg = readCfg(), sec = readSecrets();
  return Object.entries(cfg).map(([id, c]) => {
    const miss = missing(c, sec);
    return { id, label: c.label || id, description: c.description || "", icon: c.icon || "", docs: c.docs || "",
      transport: { type: c.transport?.type || "http", url: c.transport?.url, command: c.transport?.command },
      envs: c.envs || [], allowTools: c.allowTools || [], knownTools: c.knownTools || [],
      writable: !!c.writable, allowWrites: !!(c.writable && c.allowWrites), denyTools: c.denyTools || "", protectedBranches: c.protectedBranches || "",
      secrets: (c.secrets || []).map((s) => ({ key: s.key, label: s.label || s.key, hint: s.hint || "", secret: s.secret !== false,
        optional: !!s.optional, set: !!val(sec, s.key) })),
      status: miss.length ? "needs_token" : (c.envs || []).length ? "connected" : "off" };
  });
};

// MCP servers for one run, plus the tool names the agent may call.
export const forEnv = (envName) => {
  const cfg = readCfg(), sec = readSecrets(), servers = {}, allowed = [], rules = {};
  for (const [id, c] of Object.entries(cfg)) {
    if (!(c.envs || []).includes(envName) || missing(c, sec).length) continue;
    servers[id] = toServer(c, sec);
    const writes = c.writable && c.allowWrites;
    const d = deny(c), ok = (c.allowTools || []).filter((t) => !d?.test(t));
    const read = ok.filter((t) => !MUTATING.test(t));
    const write = writes ? ok.filter((t) => MUTATING.test(t)) : [];
    rules[id] = { read: new Set(read), write: new Set(write), writesOn: !!writes, deny: d,
      protected: c.protectedBranches ? new RegExp(c.protectedBranches, "i") : null };
    allowed.push(...read.map((t) => `mcp__${id}__${t}`));   // write tools are not pre-approved: the guard asks a person
  }
  return { servers, allowed, rules };
};

export function update(id, body, envNames) {
  const cfg = readCfg(), c = cfg[id]; if (!c) throw new Error("unknown connector");
  if (Array.isArray(body.envs)) c.envs = body.envs.filter((e) => envNames.includes(e));
  if (typeof body.allowWrites === "boolean") {
    if (!c.writable) throw new Error(`${id} is read-only; writes can't be enabled for it`);
    c.allowWrites = body.allowWrites;
  }
  const writes = c.writable && c.allowWrites;
  if (Array.isArray(body.allowTools)) c.allowTools = [...new Set(body.allowTools.filter((t) => typeof t === "string"))];
  c.allowTools = (c.allowTools || []).filter((t) => (writes || !MUTATING.test(t)) && !deny(c)?.test(t));     // turning writes off drops write tools
  writeCfg(cfg);
}

export function setSecrets(id, values) {
  const c = readCfg()[id]; if (!c) throw new Error("unknown connector");
  const keys = new Set((c.secrets || []).map((s) => s.key)), sec = readSecrets();
  for (const [k, v] of Object.entries(values || {})) {
    if (!keys.has(k)) throw new Error(`${k} is not a secret of ${id}`);
    if (typeof v !== "string" || /[\r\n]/.test(v)) throw new Error(`bad value for ${k}`);
    sec[k] = v.trim();
  }
  writeSecrets(sec);
}

export function add(body) {
  const cfg = readCfg(), id = String(body.id || "").toLowerCase();
  if (!ID.test(id)) throw new Error("id: lowercase letters, digits, - or _, 2-31 chars");
  if (cfg[id]) throw new Error("a connector with that id exists");
  const secrets = (body.secrets || []).map((s) => ({ key: String(s.key || "").toUpperCase(), label: s.label || s.key, secret: s.secret !== false }));
  for (const s of secrets) if (!KEY.test(s.key)) throw new Error(`secret name ${s.key}: use CAPITALS_AND_UNDERSCORES`);
  let transport;
  if (body.type === "stdio") {
    if (!body.command) throw new Error("command is required");
    transport = { type: "stdio", command: body.command, args: body.args || [], env: body.env || {} };
  } else {
    if (!/^https:\/\/|^http:\/\/localhost[:/]/.test(body.url || "")) throw new Error("url must be https:// (or http://localhost)");
    transport = { type: body.type === "sse" ? "sse" : "http", url: body.url, headers: body.headers || {} };
  }
  cfg[id] = { label: body.label || id, description: body.description || "", transport, secrets, envs: [], allowTools: [] };
  writeCfg(cfg); return id;
}

export function addTemplate(t) {
  const cfg = readCfg(); if (cfg[t.id]) throw new Error("already added");
  cfg[t.id] = { label: t.label, description: t.description, icon: t.icon, docs: t.docs, transport: t.transport, secrets: t.secrets, envs: [], allowTools: [] };
  writeCfg(cfg); return t.id;
}
export function remove(id) {
  const cfg = readCfg(), c = cfg[id]; if (!c) return;
  const sec = readSecrets(), keep = secretKeys(Object.fromEntries(Object.entries(cfg).filter(([k]) => k !== id)));
  for (const s of c.secrets || []) if (!keep.has(s.key)) delete sec[s.key];
  delete cfg[id]; writeCfg(cfg); writeSecrets(sec);
}

// Connect, list tools, disconnect. Error text is scrubbed of secret values before it reaches the browser.
export async function test(id) {
  const c = readCfg()[id]; if (!c) throw new Error("unknown connector");
  const sec = readSecrets(), miss = missing(c, sec);
  if (miss.length) throw new Error(`missing: ${miss.join(", ")}`);
  const s = toServer(c, sec), client = new Client({ name: "autopilot", version: "0.2.0" });
  const scrub = (m) => Object.values(sec).filter((v) => v.length > 3).reduce((t, v) => t.split(v).join("•••"), String(m));
  const transport = s.type === "stdio" ? new StdioClientTransport({ command: s.command, args: s.args, env: { PATH: process.env.PATH, ...s.env }, stderr: "ignore" })
    : s.type === "sse" ? new SSEClientTransport(new URL(s.url), { requestInit: { headers: s.headers } })
    : new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: s.headers } });
  const timer = new Promise((_, rej) => setTimeout(() => rej(new Error("timed out after 20s")), 20000));
  try {
    await Promise.race([client.connect(transport), timer]);
    const { tools } = await Promise.race([client.listTools(), timer]);
    const out = tools.map((t) => ({ name: t.name, description: (t.description || "").split("\n")[0].slice(0, 160),
      readOnlyHint: !!t.annotations?.readOnlyHint, mutating: MUTATING.test(t.name) || t.annotations?.readOnlyHint === false && !!t.annotations?.destructiveHint, never: !!deny(c)?.test(t.name) }));
    const cfg = readCfg(); cfg[id].knownTools = out.map((t) => t.name); writeCfg(cfg);
    return out;
  } catch (e) { throw new Error(scrub(e.message || e)); }
  finally { client.close().catch(() => {}); }
}
