// The Codex agent loop: OpenAI Responses API + Autopilot's own tools (Read, Glob, Grep, Bash, Write, Edit)
// + MCP connectors. Every tool call goes through the same guard the Claude version uses before it runs.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const API = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
const MAX_TURNS = Number(process.env.MAX_TURNS || 80);
const clip = (s, n = 30000) => (s.length > n ? s.slice(0, n) + `\n…[truncated, ${s.length - n} more characters]` : s);
const HAS_RG = (() => { try { execFileSync("rg", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();

export const BASE_PROMPT = `You are an agent running inside Autopilot. You act only through the tools you are given.
- Read: read a file (line numbers shown). Glob: find files by pattern. Grep: search file contents. Bash: run a shell command (most commands are limited to a read-only allowlist). Write/Edit: change files, only where the rules allow.
- Use absolute paths or paths relative to your working directory. Look before you claim: cite file paths, line numbers and tool results as evidence.
- A tool call refused by a guard is final: do not try to get around it with another tool. Tell the user what was refused.
- Keep going until the job is done, then answer in Markdown.`;

// Prices per 1M tokens for the usage page, if you want costs: OPENAI_PRICES={"gpt-5.3-codex":[1.75,14]}
const PRICES = (() => { try { return JSON.parse(process.env.OPENAI_PRICES || "{}"); } catch { return {}; } })();
const costOf = (model, tin, cached, out) => { const p = PRICES[model]; if (!p) return 0; const [i, o, c = i / 10] = p; return ((tin - cached) * i + cached * c + out * o) / 1e6; };

// Which models to offer: OPENAI_MODELS, else what the account can use (codex and gpt-5 families), else a default.
export async function listModels() {
  if (process.env.OPENAI_MODELS) return process.env.OPENAI_MODELS.split(",").map((m) => m.trim()).filter(Boolean);
  const fallback = ["gpt-5.3-codex", "gpt-5.6-sol"];
  if (!process.env.OPENAI_API_KEY) return fallback;
  try {
    const r = await fetch(`${API}/models`, { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } });
    if (!r.ok) return fallback;
    const ids = (await r.json()).data.map((m) => m.id).filter((id) => /codex|^gpt-[5-9]/.test(id) && !/(audio|realtime|tts|transcribe|image|search|\d{4}-\d\d-\d\d)/.test(id));
    const rank = (id) => (/codex/.test(id) ? 0 : 1);
    return ids.length ? ids.sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, undefined, { numeric: true })) : fallback;
  } catch { return fallback; }
}

// ---- built-in tools
const BUILTIN = {
  Read: { description: "Read a text file. Returns numbered lines. Use offset/limit for big files.",
    parameters: { type: "object", properties: { file_path: { type: "string" }, offset: { type: "integer", description: "first line, from 1" }, limit: { type: "integer" } }, required: ["file_path"] },
    run: async ({ file_path, offset = 1, limit = 2000 }) => {
      const buf = fs.readFileSync(file_path);
      if (buf.subarray(0, 8000).includes(0)) return `${file_path} is a binary file (${buf.length} bytes); it can't be shown as text.`;
      const lines = buf.toString("utf8").split("\n"), from = Math.max(1, offset);
      return lines.slice(from - 1, from - 1 + limit).map((l, k) => `${String(from + k).padStart(6)}\t${l.slice(0, 2000)}`).join("\n")
        + (from - 1 + limit < lines.length ? `\n…(${lines.length} lines in all; read on with offset=${from + limit})` : "");
    } },
  Glob: { description: "Find files whose path matches a glob pattern such as **/*.ts. Returns paths, newest first.",
    parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string", description: "folder to search in" } }, required: ["pattern"] },
    run: async ({ pattern, path: dir = "." }) => {
      const hits = fs.globSync(pattern, { cwd: dir, exclude: (f) => /(^|\/)(node_modules|\.git)$/.test(f) }).map((f) => path.join(dir, f))
        .filter((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } })
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return hits.length ? hits.slice(0, 300).join("\n") + (hits.length > 300 ? `\n…${hits.length - 300} more` : "") : "no files found";
    } },
  Grep: { description: "Search file contents with a regular expression. Returns file:line:text.",
    parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" }, glob: { type: "string", description: "only files matching, e.g. *.js" }, ignore_case: { type: "boolean" } }, required: ["pattern"] },
    run: async ({ pattern, path: p = ".", glob, ignore_case }, cwd) => {
      const args = HAS_RG ? ["-n", "--no-heading", ...(ignore_case ? ["-i"] : []), ...(glob ? ["-g", glob] : []), "-e", pattern, p]
        : ["-rnE", "--exclude-dir=node_modules", "--exclude-dir=.git", ...(ignore_case ? ["-i"] : []), ...(glob ? [`--include=${glob}`] : []), "-e", pattern, p];
      const out = await sh(HAS_RG ? "rg" : "grep", args, cwd, process.env, 60e3);
      return out.code === 1 && !out.text.trim() ? "no matches" : out.text;
    } },
  Bash: { description: "Run a shell command in your working directory (2 minute limit).",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    run: async ({ command }, cwd, env) => { const o = await sh("/bin/bash", ["-c", command], cwd, env, 120e3); return `${o.text}\n[exit code ${o.code}]`; } },
  Write: { description: "Create or overwrite a file with the given content.",
    parameters: { type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } }, required: ["file_path", "content"] },
    run: async ({ file_path, content }) => { fs.mkdirSync(path.dirname(file_path), { recursive: true }); fs.writeFileSync(file_path, content); return `wrote ${content.length} characters to ${file_path}`; } },
  Edit: { description: "Replace old_string with new_string in a file. old_string must appear exactly once unless replace_all is true.",
    parameters: { type: "object", properties: { file_path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["file_path", "old_string", "new_string"] },
    run: async ({ file_path, old_string, new_string, replace_all }) => {
      const t = fs.readFileSync(file_path, "utf8"), n = t.split(old_string).length - 1;
      if (!n) throw new Error("old_string not found in the file");
      if (n > 1 && !replace_all) throw new Error(`old_string appears ${n} times; add more context or set replace_all`);
      fs.writeFileSync(file_path, replace_all ? t.split(old_string).join(new_string) : t.replace(old_string, () => new_string)); return `edited ${file_path} (${replace_all ? n : 1} replacement${n > 1 && replace_all ? "s" : ""})`;
    } },
};
function sh(cmd, args, cwd, env, ms) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }); let text = "";
    const add = (d) => { if (text.length < 200000) text += d; }; p.stdout.on("data", add); p.stderr.on("data", add);
    const t = setTimeout(() => { p.kill("SIGKILL"); text += `\n[stopped after ${ms / 1000}s]`; }, ms);
    p.on("close", (code) => { clearTimeout(t); resolve({ code, text: clip(text) }); });
    p.on("error", (e) => { clearTimeout(t); resolve({ code: 127, text: String(e.message) }); });
  });
}

// ---- MCP connectors: one client per server for the length of a run
async function connectMcp(name, s) {
  const client = new Client({ name: "autopilot-codex", version: "0.1.0" });
  const transport = s.type === "sse" ? new SSEClientTransport(new URL(s.url), { requestInit: { headers: s.headers } })
    : s.url ? new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: s.headers } })
    : new StdioClientTransport({ command: s.command, args: s.args || [], env: { PATH: process.env.PATH, ...(s.env || {}) }, stderr: "ignore" });
  const timer = new Promise((_, rej) => setTimeout(() => rej(new Error(`${name}: timed out connecting`)), 30000));
  await Promise.race([client.connect(transport), timer]);
  const { tools } = await Promise.race([client.listTools(), timer]);
  return { client, tools };
}
const mcpText = (r) => (r.content || []).map((c) => (c.type === "text" ? c.text : c.type === "resource" ? c.resource?.text || "" : `[${c.type}]`)).join("\n") || JSON.stringify(r.structuredContent ?? "");

/**
 * Run one user turn. opts: { prompt, model, instructions, cwd, env, previousId, builtin: [names], servers: {name: cfg},
 *   local: {name: {description, parameters, run}}, exposeMcp(server, tool) -> bool, guard(name, input) -> deny reason | null, onEvent }
 * Returns { responseId, turns, usage, ms, apiMs }.
 */
export async function runAgent(o) {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set. Put it in .env in the autopilot-codex folder and restart.");
  const handlers = {}, tools = [], clients = [], start = Date.now();
  const fn = (name, description, parameters, run) => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) return; handlers[name] = run;
    tools.push({ type: "function", name, description: (description || "").slice(0, 1000), parameters: parameters || { type: "object", properties: {} }, strict: false }); };
  for (const n of o.builtin) fn(n, BUILTIN[n].description, BUILTIN[n].parameters, (i) => BUILTIN[n].run(i, o.cwd, o.env));
  for (const [n, t] of Object.entries(o.local || {})) fn(n, t.description, t.parameters, t.run);
  for (const [srv, cfg] of Object.entries(o.servers || {})) {
    try { const { client, tools: ts } = await connectMcp(srv, cfg); clients.push(client);
      for (const t of ts) if (o.exposeMcp(srv, t.name)) fn(`mcp__${srv}__${t.name}`, t.description, { type: "object", properties: {}, ...t.inputSchema },
        async (i) => { const r = await client.callTool({ name: t.name, arguments: i }, undefined, { timeout: 300000 }); if (r.isError) throw new Error(mcpText(r)); return mcpText(r); });
    } catch (e) { o.onEvent({ type: "info", text: `Connector ${srv} is unavailable this run: ${e.message}` }); }
  }
  const usage = { input: 0, cached: 0, output: 0, cost: 0 }; let apiMs = 0, turns = 0, prev = o.previousId, lastCtx = 0;
  let input = [{ role: "user", content: o.prompt }];
  try {
    while (turns++ < MAX_TURNS) {
      const t0 = Date.now();
      const body = { model: o.model, instructions: o.instructions, input, tools, store: true, ...(prev ? { previous_response_id: prev } : {}) };
      let r = await fetch(`${API}/responses`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, body: JSON.stringify(body) });
      let j = await r.json().catch(() => ({}));
      if (!r.ok && prev && /previous[_ ]response/i.test(j.error?.message || "")) {   // the old conversation expired on OpenAI's side: start fresh
        o.onEvent({ type: "info", text: "The earlier part of this conversation is no longer stored at OpenAI; continuing without it." }); prev = undefined; continue; }
      if (!r.ok) throw new Error(`OpenAI ${r.status}: ${j.error?.message || r.statusText}`);
      apiMs += Date.now() - t0; prev = j.id;
      const u = j.usage || {}, cached = u.input_tokens_details?.cached_tokens || 0;
      usage.input += u.input_tokens || 0; usage.cached += cached; usage.output += u.output_tokens || 0; usage.cost += costOf(o.model, u.input_tokens || 0, cached, u.output_tokens || 0);
      lastCtx = u.input_tokens || lastCtx;
      const calls = [];
      for (const it of j.output || []) {
        if (it.type === "message") { const text = (it.content || []).filter((c) => c.type === "output_text").map((c) => c.text).join(""); if (text.trim()) o.onEvent({ type: "text", text }); }
        if (it.type === "function_call") calls.push(it);
      }
      if (!calls.length) break;
      input = [];
      for (const c of calls) {
        let args; try { args = JSON.parse(c.arguments || "{}"); } catch { args = {}; }
        for (const k of ["file_path", "path"]) if (typeof args[k] === "string" && o.builtin.includes(c.name)) args[k] = path.resolve(o.cwd, args[k]);
        o.onEvent({ type: "tool_use", id: c.call_id, name: c.name, input: args });
        let out, error = false;
        if (!handlers[c.name]) { out = `Unknown tool ${c.name}`; error = true; }
        else {
          const why = await o.guard(c.name, args);
          if (why) { out = why; error = true; }
          else { try { out = String(await handlers[c.name](args)); } catch (e) { out = `Error: ${e.message || e}`; error = true; } }
        }
        out = clip(out); o.onEvent({ type: "tool_result", id: c.call_id, error, output: out });
        input.push({ type: "function_call_output", call_id: c.call_id, output: out });
      }
      if (turns >= MAX_TURNS) o.onEvent({ type: "info", text: `Stopped after ${MAX_TURNS} steps.` });
    }
  } finally { for (const c of clients) c.close().catch(() => {}); }
  return { responseId: prev, turns, usage, lastCtx, ms: Date.now() - start, apiMs };
}
