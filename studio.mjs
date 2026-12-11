// Agents (saved helpers), Flows (agents on a schedule) and Apps (quick links). Plain JSON files in config/.
import fs from "node:fs";
import path from "node:path";
fs.mkdirSync("data", { recursive: true });

const rd = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const wr = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const str = (v, n = 4000) => String(v ?? "").slice(0, n);

// ---- agents
const AG = "config/agents.json";
const DEFAULT_AGENTS = {
  autopilot: { name: "Autopilot", purpose: "The general-purpose agent: every built-in tool, connection and skill. What a task runs as when no agent is chosen.",
    role: "", kind: "task", tone: "engineer", model: "", connectors: "all", repo: "", builtin: true },
  "jira-triager": { name: "Jira triager", purpose: "Summarizes Jira issues, finds duplicates and suggests priority and owner.", builtin: true, kind: "task", tone: "concise", model: "", connectors: ["jira"], repo: "",
    role: "You triage Jira issues. For each issue: summarize it, find likely duplicates with JQL, suggest priority, component and an owner, and list open questions. Propose Jira changes; only make them if the user asked." },
  "pr-reviewer": { name: "PR reviewer", purpose: "Reviews a pull request against its Jira ticket and lists each problem with file:line.", builtin: true, kind: "task", tone: "engineer", model: "", connectors: ["github", "jira"], repo: "",
    role: "You review pull requests. Read the diff and the linked Jira ticket. Report correctness bugs first, then risky changes, missing tests and unclear code, each with file:line. Draft review comments; post them only after the user approves." },
  "release-notes": { name: "Release notes writer", purpose: "Turns a release's Jira issues and merged PRs into short release notes.", builtin: true, kind: "task", tone: "explainer", model: "", connectors: ["jira", "github"], repo: "",
    role: "You write release notes. Collect the Jira issues and merged PRs for the release, group them (features, fixes, internal), and write short user-facing notes with ticket keys." },
};
export const TOOLSETS = { read: "Read files and search", bash: "Run commands", edit: "Edit files", subagents: "Start subagents" };
const norm = (a) => ({ tools: Object.keys(TOOLSETS), skills: "all", visibility: "me", subagents: 0, depth: 0, purpose: "", ...a });
export const agents = () => Object.fromEntries(Object.entries({ ...DEFAULT_AGENTS, ...rd(AG, {}) }).map(([k, v]) => [k, norm(v)]));
export function saveAgent(b) {
  const id = String(b.id || "").toLowerCase(); if (!ID.test(id)) throw new Error("id: lowercase letters, digits, - or _");
  if (DEFAULT_AGENTS[id]) throw new Error("that's one of Autopilot's own agents; pick another id");
  const all = rd(AG, {}), list = (v) => v === "all" ? "all" : (Array.isArray(v) ? v.map(String) : []);
  all[id] = { name: str(b.name || id, 60), purpose: str(b.purpose, 200), role: str(b.role), kind: b.kind === "chat" ? "chat" : "task", tone: str(b.tone || "engineer", 20),
    model: str(b.model, 60), connectors: list(b.connectors), skills: list(b.skills), repo: str(b.repo, 40),
    tools: (Array.isArray(b.tools) ? b.tools : Object.keys(TOOLSETS)).filter((t) => TOOLSETS[t]), visibility: b.visibility === "everyone" ? "everyone" : "me",
    subagents: Math.max(0, Math.min(10, Number(b.subagents) || 0)), depth: Math.max(0, Math.min(3, Number(b.depth) || 0)) };
  wr(AG, all); return id;
}
export function deleteAgent(id) { const all = rd(AG, {}); delete all[id]; wr(AG, all); }

// ---- flows
const FL = "config/flows.json";
export const flows = () => rd(FL, {});
export function saveFlow(b) {
  const id = String(b.id || "").toLowerCase(); if (!ID.test(id)) throw new Error("id: lowercase letters, digits, - or _");
  if (!agents()[b.agent]) throw new Error("pick an agent");
  if (!str(b.prompt).trim()) throw new Error("the flow needs a prompt");
  const type = ["daily", "weekdays", "hourly", "manual"].includes(b.type) ? b.type : "manual";
  if (["daily", "weekdays"].includes(type) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time || "")) throw new Error("time: HH:MM");
  const all = flows(), old = all[id] || {};
  all[id] = { name: str(b.name || id, 80), agent: b.agent, prompt: str(b.prompt), env: str(b.env || "pre", 20), type, time: type === "hourly" || type === "manual" ? "" : b.time,
    minute: type === "hourly" ? Math.max(0, Math.min(59, Number(b.minute) || 0)) : 0, enabled: b.enabled !== false, lastRun: old.lastRun || 0 };
  wr(FL, all); return id;
}
export function deleteFlow(id) { const all = flows(); delete all[id]; wr(FL, all); }
export function markRun(id, t) { const all = flows(); if (all[id]) { all[id].lastRun = t; wr(FL, all); } }
// Due if the scheduled minute has passed and we haven't run since then (catches up once after a restart).
export function due(f, now = new Date()) {
  if (!f.enabled || f.type === "manual") return false;
  const slot = new Date(now);
  if (f.type === "hourly") { slot.setMinutes(f.minute, 0, 0); if (slot > now) slot.setHours(slot.getHours() - 1); }
  else {
    const [h, m] = f.time.split(":").map(Number); slot.setHours(h, m, 0, 0); if (slot > now) slot.setDate(slot.getDate() - 1);
    if (f.type === "weekdays") while ([0, 6].includes(slot.getDay())) slot.setDate(slot.getDate() - 1);
  }
  return (f.lastRun || 0) < slot.getTime() && now - slot < 6 * 3600e3;    // don't fire very stale slots
}
export function nextRun(f, now = new Date()) {
  if (!f.enabled || f.type === "manual") return null;
  for (let i = 1; i <= 8 * 24 * 60; i++) { const t = new Date(now.getTime() + i * 60e3); t.setSeconds(0, 0);
    if (f.type === "hourly" ? t.getMinutes() === f.minute : `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}` === f.time
      && !(f.type === "weekdays" && [0, 6].includes(t.getDay()))) return t.getTime(); }
  return null;
}

// ---- apps: quick links
const LK = "config/links.json";
export const links = () => rd(LK, []);
export function saveLinks(l) {
  if (!Array.isArray(l)) throw new Error("links must be a list");
  const out = l.slice(0, 50).map((x) => ({ name: str(x.name, 40), url: str(x.url, 500) })).filter((x) => x.name && /^https?:\/\//.test(x.url));
  wr(LK, out);
}

// ---- apps: connector catalog (templates for Setup → Connectors). Commands per the vendors' docs.
export const CATALOG = [
  { id: "grafana", label: "Grafana", icon: "G", needs: "uv (uvx)", docs: "https://grafana.com/docs/grafana/latest/developer-resources/mcp/",
    description: "Dashboards, Prometheus and Loki queries, alerts and incidents.",
    transport: { type: "stdio", command: "uvx", args: ["mcp-grafana"], env: { GRAFANA_URL: "${GRAFANA_URL}", GRAFANA_SERVICE_ACCOUNT_TOKEN: "${GRAFANA_SERVICE_ACCOUNT_TOKEN}" } },
    secrets: [{ key: "GRAFANA_URL", label: "Grafana URL", secret: false }, { key: "GRAFANA_SERVICE_ACCOUNT_TOKEN", label: "Service account token", hint: "Grafana → Administration → Service accounts (Viewer role)" }] },
  { id: "opensearch", label: "OpenSearch", icon: "O", needs: "uv (uvx)", docs: "https://docs.opensearch.org/latest/ai-agent-integrations/mcp-server/using/",
    description: "Search logs and indices, read cluster health and mappings.",
    transport: { type: "stdio", command: "uvx", args: ["opensearch-mcp-server-py"], env: { OPENSEARCH_URL: "${OPENSEARCH_URL}", OPENSEARCH_USERNAME: "${OPENSEARCH_USERNAME}", OPENSEARCH_PASSWORD: "${OPENSEARCH_PASSWORD}" } },
    secrets: [{ key: "OPENSEARCH_URL", label: "OpenSearch URL", secret: false }, { key: "OPENSEARCH_USERNAME", label: "Username", secret: false }, { key: "OPENSEARCH_PASSWORD", label: "Password" }] },
  { id: "kafka", label: "Kafka (Confluent)", icon: "K", needs: "Node 22+ (installed)", docs: "https://github.com/confluentinc/mcp-confluent",
    description: "Topics, consumer groups, schemas and connectors on Confluent Cloud or a local cluster.",
    transport: { type: "stdio", command: "npx", args: ["-y", "@confluentinc/mcp-confluent", "-c", "${KAFKA_MCP_CONFIG}"], env: {} },
    secrets: [{ key: "KAFKA_MCP_CONFIG", label: "Path to config.yaml", secret: false, hint: "Create it with: npx @confluentinc/mcp-confluent --init-config" }] },
];

// ---- agent stats (runs, last used)
const AS = "data/agent-stats.json";
export const agentStats = () => rd(AS, {});
export function noteAgentRun(id) { const a = rd(AS, {}); a[id] = { runs: (a[id]?.runs || 0) + 1, last: Date.now() }; wr(AS, a); }

// ---- skills: workspace/skills/<name>/SKILL.md, read by the agent before that kind of job
export const skillsDir = (WS) => path.join(WS, "skills");
const SK = /^[a-z0-9][a-z0-9-]{1,47}$/;
export function skills(WS) {
  const d = skillsDir(WS); if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((n) => fs.existsSync(path.join(d, n, "SKILL.md"))).map((n) => {
    const t = fs.readFileSync(path.join(d, n, "SKILL.md"), "utf8"), m = t.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    const meta = Object.fromEntries((m?.[1] || "").split("\n").map((l) => l.match(/^(\w+):\s*(.*)$/)).filter(Boolean).map((x) => [x[1], x[2]]));
    return { name: n, purpose: meta.description || "", author: meta.author || "", body: m ? m[2] : t, updated: fs.statSync(path.join(d, n, "SKILL.md")).mtimeMs };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
export function saveSkill(WS, b, author) {
  const n = String(b.name || "").toLowerCase(); if (!SK.test(n)) throw new Error("name: lowercase letters, numbers and hyphens");
  const purpose = str(b.purpose, 200).replace(/\n/g, " ").trim(); if (!purpose) throw new Error("add the one line: what it is for");
  const body = str(b.body, 20000); if (!body.trim()) throw new Error("write the instructions a run reads");
  const d = path.join(skillsDir(WS), n), f = path.join(d, "SKILL.md"); fs.mkdirSync(d, { recursive: true });
  if (fs.existsSync(f)) fs.copyFileSync(f, path.join(d, `SKILL.${Date.now()}.md.bak`));            // every change keeps the old version
  fs.writeFileSync(f, `---\nname: ${n}\ndescription: ${purpose}\nauthor: ${str(author, 60)}\n---\n${body.trim()}\n`); return n;
}
export function deleteSkill(WS, n) { if (!SK.test(n)) throw new Error("bad name"); fs.rmSync(path.join(skillsDir(WS), n), { recursive: true, force: true }); }

// ---- flow run history (kept across restarts) and usage log
const FR = "data/flow-runs.json", US = "data/usage.json";
export const flowRuns = () => rd(FR, []);
export function logFlowRun(rec) { const l = rd(FR, []).filter((x) => x.session !== rec.session); l.push(rec); wr(FR, l.slice(-500)); }
export const usage = () => rd(US, []);
export function logUsage(rec) { const l = rd(US, []); l.push(rec); wr(US, l.slice(-5000)); }

// ---- you: preferences
const YOU = "config/you.json";
export const you = (fallbackName) => ({ name: fallbackName, model: "", tone: "engineer", theme: "system", ...rd(YOU, {}) });
export function saveYou(b) { const cur = rd(YOU, {}); const t = ["system", "light", "dark", "contrast"];
  wr(YOU, { ...cur, ...(b.name !== undefined && { name: str(b.name, 60) }), ...(b.model !== undefined && { model: str(b.model, 60) }),
    ...(b.tone !== undefined && { tone: str(b.tone, 20) }), ...(t.includes(b.theme) && { theme: b.theme }) }); }
