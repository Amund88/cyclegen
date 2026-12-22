# CycleGen — battery cycling protocol generator & visualizer

Two tools on one time axis:

- **Build** — assemble a protocol visually and export a Neware step file (`.xml`) for BTS 7, or on trial for BTS 8.
- **Inspect a file** — open an existing Neware step file and see what it will actually do, with bugs flagged.

Both views show the protocol as a **step table** and simulate it on a simple cell model, plotting
**voltage and current against time**: the whole run (zoom and pan), and a zoom on the selected step's run.
Problems are listed as notes directly under the step they belong to and marked on the time axis.

All currents are **C-rates relative to the cell**: enter `0.5`, `C/3`, or even `1.5A` / `150mA` and it is
converted to C with the nominal capacity in the cell row. Amps are only used in the exported file and shown
next to each value as a hint. Changing the capacity in Build asks whether to **keep the amps** (C-rates change)
or **keep the C-rates** (the exported amps change); either way it is one undo step.

Inspect has its own cell row (it starts as a copy of the Build cell and is kept for the next file you open), so
inspecting a file never touches the Build draft. File currents (A) are
converted to C with that capacity, so set the cell the file was written for; a note warns when the file's
voltages or currents don't fit the cell row (and offers a built-in chemistry whose window matches).
**Edit in Build** takes the file's cell along, so the exported amps are the file's.

**Check every file before it runs on a channel.** The simulation is a simple cell model and the checks catch
common mistakes, not every mistake. Review currents, voltage cutoffs, safety limits and end conditions in BTS
before starting a test. The software comes with no warranty (see [LICENSE](LICENSE)).

## Using it

```sh
npm install
npm run dev     # http://localhost:5173
npm test
npm run build
```

**Build**

- The table is the editor. Click a value and type; `Enter` commits and moves down, `↑`/`↓` move between rows,
  `Esc` reverts. Time accepts `90s`, `30m`, `1h30m`, `2d`, `1:30:00` (h:m:s; `1:30` is rejected as ambiguous); capacity limits are % of nominal.
- Add steps with the links under the table (inserted after the selected row). Change a step's type with its
  type menu; values that still apply are kept.
- Row actions on hover: move up/down, duplicate, delete. Keyboard: `Del`, `Ctrl+D`, `Alt+↑/↓` to move,
  `↑/↓` to select, `Shift` to extend, `Ctrl+Z` / `Ctrl+Shift+Z`. Undo also covers the cell row and model
  (capacity, window, chemistry, R, τ). Numbers accept a decimal comma (`0,5`).
- Shift-click a range of rows, then **Wrap in loop**. Loops point at their start step by id, so moving or
  deleting steps never silently retargets a loop; brackets in the left gutter show loop spans.
- Click the chart to select the step running at that moment. Wheel zooms; drag, Shift+wheel or a sideways
  swipe pans; double-click fits. The draft is kept in browser storage.

**Inspect**

- Drop or open a `.xml` step file (read locally, nothing is uploaded), or use **Buggy example**.
- Each row shows the raw values from the file under what they mean in C, V and seconds, plus how many times
  the step ran, how long it took and **what ended it** (cutoff voltage, stop current, time limit, safety trip…).
- Click a note to jump to the step and the moment it goes wrong. **Edit in Build** copies the file into Build.

**Measured data** (`.ndax`, BTS 8): open the data file in Inspect and it is compared with the step file stored inside
it: how many of the planned step runs were done and in the right order, set against measured current, what ended each
step, limits that were passed or never reached, safety limits exceeded, first and last capacity per step. **Compare
with the Build protocol** checks that the step file on the tester is the one you planned, value by value. Limits: what
ended a step is judged from its last values; only the three-table `.ndax` layout (ndc version 11 and 14) is read; the
older `.nda` is not. The binary layout follows [NewareNDA](https://github.com/Solid-Energy-Systems/NewareNDA)'s reader.

**Formation** (New / example → Formation…): wetting rest, optional precharge from 0 V (lower voltage protection
off only until the cell is precharged), initial charge, formation CC-CV, aging for N days at a chosen SOC,
optional **degassing**, capacity check cycles and a storage SOC. Steps get labels (Wetting, Aging, …) that show
in the table and on the time axis; labels are not part of the Neware file.

**Pulse resistance** (New / example → Pulse resistance…): full charge, then at each SOC a rest, a discharge pulse and an
optional charge pulse. These are ordinary CC steps with a time limit; the pulses and the rests right after them record
every 0.1 s (adjustable, check what your tester can do) while the rest of the test records at the normal interval.

**Safety limits per step.** The shield button on a row (Safety on a phone) opens that step's lower, upper and current limits. They start as
the protocol's; once one is changed the step keeps its own set, until it is equal to the protocol's again.

**Another voltage window.** Changing the chemistry or the window offers to move the voltages and safety limits that
followed the old one (top, bottom, 0 V precharge target, limits up to 0.3 V outside). Other voltages are listed, not changed.

**Save plan** (next to Undo) stores the whole plan as a `.json` file, with labels, cell and start state, which a step file
can't hold. Import opens it again. The app also keeps the current plan and its undo steps over a reload, per browser tab.

**Numbers.** A decimal comma works (`0,5`). `1,500mA` is refused, because it could mean 1.5 or 1500.

**Constant power** (CP charge / CP discharge) steps take watts. They are simulated and checked, including the current they
reach at low voltage and a power the cell cannot deliver, but **not exported**: Neware step files have a `Pow` field, and
no public source or file seen so far tells its unit. A step file saved from BTS with one constant-power step settles it.

**Off-tester steps** (Pause, e.g. degassing) are shown on the time axis. Export (choice next to the button):
- **One file** (default): the pause is written as an End step, so the test stops there. After degassing, start
  the same file again from the next step (the file's remark says which). A mid-file End is read back as a pause.
  In Inspect the simulation stops at it, like the channel; **Simulate as restarted after End** shows the rest.
- **Split at pauses**: one file per part (`name_part1.xml`, `name_part2.xml`, …), run in order on the same channel.

**Start state** belongs to the protocol: a formation starts at 0 V, its part 2 starts charged. For an opened file
the start is guessed from the first step (a discharge → 100 % SOC; a charge with lower protection off → 0 V)
and can be changed under Start.

**Full / Compressed** (run chart): Compressed shows the whole protocol with every loop cut down to its first
2 runs and long steps (> 12 h, e.g. aging) cut to their first and last 2 h. Brackets above the plot show each loop
(`×47 · 2 shown`), cuts are marked `//` on the time axis (hover for what was cut), and the axis still shows real
test time.

**Run past safety trips** (status line): off, the simulation stops where the channel would stop the test.
On, it keeps going and records each trip, which is how you find the second and third bug in one pass.

## Agent use (talk to an AI, get a protocol)

`tools/cyclegen.mjs` runs the same model, simulator, checks and Neware writer without the browser, so an AI agent
can build a protocol from a conversation, check it, show it and write the file:

```sh
node tools/cyclegen.mjs formation --capacity 5 --chemistry LFP --set degas=true -o protocols/formation.json
node tools/cyclegen.mjs check  protocols/formation.json        # report: test time, per-step runs/end reasons, issues
node tools/cyclegen.mjs plot   protocols/formation.json        # formation.html: V/I plot, checks, step table
node tools/cyclegen.mjs export protocols/formation.json -o out # Neware .xml; refused while the check has errors
node tools/cyclegen.mjs inspect some_file.xml --capacity 3     # explain a file + a spec that exports it back unchanged
node tools/cyclegen.mjs compare data.ndax protocols/formation.json   # did the tester do what was planned?
```

The input is a **protocol spec** (JSON): the cell (capacity required), steps with friendly values (`"C/3"`, `"1.5A"`,
`"30m"`, `"80%"`) and loops that point at a step's name, label or number. Unknown keys and fields a step type
doesn't use are refused, so a typo fails instead of vanishing. Format: `.claude/skills/neware-protocol/references/spec.md`.
The skill `.claude/skills/neware-protocol/` tells Claude how to use all of this in a conversation (ask for the cell
first, check, plot, summarize, export only when asked). Code: `src/agent/` (spec, report, static SVG/HTML plot).
**Protocol library.** `protocols/*.json` is shared by the agent and the app. In `npm run dev` the Build tab lists
it under **Library…** (opening a spec also sets the cell), **Save to library** writes the draft back as a spec,
and a spec the agent writes or changes shows up in the app straight away (if it is the one open, the app offers
the new version). **Save as…** builds a new protocol on an earlier one: it saves under a new name (suggesting
`<name> v2`), records `basedOn`, and leaves the original file as it was; the menu shows what each came from. A save never silently overwrites a file that changed on disk since it was opened. The dev
server provides this (`tools/protocol-library.mjs`); a built, static app has no library.

The skill is part of the app: it is versioned with the code, and `tests/skill.test.js` fails if its examples, step
types, formation options, chemistries or commands drift from what the code does. Claude Code picks it up when it is
opened in this folder; its test cases are in `.claude/skills/neware-protocol/evals/`.

## What the checks catch

Static, from the step list:

- Charge voltage above the cell max, discharge cutoff below the cell min, rates above the cell's max C.
- A fresh cell at 0 V whose first charge is faster than C/5 (published formation protocols mostly use C/20 to C/10).
- Safety limits at or inside the charge/discharge voltages (trips at the end of every charge), or only a few mV
  outside them; no safety limits at all; current safety at or below a programmed current.
- CC-CV stop current ≥ CC current; steps with no end condition; CC steps with no cutoff voltage.
- Loops that point forward or at nothing, loops that overlap without nesting, repeat counts < 1 or = 1,
  loops with no charge or discharge, steps after an End step, unknown Neware step types.

From the simulated run:

- Safety trips, with the time and step where they happen.
- Steps that end immediately because their cutoff is already met (e.g. a CC charge to 4.2 V right after a
  CC-CV to 4.2 V, or a charge pulse at 100 % SOC).
- Over/under-charge beyond nominal capacity; cutoffs the cell can never reach.
- Time or capacity limits that end a step before its voltage/current condition.
- SOC drifting across loop iterations (unbalanced charge/discharge).
- CV steps whose inrush current is only limited by the channel.

## The simulation model

The curves are typical shapes, not a specific cell. The sodium-ion one (NVPF / hard carbon) is computed from the electrode
curves of Chayambuka et al., Electrochim. Acta 404 (2022) 139764, as published in [PyBaMM](https://github.com/pybamm-team/PyBaMM).
Commercial sodium-ion cells often have a layered-oxide cathode instead, with another curve and window: not covered.

OCV(SOC) curve per chemistry (rescaled so 0–100 % SOC spans the cell's min–max voltage), a series resistance
and one RC pair, with resistances given as overpotential per C (defaults ≈ 50 mΩ for 3 Ah: R₀ 50 mV/C, R₁ 100 mV/C,
τ 900 s, so a C/2 CC-CV spends ~20 min in CV). CV phases are solved implicitly, with the current varying linearly within
each step and the step size following how fast the current changes. Each step runs
with adaptive time steps and ends exactly on the limit that fires. Loops follow Neware semantics: a Cycle step
with count *N* runs its block *N* times in total, and inner loop counters reset when the loop exits.

`tools/oracle/` holds an independent reference simulator (Python, fixed time step, written from this description
rather than from the code); `node tools/oracle/compare.mjs` checks the app against it on random protocols.

It is meant for timing, ordering and end conditions — not for predicting capacity or fitting data. Every result
depends on the assumed starting SOC, which is in the side panel.

## Neware file format notes

Written as BTS7 config version 15 with `Scale=1000`, with this unit scaling:
voltage ×1e4 (0.1 mV), current ×1e6 (µA), time ×1e3 (ms),
capacity Ah×3.6e9. All values are written as integers. CC steps use `Stop_Volt`; CV and CC-CV steps use
`Volt` + `Stop_Curr` (+ `Curr` as the CC current / CV current limit). Loops use `Start_Step` (1-based) and
`Cycle_Count`. The safety window and record conditions are written into every step; files with different
limits per step keep them per step; the same goes for record conditions (e.g. pulses recorded every 0.1 s). Remark is the protocol's remark (or its name if empty). The file is declared
GB2312, so text is written as ASCII: accents are dropped (`før` → `for`) and other scripts become XML character
references. Opened files are read as UTF-8 if valid, otherwise as GB18030.

Importing a file and exporting it again keeps what the model doesn't represent: pulse and simulation
definitions, Pow/RI/DV limits, `Param1`, extra protections (current lower, delay times, …), Creator, Remark,
`PN`, `SCQ`, `Operate` and the start step (`Head_Info/Start_Step`, which the simulation also starts from).
Anything else the reader doesn't know is kept as raw XML and written back in the same container: Aux
(auxiliary channel, e.g. temperature) limits and protections, unknown fields and attributes, and blocks next
to `Head_Info`/`Step_Info`. None of it is simulated or checked: opening such a file warns, the affected steps get
a note, and the export message lists them. Unknown fields come back at the end of their container rather than
in their original position. Known fields on a step type that doesn't use them (a `Volt` on a Rest, a `Time` on
a loop step, values on End steps) are kept raw the same way. A CC step's cutoff is only `Stop_Volt`: a `Volt` on
a CC step is kept but not trusted as a cutoff, so the step is checked as having none. `Scale` and the config
`version`/`type` are written back as read (values are still read and written assuming `Scale` 1000, which is
flagged). Extra attributes on known fields can't be kept and are reported when the file is opened.
Unsupported step types are kept as-is and skipped in the simulation. A file with the same `StepN` tag twice is
refused.

Not expressible in a version-15 step file: stopping on a capacity criterion such as "end when a checkup
delivers < 70 % of the first checkup". BTS 7.6 IF conditions only cover voltage, time, temperature and current.
BTS 8/9 can do it with Set (store DischargeAh in User1/User2) plus an Expression jump (e.g.
`User2-0.7*User1 < 0` → End) in a later step; this app does not write those steps.

What is known about the open points (searched November 2026; no public step-file spec or BTS-written step file
was found):

- **Step codes.** NewareNDA's table of status codes in BTS *data* files
  ([`dicts.py`](https://github.com/Solid-Energy-Systems/NewareNDA/blob/master/NewareNDA/dicts.py)) matches the
  app's codes for every type both list (1–5, 7) and gives 19 = CV_DChg, 20 = CCCV_DChg, as assumed here. It also
  names codes the app keeps but doesn't model (8/9 CP, 10 CR, 13 Pause, 16 Pulse, 17 SIM, 21 Control, 22 OCV,
  26/27 CP-CV); Inspect shows those names. Strong evidence, but from data files.
  The same Issue60 file ties codes 1, 2, 4 and 5 (CC charge, CC discharge, rest, loop) in a BTS 8 *step file* to what
  the channel did. For BTS 7 step files, and for the other codes, it is still unconfirmed.
- **`Curr` on CV steps.** The BTS 7.6 manual (section 3.2) says the Current column "limits the maximum current
  output value of the channel in the CVC step". Its CV discharge example adds that without a current "the
  starting current ... may reach the full scale current". That supports reading `Curr` as a current limit on CV
  steps. The manual has no example of a pure CV *charge*.
- **`Cycle_Count`.** The total number of runs, as assumed, in BTS 8: in a public BTS 8 test (NewareNDA's Issue60
  file, step file and data together) all 7 finished loops with `Cycle_Count` 3 ran exactly 3 times. **BTS 7 is still
  unconfirmed**; its manual (7.6) says a cycle step set to 5 "will be performed 5 times", which points the same way.
- **`Cap` unit.** Not settled: the manuals don't say how the capacity limit is stored. ×3.6e9 (µA·s) is consistent
  with the time and current units, but unconfirmed.

Still to confirm on BTS 7: the `Cycle_Count` meaning, the `Cap` unit, `Curr` on a pure CV charge, and the step codes
in a step file. Still to confirm on BTS 8: the `Cap` unit, `Curr` on a pure CV charge, and the codes not named above.

`examples/bts-check.xml` (written by `node tools/bts-check.mjs`) answers all four in about 40 minutes on a 1 Ah
cell at 30–70 % SOC: open it in BTS and check the step names, run it, then compare the data with the notes at the
top of `tools/bts-check.mjs`. Also save the file from BTS and drop the saved copy into `tests/fixtures/bts/`:
every file there is round-trip tested (`npm test`), which checks the reader against a file BTS itself wrote.

No access to BTS yourself? [docs/bts8-check.md](docs/bts8-check.md) is a ten-minute check to send to someone who has BTS 8.

### BTS 8 step files

BTS 8 writes config version 17. Such files can be opened, checked and simulated. A file **opened from BTS 8 is not
written back**: export refuses it in the app and on the command line.

BTS 8 can store a current both in mA and as a C-rate. The mA value is used; Inspect says which cell capacity the C-rates
belong to, and warns when the two disagree.

**Writing BTS 8 files is a trial.** Choose "BTS 8 file (trial)" next to Export, or `export --bts8`; the file name ends in `_bts8`. No file written here
has been opened in BTS 8 yet, so compare every value in BTS before starting. The layout and units follow the exporter in
Empa's [aurora-unicycler](https://github.com/EmpaEconversion/aurora-unicycler) (MIT), whose docs say it was tested on
BTS 8.0.0. It has no CC-CV step, no capacity limit on a step and no safety limits on a step. For those three, the fields
written here agree with two other public projects: [neware8](https://github.com/Interphases-Lab/neware8), a driver for a
BTS 8 controller based on captured traffic from Neware's own software (CC-CV fields, `Cap` in mA·s, signed current limits per
step), and [bmgen](https://github.com/DigiBatt/bmgen) (CC-CV charge). That was checked by reading their code, not by running a
file. `examples/bts8-check.xml` (1 Ah cell, made by `tools/bts-check.mjs`) holds one of each: open it in BTS 8
without starting it and compare. Safety limits and recording are written once for the file when all steps share them,
otherwise on every step. A protocol carrying settings from an opened file that can't be converted is refused.

What differs from version 15, seen in two public `.ndax` files (a zip holding
`Step.xml` and the measured data) from the
[NewareNDA](https://github.com/Solid-Energy-Systems/NewareNDA) test data:

- `Is_Select` is left out; a field that is present is set.
- `Scale` is 1, and currents are in mA with decimals. Confirmed: 0.06644 in the file, 0.0664 mA measured.
  Voltage (0.1 mV) and time (ms) are unchanged, also confirmed against the data.
- Capacity is read as mA·s, i.e. 1000 times coarser than in version 15, like the current. Two
  things agree on it: Empa's exporter writes capacity that way, and the one capacity protection in those files reads as
  exactly 58 Ah, next to a 115 A current limit. No step seen so far stops on capacity, so a file with such a limit gets
  a note. Opening the data of a test that stopped on
  capacity settles it: the comparison shows measured against set.
- Current protection is signed: the upper limit guards charge, a negative lower limit guards discharge.
- `Whole_Prt` holds file-level protection and recording. It is used where a step has none of its own; where the two
  differ, or a step sets only some of its limits, the step's own limits are used first and a warning says so.

## Layout

```
src/core/      cell model, protocol model, simulator, checks, examples (no DOM)
src/neware/    Neware XML read/write, .ndax data reading
src/ui/        step table, time chart (SVG), labels
src/app/       the app: state + persistence, render, edits + undo, simulation, files, events
src/main.js    entry point: layout, charts, boot
src/agent/     headless interface for agents: protocol spec, report, static plot
tests/         vitest: simulator, checks, Neware round-trip, parsing, agent CLI
tools/cyclegen.mjs  command line: check / plot / export / inspect / formation
tools/oracle/  independent Python reference simulator + comparison script
```

## License

MIT, see [LICENSE](LICENSE).
