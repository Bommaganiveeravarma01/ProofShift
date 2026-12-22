# ProofShift

ProofShift checks whether a refactor preserves observed behavior. An Omega analyst turns a SonarQube finding into a plan. A second Omega agent sends that plan and the original source to Tirion for a rewrite. ProofShift compares both versions on 3,816 inputs and shows the first difference it finds. It leaves the original untouched and never merges.

The first target is [bytes 3.1.2](https://github.com/visionmedia/bytes.js/tree/3.1.2), a small library for parsing and formatting byte counts. For example, changing a threshold from `>=` to `>` would turn `1024` into `1024B` instead of `1KB`. The test suite checks that ProofShift catches this regression.

## Watch the recovery test

[Demo video · 1 minute 54 seconds](demo/ProofShift.mp4) · [Tirion build excerpts](demo/tirion-build.txt) · [Timed terminal recording](demo/recovery.cast) · [Omega job log](runs/70f690b1-75dd-47ef-9d02-d8bbed774ed8/d2e865db-b013-4179-9d89-23cb45f658ca.jsonl) · [Scheduler events](runs/70f690b1-75dd-47ef-9d02-d8bbed774ed8/events.jsonl)

The captioned video shows the actual terminal output of a separate single-pass recovery test on [commit d1e55ff](https://github.com/Bommaganiveeravarma01/ProofShift/tree/d1e55ff39b4ce1c2d71f0bba6e37eb1e765169f7). The recording includes the command output, live process IDs, and checkpoint summaries read from the job log. The video adds source excerpts and a summary of the longer shift. Download the MP4 if GitHub shows a file preview.

At 0:34 the test terminates the running process group during the rewrite. At 0:38 the scheduler starts again with the same shift ID. It rescans the issue, restores the saved analysis, and finishes the rewrite. The job log shows one completed analysis. The one-line candidate matched 3,816 baseline and 256 additional comparisons. The job left the target unchanged.

## Recorded shift · December 22

[Read the results](runs/b94b40e7-ffe5-4e8f-b5ed-210aa10f50e9/README.md) · [View report source](runs/b94b40e7-ffe5-4e8f-b5ed-210aa10f50e9/morning.html) · [Inspect the original event log](runs/b94b40e7-ffe5-4e8f-b5ed-210aa10f50e9/events.jsonl) · [SonarQube Cloud](https://sonarcloud.io/project/overview?id=Bommaganiveeravarma01_ProofShift)

The agents proposed three single-line edits in bytes.js and recorded 29,880 matching comparisons. They left two regular expressions for human review. None of the proposals was merged automatically.

The session lasted 6 hours 5 minutes. The Mac slept during that window. The scheduler recorded a gap of 38 minutes 54 seconds between scans and marked the run as disrupted. It continued automatically and completed 25 of 26 planned scans. The log preserves the delay. The timestamps include sleep and cannot establish six continuous hours of execution.

## Run

Use Node >=22.18 and `npm ci` for a fresh checkout. Configure [Tirion](https://www.tirioncode.com/docs/automation/) with `tirion auth login --setup`. Set `TIRION_BIN` to its executable path if not on PATH. Both agents use Tirion CLI 0.5.0.983 in ephemeral headless build mode with all tools denied, no subagents or memory auto-save, and manual permissions that fail on ask. Calls use argv without a shell, closed stdin and a two-minute timeout. The analyst returns a JSON object with a `plan` field. The refactor agent returns the complete file in the `source` field, including the license. The rewrite targets only the smallest fix for the selected finding and line. Prose instead of source and fenced files are rejected. Source and finding text go to the model and appear in process arguments. Use public inputs only.

```sh
npm test                              # offline, no Tirion needed
node cli.mjs --local                  # exploratory unit selection; no Sonar evidence
export SONAR_PROJECT_KEY=Bommaganiveeravarma01_ProofShift
node cli.mjs                          # first matching unresolved issue
node cli.mjs --issue ISSUE_KEY        # require this exact issue
node cli.mjs --resume RUN_ID          # ID printed at start
```

Sonar mode reads the public issues API for the [SonarQube Cloud project](https://sonarcloud.io/project/overview?id=Bommaganiveeravarma01_ProofShift) without credentials. The project must contain the exact component `PROJECT_KEY:targets/bytes/index.js`. A finding is not evidence that the cloud revision matches this checkout or that the proposal resolves it. No silent fallback to local mode.

## Overnight shifts

Use the same Node and Tirion setup. Shifts require system Git at `/usr/bin/git` on macOS or Linux. The default public project is `Bommaganiveeravarma01_ProofShift`. Set `SONAR_PROJECT_KEY` to select another public project. Check that your local `origin/main` is current before starting. ProofShift does not fetch or change Git refs.

```sh
npm run shift -- --help
npm run shift -- --once       # one real preflight, not an overnight shift
npm run shift                 # start a real unattended shift
caffeinate -i npm run shift   # alternative on macOS to prevent idle sleep
npm run shift -- --resume ID  # use the printed shift UUID
```

Choose one start command. Keep the computer powered and the laptop lid open. The ID and progress print immediately. A preflight can make real Tirion calls and has its own budget. It exits nonzero on a blocked scan, interrupted job, rejection or quarantine. An empty scan does not test Tirion access.

An overnight shift scans immediately, every 15 minutes and once more at or after 6 hours 5 minutes. That gives 26 scans on time. One process owns the shift lock. Resume checks for a stale PID, keeps the original project, deadline and budget, and rescans before further work. Completed shifts only regenerate evidence. Missed slots are not backfilled. Restarts and delays over two minutes appear in the timeline. Completion describes the schedule, not a successful gate or a fix.

Each scan reads the public SonarQube Cloud EU analysis, main gate and unresolved issues for `targets/bytes/index.js`. Work requires the latest analysis revision to match the pinned local `origin/main` or `HEAD` if that ref is absent, an OK gate and the exact Git blob SHA256 on disk. Failed checks block that pass. Only open `javascript:S7773` findings naming the corresponding global call on one of three exact source lines qualify. Regex findings and other changes stay with a human.

The shift takes at most one finding per pass and six worker attempts total. It deduplicates by issue key and baseline digest. Interrupted jobs can use a second attempt with the same ID and Omega checkpoint. Rejections are final. Both shift modes accept only Tirion output that adds `Number.` to the selected `parseInt`, `parseFloat` or `isNaN` call and changes nothing else. A single missing final newline is restored before comparison. This guard runs before candidate execution and is not enabled for the original exploratory CLI.

On each eligible pass a separate disk-backed Omega workflow checks each matched candidate against the original using 256 new seeded parsing cases. The scan number selects a distinct numeric range and reproducible signs, fractions, whitespace, exponents and units. A mismatch, changed artifact or verification error quarantines that candidate. No matches means no extended work.

Open `runs/<id>/morning.html` offline. Follow `events.jsonl` for chronological evidence and `<job-id>.jsonl` for individual workflow steps. A mismatch index is zero-based and `-1` means no difference. These files include public project and issue identifiers, timestamps and digests but no prompts or generated source. `runs/` is Git ignored. Nothing is published. Keep `.proofshift/shifts/<id>/` private. It holds state, job checkpoints, journals and `<job-id>/candidate.cjs`. Pass folders hold extended verification checkpoints and journals. Review only matched proposals, never quarantined files. No candidate is applied or merged.

## Review

Read the Markdown report and compare `.proofshift/<id>/candidate.cjs` against the original. Exit zero on a sampled match. Rejection or interruption returns a nonzero status. Private `checkpoint.json` and `result.json` live beside the candidate. Checkpoints contain model text. Keep them private. `runs/<id>.jsonl` contains only timestamped progress and comparison metadata. Resume one process per ID with unchanged source. Omega checkpoints are atomically replaced. An interrupted step can repeat. Omega replays completed verifier results from the private `journal.json` when recovering from an earlier checkpoint.

The verifier compares 3,816 calls across the callable export, `format` and `parse`, including boundary values, signs, options and exceptions. The reported hash covers the baseline inputs and outcomes. Each module runs separately with a five-second timeout, empty environment and Node permissions limited to reading the worker and that module. **Use trusted local code only.** Node permissions may allow network access and do not isolate hostile code. Matching is not formal proof or a security review. Review the diff, run upstream tests and require a passing SonarQube check on the proposed commit before merging. The original `cli.mjs` command runs a single workflow and does not schedule work, publish changes or merge branches.

## First SonarQube run

[The pilot log](runs/60ac11b8-b819-4362-ac18-a2106422fd6b.jsonl) records a single 40-second job on the original [bytes source](https://github.com/Bommaganiveeravarma01/ProofShift/blob/a01c746499ec9a475d66573abe03487e334e1799/targets/bytes/index.js#L142). It does not count as an overnight run.

SonarQube reported `javascript:S7773` at line 142 (issue `AaKZu7O37xDoN4a6WvtH`). The first attempt returned prose and failed verification. With structured output enabled, Tirion replaced the global `isNaN` with `Number.isNaN`. The existing type check ensures that this call only receives numbers. All 3,816 sampled outcomes matched. The final digest in the log identifies the proposed file. Compare it with `shasum -a 256 targets/bytes/index.js` on this revision.

## Test recovery

Start a local run, save the printed ID and watch `runs/<id>.jsonl` in a second terminal. After the checkpoint includes `analyze`, press Ctrl+C in the first terminal while the rewrite is running. Restart with `node cli.mjs --resume <id>`, substituting the saved ID. Check that the log continues with the rewrite and no second analysis. Keep this drill separate from any unattended run.

## Credits

Bommagani Veera Varma releases ProofShift under the MIT license. The sample is adapted from `visionmedia/bytes.js` tag `3.1.2` (TJ Holowaychuk and Jed Watson), with its own MIT license under `targets/bytes/`. Workflow recovery follows Omega cookbook 39, adapted for `@future-agi/omega-core` 1.9.0. Built for WeMakeDevs Night Shift with Tirion as the main implementation tool and OpenAI Codex for planning, checks and setup.
