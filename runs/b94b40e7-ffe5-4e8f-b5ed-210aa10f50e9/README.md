# ProofShift · 22 December 2026

[Morning report](morning.html) · [Chronological events](events.jsonl) · [Scheduler source](https://github.com/Bommaganiveeravarma01/ProofShift/tree/fba08e3b9ba3512e47a2454e3032855b1ec3b867)

## What happened

One run lasted **6 hours 5 minutes** from 7:41:51 AM to 1:46:52 PM IST. The original log uses UTC. The scheduler recorded 25 of 26 planned scans, three proposed edits and 29,880 matching sampled comparisons. No proposal was applied or merged. The two regular expressions on lines 24 and 26 still need human review.

**Timing caveat.** The Mac went to sleep when the lid closed at 12:34:37 PM IST. Scans 20 and 21 were 38 minutes 54 seconds apart, from 12:26:51 PM to 1:05:45 PM. Scan 21 was 23 minutes 54 seconds late. The process continued automatically without a recorded restart. The scheduler skipped a missed slot. The final event records `disrupted=true`. The elapsed time includes sleep. The log alone cannot establish six continuous hours of execution.

## Proposed changes

All three edits target the MIT-licensed bytes library at [the pinned baseline](https://github.com/Bommaganiveeravarma01/ProofShift/blob/13e3f70d540fe7f40b663840230f235f62401115/targets/bytes/index.js#L157). Each proposal changes one call independently. All 25 scans reported a passing SonarQube Cloud gate for that baseline. The gate applies to the baseline only.

| Line | Proposed edit | Extended passes | Comparisons | Evidence |
|---|---|---:|---:|---|
| 157 | `parseInt` → `Number.parseInt` | 25 | 10,216 | [Job log](35fcf5bd-3bb2-44fc-a27d-1e7e54e8808c.jsonl) |
| 161 | `parseFloat` → `Number.parseFloat` | 24 | 9,960 | [Job log](fd4d10fa-19ce-454b-be65-c4814fee686a.jsonl) |
| 165 | `isNaN` → `Number.isNaN` | 23 | 9,704 | [Job log](a7f617d0-9c82-4ef8-bcf7-cce80e1cca73.jsonl) |

Each proposal underwent 3,816 initial comparisons and 256 more per extended pass. The inputs can overlap across proposals. Each job log records the saved steps and the candidate digest. There were no blocked scans, rejected proposals or quarantined files.

**Separate checks after the run.** The baseline and each individual candidate passed all 30 upstream tests. Each candidate also matched the baseline on a further 3,040 boundary and parsing cases. These checks are separate from the 29,880 comparisons in the shift.
