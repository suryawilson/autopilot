---
name: jira
description: Read, search, create and update Jira issues through the Jira connection, safely.
author: suryakant (rewritten from your Autopilot list)
---
Use the Jira connection (tools named mcp__jira__*). Never guess an issue's contents: fetch it.

Reading
1. Fetch the issue by key first. Read summary, description, acceptance criteria, status, assignee, labels, components, fix version, linked issues and the latest comments.
2. To search, write JQL and say which JQL you ran. Start narrow (project + key words + status), widen only if nothing comes back.
3. Attachments and linked Confluence pages are part of the ticket: open them when they matter (see reading-attachments).

Writing (every write waits for the user's Approve)
1. Only write when the user's request asks for that change.
2. Before the call, say exactly what will change: issue key, field, old value, new value, or the comment text.
3. One change per call. If a write is denied, do not retry it; report it.
4. Transitions: list the available transitions first and use the exact one; never skip workflow states.
5. New issues and comments follow jira-house-style.

Report
- Always give issue keys as links, and say what you read vs what you inferred.
