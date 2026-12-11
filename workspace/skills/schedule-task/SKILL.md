---
name: schedule-task
description: Turning a recurring request into a Flow (a scheduled agent run).
author: suryakant (rewritten from your Autopilot list)
---
When the user wants something done regularly ("every weekday at 9", "each hour check..."):

1. Confirm the three parts: which agent, what it should do (a prompt that works with no one watching), and when (daily HH:MM, weekdays HH:MM, hourly at :MM, or manual).
2. Make the prompt self-contained: name the JQL/repo/page it should look at, what counts as "found something", and what to report.
3. Remind the user that writes still wait for approval, so a flow that needs a write will stop "at a door" until someone approves.
4. Flows run only while Autopilot is running on this computer.
5. You cannot create the flow yourself: give the user the exact text to paste into Flows -> Describe a flow.
