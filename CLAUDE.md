# CLAUDE.md

## Subagents

Delegate to Haiku subagents (`model: "haiku"`) for work that has a short answer that is easy to check:

- Searching the codebase (where something is defined, used, or parsed).
- Reading logs and CI output, and reporting what failed and why.
- Summarizing datasheets, Neware docs, and other reference material.
- Running tests (`npx vitest run`) and reporting the failures.

Give every subagent a bounded task:

- One clear goal, and the scope it may touch (files, directories, commands).
- What "done" looks like, and the exact shape of the answer (e.g. file:line list, failing test names + error).
- Read-only unless the task explicitly says otherwise; no commits or pushes.
- Report back to the main session only — findings, not file dumps. Say what was not checked or is uncertain.

Keep in the main session:

- Protocol and cycle logic, step-file generation/inspection rules, and safety limits (currents, voltage
  cutoffs, end conditions).
- Edits that depend on each other.

Don't split implementation across parallel agents or by role (UI / parser / simulator). The main session
writes the code and checks subagent results before acting on them.
