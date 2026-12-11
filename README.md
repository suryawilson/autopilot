# Autopilot prototype
Investigation console on the Claude Agent SDK. No build step.

    npm install
    cp .env.example .env     # optional: CLAUDE_CODE_OAUTH_TOKEN, or just be logged into `claude`
    npm start                # http://localhost:4747   (IntelliJ: run configuration "Autopilot server")

Drop docs in `workspace/docs`, clone repos into `workspace/repos/<name>`, then ask questions.

## Connectors (Setup → Connectors)
MCP servers the agent can read from: Jira/Confluence (Atlassian's MCP server), GitHub (read-only mode), or any MCP URL/command via "Add a connector".
- `config/connectors.json`: what each connector is, which environments use it, which tools are allowed. No secrets, only `${PLACEHOLDERS}`.
- `.connectors.env`: the tokens (git-ignored, chmod 600). Written by the Connectors page or by hand. Never sent back to the browser, never in the agent's environment.
- A connector only runs when its tokens are set and it's switched on for the environment. Only ticked tools are allowed; tools whose name says they change data (create, update, delete, add, transition, ...) are always blocked.

Postgres MCP: enable in `config/environments/pre.json` (+ set PRE_POSTGRES_URL); startup refuses it unless `--access-mode=restricted`.

Guards: (1) read-only MCP flags, (2) disallowedTools, (3) PreToolUse hook: fsGuard (workspace only, writes only scratch), Bash allowlist, mutating-MCP deny, connector allow lists. Secrets (PRE_*, ADO_*, DATABASE_*, connector tokens) are stripped from the agent env.
The server listens on 127.0.0.1 only and refuses cross-site POSTs (there's no login yet).
## Sections
- **Home**: start a chat or task, see what's running, what needs you, and today's outcomes.
- **Chats**: the knowledge base. Answers from `workspace/docs` (Setup → memory), notes saved from chats, repos, Confluence. Never changes anything.
- **Tasks**: work on Jira tickets. Pick a repo (Setup → connections → Repos); each task gets its own git worktree in `workspace/work/` and a branch `autopilot/<ticket>-<id>`. It may edit there and run the repo's install/build/test commands and safe git. Pushing (`repo push_branch` tool), opening PRs and Jira changes each wait for Approve. Never merges or pushes protected branches.
- **Agents** (`config/agents.json`): saved helpers: purpose, instructions, built-in tools, connections, skills, model, tone.
- **Flows** (`config/flows.json`, history in `data/flow-runs.json`): an agent + prompt on a schedule (weekdays/daily/hourly) or manual. Only runs while the server is running.
- **Apps**: connector catalog (Grafana, OpenSearch, Kafka) and quick links (`config/links.json`).
- **Setup**: skills (`workspace/skills/<name>/SKILL.md`), connections + repos, secrets (status only), memory, you, usage (`data/usage.json`), appearance, admin.

Prototype shortcuts: in-memory sessions (lost on restart), no auth, single pod.
