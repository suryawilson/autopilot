---
name: repo-fetch
description: Get the right repo and branch before answering questions about code.
author: suryakant (rewritten from your Autopilot list)
---
Answers about code must come from the code, not memory.

1. If the task has a repo, call repo_info to see the path, branch, base and commands.
2. Repos without a task copy live under workspace/repos/<id>; read them there. If the repo you need is missing, ask the user to add it in Setup -> connections -> Repos (URL, base branch, test command). Do not clone by hand.
3. Before claiming something "is implemented like X", check which branch you are reading and say it (git log -1 on that branch).
4. Search with Grep for symbols, endpoints, config keys and error messages; open the files and cite path:line.
5. For behaviour questions follow the path end to end: entry point -> handler -> service -> data access, citing each hop.
