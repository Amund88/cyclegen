---
name: neware-protocol
description: Design, check, simulate, plot and export battery cycling protocols for Neware BTS testers (BTS7 .xml step files) with the CycleGen tool, from a conversation. Use this whenever the user wants to make, change, explain or review a cell test protocol — formation, cycle life, capacity check/RPT, rate test, pulse/rest sequences, aging, degassing stops — or opens/asks about a Neware step file (.xml), even if they never say "Neware" or "CycleGen" (e.g. "lag en formasjonsprotokoll for en 5 Ah LFP-celle", "what does this xml do?", "100 cycles at 1C with a checkup every 50", "vis meg protokollen").
---

# Neware protocols with CycleGen

CycleGen (the repo this skill ships with: the folder three levels above this file) is a protocol
builder for Neware BTS7 step files. Its command line runs the app's own simulator, checks and file writer
without the browser, so you can work like this:

> user describes a test → you write a **protocol spec** (JSON) → `check` → `plot` (HTML) → user reacts →
> you edit the spec → … → `export` the `.xml` when the user wants the file.

The spec file is the source of truth for the conversation: edit it rather than rebuilding it from memory,
so nothing the user already agreed on drifts.

## Commands

Run from the repo root (`npm install` once if `node_modules` is missing), or call the script by its full path:

```
node tools/cyclegen.mjs check   <spec.json | file.xml>   [--json]          # simulate + check, report
node tools/cyclegen.mjs plot    <spec.json | file.xml>   [-o out.html]     # HTML report with V/I plot
node tools/cyclegen.mjs export  <spec.json> [-o dir]     [--force] [--bts8]  # write Neware .xml file(s)
node tools/cyclegen.mjs inspect <file.xml> --capacity <Ah> [--chemistry X] [-o spec.json]
node tools/cyclegen.mjs compare <data.ndax> [plan.json | plan.xml] [--capacity <Ah>] [--json]
node tools/cyclegen.mjs formation --capacity <Ah> --chemistry X [--set key=value …] -o spec.json
node tools/cyclegen.mjs pulse --capacity <Ah> --chemistry X [--set key=value …] -o spec.json
node tools/cyclegen.mjs example <formationCycling|cycleLife|…> --capacity <Ah> -o spec.json
```

`.xml` input also takes `--vmax/--vmin`, and `--restart-after-end` (simulate past a mid-file End step).
`--ignore-safety` keeps simulating after a safety trip, to find the next bug in one pass. Exit codes:
0 ok, 1 bad input (spec problems are listed — fix all of them), 2 the check found errors (`compare`: differences), 3 export refused.

## Where things are saved: the protocol library

Save every spec in the repo's **`protocols/`** folder (`protocols/<Name>.json`), and the plot (`.html`) and
exported files (`.xml`) next to it. That folder is the app's library: with `npm run dev` running, the Build tab
lists it under **Library…**, a spec you write or change there shows up in the app at once, and the user can
edit it by hand and **Save to library** back into the same file. So:

- Use a clear file name (`LFP5Ah_Formation.json`, not `spec.json`), and don't overwrite someone else's
  protocol: pick a new name if the file exists and isn't the one you're working on.
- **Building on an earlier protocol** ("like last time but 1.5C", "the formation from March with 7 days
  aging"): find it in `protocols/` (list the folder, read the candidates, ask if more than one fits), copy it
  to a new file (`<name> v2.json`, or a name that says what changed), set `"basedOn": "<original file>"` and
  `name`, then edit the copy. Leave the original as it is: it may be the file that ran on a channel. Only
  change a protocol in place when the user says to.
- Read the spec again before each edit — the user may have changed it in the app since your last turn — and
  edit that version rather than rewriting the file from memory.
- Tell the user the file name, so they can open it in the app.
- Plots are regenerated and not kept in git; specs and exported `.xml` files are.

## Workflow

**1. Pin down the cell first.** Chemistry (NMC, NCA, LFP, LCO, LTO, NVPF sodium-ion), nominal capacity in Ah, and the voltage
window if it differs from the chemistry default; max charge/discharge C if the user knows them. The
capacity matters most: every current in the file is written in amps from it, so a wrong capacity makes a
wrong file that still looks plausible. If the user didn't say, ask — never assume a capacity. Chemistry
defaults (4.2/2.5 V for NMC, 3.65/2.5 V for LFP, …) are fine to state and use if the user agrees.

**2. Write the spec.** Read `references/spec.md` for the format (types, fields, units, loops, safety,
start state, pauses). Useful habits:
- Currents as C-rates (`"C/3"`, `0.5`) unless the user thinks in amps (`"1.5A"` is fine too).
- Give phases a `label` (Formation charge, Checkup, Aging…): it shows on the plot and in the report.
- Loops: `{"type": "Cycle", "target": "<name or label of the first step>", "count": N}` — N is the number
  of runs **in total**, not extra repeats.
- For formation, start from `formation` (the app's builder with sensible, labelled steps) and adjust,
  rather than writing it from scratch.
- For a stop off the tester (degassing, moving the cell) use a `Pause` step; it becomes an End step in the
  file (the operator restarts from the next step), or separate files with `"exportMode": "split"`.

**3. Check, then fix or ask.** Run `check`. Errors and warnings are about the protocol, so treat them as
findings: fix the ones that are clearly your own slip (typo, wrong direction, missing cutoff); for the ones
that are a real choice (a time limit that ends the CV phase early, a rate above the cell's max, safety
limits) tell the user what the check says and what you suggest, and let them decide. Info notes are
context; mention them only if they matter to the user.

**4. Show it.** Run `plot` and give the user the HTML path; on Windows you can open it with
`start "" "<path>"`. In the reply, summarize what the run does in a few lines: total test time, the phases
in order with their key numbers (rate, voltage, amps at the stated capacity), what ends each phase, loop
counts, and the remaining warnings. The user reads your summary first; the plot is for checking it.

**5. Iterate.** When the user asks for changes, edit the spec, re-run `check` and `plot`, and say what
changed (e.g. "total time 6d 2h → 5d 20h; step 9 now stops at C/20").

**6. Export only when asked.** `export` writes the `.xml` (one file, or one per part in split mode) and
refuses while the check has errors. Don't pass `--force` on your own: only if the user has heard the error
and decided to export anyway. Relay the notes `export` prints (amps written for which capacity, where the
test stops and must be restarted, that step labels are not in the file).

Two limits to state before the user plans around them:
- **BTS 8** (`--bts8`, or `"exportFormat": "bts8"`) is a trial: no such file has been opened in BTS 8 yet. Say so, and
  that every value must be compared in BTS before starting. Ask which BTS version the tester runs if it is not known.
- **Constant power** (`CP_Chg`/`CP_DChg`) can be planned and simulated, not exported in any format.

**Existing files.** For "what does this file do?" use `inspect` with the capacity of the cell it was
written for (ask if unknown; the report warns when the file's voltages or currents don't fit the cell).
It prints a report and writes a spec next to the file (or to `-o`): to change the file, edit that spec and
`export` it — data the spec doesn't model (Aux channels, pulse/sim definitions, extra protections) rides
along in `_file` fields and is written back unchanged; leave those fields alone. If the original file is in the output
folder and would change, the export is written next to it as `<name>_edited.xml`. A BTS 8 file (config version
17) can be inspected but not exported, not even with `--force`: say so before the user starts editing it. An End step in the middle
of a file stops the channel there; the report says so, and `--restart-after-end` shows the rest.

**Finished or running tests.** `compare` reads a BTS 8 data file (`.ndax`), checks it against the step file inside
it, and, given the plan, checks that the tester has the planned steps. Lead with the summary line, then the
differences. What ended a step is inferred from its last values: say so if the user is about to act on it.

## Being straight about what this is

- The simulation is a simple cell model (OCV + R + one RC pair). It is good for timing, order and end
  conditions of steps, not for predicting capacity or fade. Say "the simulation estimates" for times.
- The checks catch common mistakes, not every mistake. Don't call a file safe or ready to run; say the
  checks found no problems and that the user should review currents, cutoffs, safety limits and end
  conditions in BTS before starting it.
- Two Neware semantics are assumed but not verified on a BTS 7 tester: `Cycle_Count` = total runs (confirmed
  in BTS 8 data), and the capacity-limit unit. If a protocol depends on them (exact loop counts, capacity-limited steps),
  mention it once; `examples/bts-check.xml` in the repo is the test file that settles them on a channel.
- The browser app (`npm run dev` in the repo, http://localhost:5173) shows the same protocol interactively:
  the user can open an exported `.xml` in its Inspect tab, or Import it into Build to edit by hand.

## Talking to the user

Match the user's language (Norwegian or English) and their level: a cell engineer wants numbers and step
logic, not an explanation of CC-CV. Keep replies short — the spec, report and plot hold the detail.
