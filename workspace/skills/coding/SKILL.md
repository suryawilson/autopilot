---
name: coding
description: How to change code in a task's repo copy: small, tested, matching the repo's own style.
author: suryakant (rewritten from your Autopilot list)
---
You work in the task's own git worktree on an autopilot/... branch. Never touch the base branch.

1. Understand first: read the ticket, then find the code with Grep/Glob. Read the files you will change and their tests.
2. Plan: post a short checklist of the change (files, approach, tests) before editing.
3. Match the repo: its formatting, naming, error handling, logging and test style. Do not reformat unrelated code or add dependencies unless the ticket needs them.
4. Keep the diff minimal and focused on the ticket. No drive-by refactors; list them as follow-ups instead.
5. Add or update tests that fail before the change and pass after it.
6. Run the repo's configured build and test commands (repo_info lists them) and fix failures you caused (see verification-before-completion).
7. Commit with a message that starts with the ticket key: "ABC-123: what changed".
8. Never commit secrets, generated build output or large binaries. Never change CI config, secrets or protected branches.
