# CycleGen — battery cycling protocol generator & visualizer

Two tools on one time axis:

- **Build** — assemble a protocol visually and export a Neware BTS7 step file (`.xml`).
- **Inspect a file** — open an existing Neware step file and see what it will actually do, with bugs flagged.

Both views show the protocol as a **step table** and simulate it on a simple cell model, plotting
**voltage and current against time**: the whole run (zoom and pan), and a zoom on the selected step's run.
Problems are listed as notes directly under the step they belong to and marked on the time axis.

All currents are **C-rates relative to the cell**: enter `0.5`, `C/3`, or even `1.5A` / `150mA` and it is
converted to C with the nominal capacity in the cell row. Amps are only used in the exported file and shown
next to each value as a hint. In Inspect, file currents (A) are converted to C with the same capacity, so set
the capacity of the cell the file was written for.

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
  `Esc` reverts. Time accepts `90s`, `30m`, `1h30m`, `2d`, `1:30:00`; capacity limits are % of nominal.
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

**Formation** (Load example → Formation…): wetting rest, optional precharge from 0 V (lower voltage protection
off only until the cell is precharged), initial charge, formation CC-CV, aging for N days at a chosen SOC,
optional **degassing**, capacity check cycles and a storage SOC. Steps get labels (Wetting, Aging, …) that show
in the table and on the time axis; labels are not part of the Neware file.

**Off-tester steps** (Pause, e.g. degassing) are shown on the time axis. Export (choice next to the button):
- **One file** (default): the pause is written as an End step, so the test stops there. After degassing, start
  the same file again from the next step (the file's remark says which). A mid-file End is read back as a pause.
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

## What the checks catch

Static, from the step list:

- Charge voltage above the cell max, discharge cutoff below the cell min, rates above the cell's max C.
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
definitions, Pow/RI/DV limits, `Param1`, extra protections (current lower, delay times, …), Creator and Remark.
Unsupported step types are kept as-is and skipped in the simulation.

Not expressible in a version-15 step file: stopping on a capacity criterion such as "end when a checkup
delivers < 70 % of the first checkup". BTS 7.6 IF conditions only cover voltage, time, temperature and current.
BTS 8/9 can do it with Set (store DischargeAh in User1/User2) plus an Expression jump (e.g.
`User2-0.7*User1 < 0` → End) in a later step; this app does not write BTS 8 files yet.

Still to confirm against BTS itself:

- whether `Cycle_Count = N` means N runs in total (assumed) or N repeats after the first;
- the `Cap` limit unit;
- whether a `Curr` value on a pure CV step is honoured as a current limit.

## Layout

```
src/core/      cell model, protocol model, simulator, checks, examples (no DOM)
src/neware/    Neware XML read/write
src/ui/        step table, time chart (SVG), labels
src/app/       the app: state + persistence, render, edits + undo, simulation, files, events
src/main.js    entry point: layout, charts, boot
tests/         vitest: simulator, checks, Neware round-trip, parsing
tools/oracle/  independent Python reference simulator + comparison script
```

## License

MIT, see [LICENSE](LICENSE).
