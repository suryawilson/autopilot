---
name: subagents
description: When and how to split work across subagents.
author: suryakant (rewritten from your Autopilot list)
---
Only when the agent is allowed subagents (the rules say how many at once and how deep).

Use subagents for independent, read-heavy work that can run in parallel: searching several repos, reviewing several files, checking several tickets. Do not use them for small tasks or for steps that depend on each other.

For each subagent give: the exact question, where to look, what to return (format and length), and that it must not change anything. Combine their results yourself and check any surprising claim before relying on it. Never let a subagent make writes (pushes, Jira or GitHub changes); do those yourself so they go through approval.
