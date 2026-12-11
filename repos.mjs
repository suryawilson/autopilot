// Repos for Tasks: each task gets its own git worktree and branch, so the agent can edit, build and test
// without touching the main clone, your Mac, or other tasks. Pushing goes through a tool that a person approves.
//
// config/repos.json     { "<id>": { url, branch, install, build, test } }   (no secrets)
// workspace/repos/<id>  the clone          workspace/work/<task>  one worktree per task
// Git talks to GitHub with the GitHub connector's token (from .connectors.env), passed per command and never
// written to .git/config, so the agent can't read it.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readSecrets } from "./connectors.mjs";

const run = promisify(execFile);
const CFG = "config/repos.json", ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const PROTECTED = /^(main|master|develop|release.*|prod.*|production)$/i;
export const readRepos = () => (fs.existsSync(CFG) ? JSON.parse(fs.readFileSync(CFG, "utf8")) : {});
const writeRepos = (c) => fs.writeFileSync(CFG, JSON.stringify(c, null, 2) + "\n");

const token = () => readSecrets().GITHUB_MCP_TOKEN || process.env.GITHUB_MCP_TOKEN || "";
const scrub = (m) => { const t = token(); return t ? String(m).split(t).join("•••") : String(m); };
const authArgs = (url) => {
  const t = token(); if (!t || !/^https:\/\/github\.com\//.test(url)) return [];
  return ["-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${t}`).toString("base64")}`];
};
export async function git(cwd, args, url) {
  try { return (await run("git", [...(url ? authArgs(url) : []), ...args], { cwd, maxBuffer: 20 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })).stdout.trim(); }
  catch (e) { throw new Error(scrub((e.stderr || e.message || "").toString().trim().split("\n").slice(-4).join("\n"))); }
}
export const slugOf = (url) => (url.match(/github\.com[/:]([^/]+\/[^/.]+)/) || [])[1] || "";

export const list = (WS) => Object.entries(readRepos()).map(([id, r]) => ({ id, ...r, slug: slugOf(r.url),
  cloned: fs.existsSync(path.join(WS, "repos", id, ".git")) }));

export function save(body) {
  const id = String(body.id || "").toLowerCase(), c = readRepos();
  if (!ID.test(id)) throw new Error("id: lowercase letters, digits, - or _");
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+?(\.git)?$/.test(body.url || "")) throw new Error("url: https://github.com/<owner>/<repo>");
  const cmd = (v) => { v = String(v || "").trim(); if (/[\r\n`]|\$\(/.test(v)) throw new Error("commands: one line, no backticks or $( )"); return v; };
  c[id] = { url: body.url.replace(/\.git$/, ""), branch: String(body.branch || "main").trim(), install: cmd(body.install), build: cmd(body.build), test: cmd(body.test) };
  writeRepos(c); return id;
}
export function remove(id) { const c = readRepos(); delete c[id]; writeRepos(c); }

// Clone if needed, fetch, and make this task's worktree on a new branch from origin/<branch>.
export async function prepare(WS, repoId, taskId, title, log) {
  const r = readRepos()[repoId]; if (!r) throw new Error(`unknown repo ${repoId}`);
  const clone = path.join(WS, "repos", repoId), wt = path.join(WS, "work", taskId.slice(0, 8));
  const branch = `autopilot/${(title.match(/[A-Z][A-Z0-9]+-\d+/) || [""])[0].toLowerCase() || "task"}-${taskId.slice(0, 6)}`;
  fs.mkdirSync(path.join(WS, "repos"), { recursive: true }); fs.mkdirSync(path.join(WS, "work"), { recursive: true });
  if (!fs.existsSync(path.join(clone, ".git"))) { log(`Cloning ${slugOf(r.url)}…`); await git(WS, ["clone", "--no-tags", r.url, clone], r.url); }
  else { log(`Fetching ${slugOf(r.url)}…`); await git(clone, ["fetch", "origin", r.branch], r.url); }
  if (!fs.existsSync(wt)) { log(`Creating branch ${branch}…`); await git(clone, ["worktree", "add", "-b", branch, wt, `origin/${r.branch}`]); }
  await git(wt, ["config", "user.name", "Autopilot"]); await git(wt, ["config", "user.email", "autopilot@localhost"]);
  return { repoId, path: wt, branch, base: r.branch, slug: slugOf(r.url), url: r.url, cmds: { install: r.install, build: r.build, test: r.test } };
}

export async function push(wt) {
  const branch = await git(wt.path, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (PROTECTED.test(branch)) throw new Error(`refusing to push protected branch ${branch}`);
  const ahead = await git(wt.path, ["rev-list", "--count", `origin/${wt.base}..HEAD`]);
  if (ahead === "0") throw new Error("nothing to push: commit your changes first");
  await git(wt.path, ["push", "-u", "origin", `HEAD:refs/heads/${branch}`], wt.url);
  return { branch, commits: Number(ahead), compare: `https://github.com/${wt.slug}/compare/${wt.base}...${branch}` };
}

// Bash for repo tasks: read-only commands, safe git, and the repo's own install/build/test commands.
const GIT_OK = /^git\s+(status|diff|log|show|add|commit|checkout|switch|branch|restore|stash|rev-parse|ls-files|blame|grep)\b/;
const GIT_BAD = /\b(push|remote|config|clean|filter-branch|update-ref|gc|worktree|submodule|fetch|pull|rebase|reset)\b|--force|\s-D\b|--git-dir|--work-tree|-c\s/;
export function devBashOk(cmd, wt, readOk) {
  if (/[\r`]|\$\(|\bsudo\b|~\/|\.\.\//.test(cmd)) return false;
  if (/"[^"]*\$/.test(cmd)) return false;                                         // no $VAR expansion inside double quotes
  // Look at the command with quoted text blanked out, so a commit message may contain <, >, ; or newlines.
  const bare = cmd.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "Q");
  if (/['"\n$]/.test(bare)) return false;                                         // unbalanced quotes, newlines or $ outside quotes
  if (/(^|[^2])>|</.test(bare.replace(/2>&1/g, ""))) return false;                 // no redirects except 2>&1
  if (/&/.test(bare.replace(/2>&1/g, "").replace(/&&/g, ""))) return false;                      // no background jobs
  const mine = Object.values(wt.cmds).filter(Boolean);
  const segs = bare.split(/&&|\|\||;|\|/).map((x) => x.trim()).filter(Boolean);
  const raw = (i) => segs[i];
  return segs.every((seg, i) => {
    if (/^(echo|printf|true|pwd|od|diff|cut|tr|basename|dirname|which|env\s*$|date)(\s|$)/.test(seg) && !/^env\s+\S/.test(seg)) return true;
    if (mine.some((m) => seg === m || seg.startsWith(m + " "))) return true;
    if (GIT_OK.test(seg) && !GIT_BAD.test(seg)) return true;
    if (/^(npm|pnpm|yarn)\s+(ci|install|test|run\s+[\w:-]+)(\s|$)/.test(seg) || /^(npx\s+)?(jest|vitest|eslint|tsc|prettier\s+--check)(\s|$)/.test(seg)) return true;
    if (/^(mvn|\.\/mvnw|gradle|\.\/gradlew)\s+[\w:. =-]+$/.test(seg)) return true;
    if (/^(pytest|python3? -m (pytest|unittest)|go (test|build|vet)|cargo (test|build|check)|make(\s+[\w-]+)?)(\s|$)/.test(seg)) return true;
    return !seg.includes("Q") && readOk(raw(i));
  });
}
