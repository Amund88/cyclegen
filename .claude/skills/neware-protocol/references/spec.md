# Protocol spec format

A spec is one JSON object. The CLI refuses unknown keys and fields a step type doesn't use. It lists every
problem at once, so fix them all and re-run. A comma that could be a thousands separator (`"1,500mA"`) is refused: write `"1500mA"` or
`"1.5A"`.

## Contents
- Top level
- Cell
- Steps and their fields
- Values (currents, voltages, times, capacity)
- Loops
- Safety, record, start state
- Pauses and export mode
- Examples

## Top level

| key | required | meaning |
|---|---|---|
| `name` | no | file name and Neware remark fallback (ASCII is safest; accents are dropped) |
| `remark` | no | text stored in the file's Remark |
| `cell` | **yes** | the cell the protocol is for (see below) |
| `steps` | **yes** | the step list, in order |
| `safety` | no | protocol-wide voltage/current protection; default `"auto"` |
| `record` | no | data recording intervals; default `{ "time": "10s", "volt": 0.01 }` |
| `start` | no | simulated start state; inferred from the first current step if missing (the report says what it assumed) |
| `exportFormat` | no | `"bts7"` (default) or `"bts8"` (trial, see SKILL.md) |
| `exportMode` | no | `"one-file"` (default) or `"split"` |
| `startStep` | no | step the channel starts at (name, label or 1-based number); default 1 |
| `notes` | no | free text for you/the user; ignored by the tool |
| `basedOn` | no | the library file this protocol was made from (`"Formation.json"`); the app's Save as… sets it |
| `_file` | — | only in specs written by `inspect`: raw file data, leave it alone |

## Cell

```json
"cell": { "chemistry": "LFP", "capacityAh": 5, "vMax": 3.65, "vMin": 2.5, "maxChargeC": 1, "maxDischargeC": 2 }
```

- `capacityAh` is required (number, or `"500mAh"`). All amps in the exported file come from it.
- `chemistry` is one of NMC (4.2/2.5 V), NCA (4.2/2.7), LFP (3.65/2.5), LCO (4.35/3.0), LTO (2.8/1.5) and
  NVPF (4.2/2.0; sodium-ion with a vanadium phosphate cathode, not layered oxide).
  It sets the OCV shape and the default window. Without a chemistry, give `vMax` and `vMin`; the shape is then NMC.
- `vMax` and `vMin` override the window. The checks compare every charge and discharge voltage against them.
- `maxChargeC` and `maxDischargeC` (defaults 1 and 2) are used only by the checks.
- Advanced settings are the model's resistances `r0` and `r1` (in V per C) and the time constant `tau` (s). Leave them unless the user cares.

## Steps and their fields

Every step can have `label` (shown in the plot and report, not written to the file), `name` (a unique
handle for loops and `startStep`), `safety` (its own protection, see below) and `record`.

| type | fields | ends when |
|---|---|---|
| `Rest` | `time` (required) | time |
| `CC_Chg` / `CC_DChg` | `rate`, `volt` (cutoff), `time`, `cap` | cutoff voltage, time or capacity, whichever comes first |
| `CCCV_Chg` / `CCCV_DChg` | `rate` (CC current), `volt` (hold voltage), `stopRate`, `time`, `cap` | current falls to `stopRate` in CV, or time or capacity |
| `CV_Chg` / `CV_DChg` | `volt` (hold), `stopRate`, `rate` (current *limit*, optional), `time`, `cap` | `stopRate`, time or capacity |
| `CP_Chg` / `CP_DChg` | `power`, `volt` (cutoff), `time`, `cap` | cutoff voltage, time or capacity. **Simulated only: export is refused** |
| `Cycle` | `target`, `count` | runs the block `target … this step` `count` times in total |
| `Pause` | `time` (assumed duration, plot only) | off-tester stop, e.g. degassing |

Aliases accepted for `type`: `rest`, `cccv_chg`, `cc-dchg`, `loop` and `repeat` (for Cycle), etc. The
final End step is added on export, so don't write one.

Every current step needs an end condition. A CC step with no `volt` and only a time or `cap` limit is
allowed but warned about, because it stops whatever the voltage does. A full charge is `CCCV_Chg` to `vMax` with a
stop current (typically C/20 to C/50). A CC charge to `vMax` without CV leaves the cell short of full, and the
check says so.

## Values

| kind | accepted |
|---|---|
| current (`rate`, `stopRate`, `cUpper`) | C-rate number `0.5`; `"0.5C"`, `"C/3"`, `"1/3"`; amps `"1.5A"`, `"150mA"` (converted with `capacityAh`) |
| `power` | watts for the whole cell: `10`, `"10W"`, `"500mW"` |
| voltage | `4.2`, `"4.2V"`, `"4200mV"` |
| time | seconds as a number `1800`; `"90s"`, `"30m"`, `"1h30m"`, `"2d"`, `"1:30:00"` (h:m:s). `"1:30"` is refused as ambiguous |
| `cap` | fraction of nominal `0.8`; `"80%"`; `"2.4Ah"`, `"500mAh"` |
| `count` | whole number ≥ 1 |

## Loops

```json
{ "type": "CC_DChg", "label": "Checkup", "rate": "C/3", "volt": 2.5 },
…
{ "type": "Cycle", "target": "Checkup", "count": 3 }
```

- `target` can be a step's `name`, a unique `label`, or its 1-based step number. It must come before the loop step. A name or label made only of digits is refused as a target when
  it could also mean a step number.
- `count` is the total number of runs of the block (`count: 3` runs it 3 times). Assumed Neware semantics; not yet verified on a tester.
- Loops nest: an inner loop's counter resets each time the outer loop goes around. For "every 50 cycles do a checkup, 4 times", put a
  50-cycle inner loop and the checkup inside an outer loop with count 4.

## Safety, record, start

```json
"safety": "auto"
"safety": { "vUpper": 4.25, "vLower": 2.4, "cUpper": "1.2C" }
```

- `"auto"` (the default) means `vMax + 0.05 V`, `vMin − 0.1 V`, and no current limit. `null` switches one limit off.
- A step's own `safety` replaces the protocol's for that step. Example: lower-voltage protection off while precharging a fresh cell from 0 V,
  `{ "vUpper": 4.25, "vLower": null, "cUpper": null }`.
- The checks warn when safety limits sit at or inside the charge/discharge voltages, because they would trip on every charge.
- `record`: `{ "time": "10s", "volt": 0.01, "curr": "C/20" }`. A record interval on a step's own `record` is for things like fast pulses.
- `start`: `{ "soc": 0.5 }` or `{ "soc": "50%" }`, or `{ "empty": true }` for a fresh cell at 0 V. Formation from an unformed cell uses `empty`.

## Pauses and export mode

A `Pause` is a stop off the tester. It is written as an End step: the channel stops, and the operator starts the same file
again from the next step. The file's remark says where. With `"exportMode": "split"` the export writes one file per part
instead (`name_part1.xml`, …), to run in order. A Pause inside a loop is an error, because the restart would lose the loop counter.

## Examples

Cycle life with a checkup every 100 cycles (NMC 3 Ah):

```json
{
  "name": "CycleLife_1C",
  "cell": { "chemistry": "NMC", "capacityAh": 3 },
  "start": { "soc": "100%" },
  "steps": [
    { "type": "CC_DChg", "label": "Checkup", "rate": "C/3", "volt": 2.5 },
    { "type": "Rest", "time": "30m" },
    { "type": "CCCV_Chg", "rate": "C/3", "volt": 4.2, "stopRate": "C/20" },
    { "type": "Rest", "time": "30m" },
    { "type": "CC_DChg", "label": "Cycling", "rate": 1, "volt": 2.5 },
    { "type": "Rest", "time": "10m" },
    { "type": "CCCV_Chg", "rate": 0.5, "volt": 4.2, "stopRate": "C/20" },
    { "type": "Rest", "time": "10m" },
    { "type": "Cycle", "target": "Cycling", "count": 100 },
    { "type": "Cycle", "target": "Checkup", "count": 5 }
  ]
}
```

Rate test (discharge at increasing rates, recharge in between):

```json
{
  "name": "RateTest",
  "cell": { "chemistry": "LFP", "capacityAh": 2.5 },
  "start": { "soc": "100%" },
  "steps": [
    { "type": "CC_DChg", "label": "C/5", "rate": "C/5", "volt": 2.5 },
    { "type": "Rest", "time": "30m" },
    { "type": "CCCV_Chg", "rate": "C/2", "volt": 3.65, "stopRate": "C/20" },
    { "type": "Rest", "time": "30m" },
    { "type": "CC_DChg", "label": "1C", "rate": 1, "volt": 2.5 },
    { "type": "Rest", "time": "30m" },
    { "type": "CCCV_Chg", "rate": "C/2", "volt": 3.65, "stopRate": "C/20" },
    { "type": "Rest", "time": "30m" },
    { "type": "CC_DChg", "label": "2C", "rate": 2, "volt": 2.5 }
  ]
}
```

Formation: start from the builder and edit what it writes.

```
node tools/cyclegen.mjs formation --capacity 5 --chemistry LFP --set agingD=7 --set degas=true -o protocols/formation.json
```

Builder options (`--set key=value`):
- `wettingH` (12), `zeroV` (true: the cell starts at 0 V, so a precharge comes first), `zeroRate` (0.02 C), `zeroVolt` (null = 30 % into the window).
- `preRate` (0.05 C), `prePct` (10 % gentle initial charge), `formRate` (0.1 C), `formStop` (0.02 C).
- `agingD` (3 days), `agingSocPct` (100), `degas` (false), `degasH` (2).
- `checkCycles` (3), `checkRate` (0.333 C), `storeSocPct` (40).

Pulse resistance test: same idea, `node tools/cyclegen.mjs pulse --capacity 5 --set dchgRate=2 -o protocols/pulse.json`. Options:
- `chargeRate` (0.5 C), `points` (9), `socStepPct` (10 % of nominal between points), `stepRate` (0.333 C), `restMin` (60 min before each pulse).
- `dchgRate` (1 C), `chgRate` (0.75 C, 0 = no charge pulse), `pulseS` (10 s), `relaxS` (40 s after each pulse), `recordS` (0.1 s, pulses and the rests after them only).
