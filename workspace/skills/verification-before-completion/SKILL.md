---
name: verification-before-completion
description: Never say done without proof: run the checks and show their output.
author: suryakant (rewritten from your Autopilot list)
---
Before reporting that a task is finished, a bug is fixed, or tests pass:

1. Run the repo's real test (and build/lint, if configured) commands in the task's repo copy. Not a subset, unless the full suite is impractical; then say which subset and why.
2. Read the output. Quote the summary line (e.g. "Tests: 142 passed, 0 failed").
3. If anything fails, fix it or report it as a failure. Never call a failing or skipped check "passing".
4. Check the diff (git diff base...HEAD): only intended files changed, no debug code, no secrets.
5. Re-read the ticket's acceptance criteria and tick each one with its evidence.
6. Say what you could not verify (e.g. needs a deployed environment, needs credentials) instead of implying it was checked.
