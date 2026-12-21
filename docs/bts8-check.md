# BTS 8 check (about 10 minutes, no cell needed)

CycleGen can write step files for BTS 8, but no such file has been opened in BTS 8 yet. This check settles that.
**Don't start any test.** Only open, look, and save.

## 1. Open the file

Open [`examples/bts8-check.xml`](../examples/bts8-check.xml) in the BTS 8 step editor. If BTS refuses it, a screenshot of the
message is all that is needed.

Compare with this table. Note anything that differs, is empty, or has moved to another column.

| Step | Name in BTS | Current | Voltage | Ends at | Max time |
|---|---|---|---|---|---|
| 1 | Rest | – | – | – | 10 s |
| 2 | Cycle | – | – | back to step 1, 3 times | – |
| 3 | CC charge | 500 mA | – | 4.2 V, or 100 mAh | 30 min |
| 4 | CV charge | 200 mA | 4.1 V | 50 mA | 10 min |
| 5 | CV discharge | 200 mA | 3.7 V | 50 mA | 10 min |
| 6 | CC-CV discharge | 200 mA | 3.6 V | 50 mA | 10 min |
| 7 | CC-CV charge | 200 mA | 3.9 V | 50 mA | 10 min |
| 8 | End | – | – | – | – |

Safety limits on each step: steps 1 and 3–6: 3.0–4.25 V, 1000 mA charge and discharge. Step 7: 3.0–4.0 V, 500 mA.
Recording for the whole file: every 1 s, and every 5 mV.

## 2. Save it again

Save the file from BTS under a new name, without changing anything.

## 3. Make a constant-power file

New step file with two steps: constant-power discharge at **2 W** down to 3.0 V, then End. Save it.

## Send back

- the BTS version (Help → About),
- what differed from the table, or "all the same",
- the two saved files.

Step files can hold a creator name, a remark or a part number. Clear those fields before sending. Don't put the files in the
public repository without checking them first.
