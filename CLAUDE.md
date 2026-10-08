# CLAUDE.md

## Subagents

Delegate to Haiku subagents (`model: "haiku"`) for work that has a short answer that is easy to check:

- Searching the codebase (where something is defined, used, or parsed).
- Reading logs and CI output, and reporting what failed and why.
- Summarizing datasheets, Neware docs, and other reference material.
- Running tests (`npx vitest run`) and reporting the failures.

Keep in the main session:

- Protocol and cycle logic, step-file generation/inspection rules, and safety limits (currents, voltage
  cutoffs, end conditions).
- Edits that depend on each other.

Don't split implementation across parallel agents or by role (UI / parser / simulator). The main session
writes the code and checks subagent results before acting on them.
