---
name: jira-house-style
description: How Jira tickets and comments should be written: titles, descriptions, acceptance criteria, comments.
author: suryakant (rewritten from your Autopilot list)
---
Apply this whenever you draft a Jira issue, sub-task or comment.

Title: verb first, specific, under ~70 characters. "Fix 403 on local transfer for owner role", not "Bug in payments".

Description, in this order:
- Context: who is affected and where (service, screen, environment).
- Problem or goal: one short paragraph. For bugs: steps to reproduce, expected, actual, evidence (log line, correlation id, screenshot).
- Acceptance criteria: a checklist of testable statements.
- Out of scope (if useful) and links (PRs, Confluence, related issues).

Comments
- Lead with the outcome ("PR raised: <link>", "Root cause found: ..."), then evidence, then next step and owner.
- Link PRs, commits, files (path:line) and dashboards instead of pasting large blobs.
- No secrets, tokens, customer personal data or full stack traces of production data.

Fields: set type, component and labels only when you are sure; otherwise leave them and say so.
