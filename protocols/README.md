# Protocol library

Protocol specs (`*.json`, format: `.claude/skills/neware-protocol/references/spec.md`) shared by the app and
the AI agent. In `npm run dev` the Build tab lists them under **Library…** and **Save to library** writes the
current draft here; a spec the agent writes or changes shows up in the app without a reload. To build on an
earlier protocol, open it and use **Save as…**: the copy gets a new name and `basedOn`, the original stays.

Plots (`*.html`) are generated and not kept in git; exported Neware files (`*.xml`) are, so the file that ran
on a channel stays next to its spec.
