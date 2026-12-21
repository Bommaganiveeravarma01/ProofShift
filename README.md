# ProofShift

ProofShift checks whether a refactor preserves observed behavior. An Omega analyst turns a SonarQube finding into a plan. A second Omega agent sends that plan and the original source to Tirion for a rewrite. ProofShift compares both versions on 3,816 inputs and shows the first difference it finds. It leaves the original untouched and never merges.

The first target is [bytes 3.1.2](https://github.com/visionmedia/bytes.js/tree/3.1.2), a small library for parsing and formatting byte counts. For example, changing a threshold from `>=` to `>` would turn `1024` into `1024B` instead of `1KB`. The test suite checks that ProofShift catches this regression.

## Run

Use Node >=22.18 and `npm ci` for a fresh checkout. Configure [Tirion](https://www.tirioncode.com/docs/automation/) with `tirion auth login --setup`. Set `TIRION_BIN` to its executable path if not on PATH. Both agents use `tirion --mode ask --prompt …` with closed stdin, no Omega tools and a two-minute timeout. Use a trusted ask-mode configuration that forbids commands and edits. Source and finding text go to the model and appear in process arguments. Use public inputs only.

```sh
npm test                              # offline, no Tirion needed
node cli.mjs --local                  # exploratory unit selection; no Sonar evidence
export SONAR_PROJECT_KEY=your_public_project_key
node cli.mjs                          # first matching unresolved issue
node cli.mjs --issue ISSUE_KEY        # require this exact issue
node cli.mjs --resume RUN_ID          # ID printed at start
```

Sonar mode reads the public SonarQube Cloud issues API without credentials. The project must contain the exact component `PROJECT_KEY:targets/bytes/index.js`. A finding is not evidence that the cloud revision matches this checkout or that the proposal resolves it. No silent fallback to local mode.

## Review

Read the Markdown report and compare `.proofshift/<id>/candidate.cjs` against the original. Exit zero on a sampled match. Rejection or interruption returns a nonzero status. Private `checkpoint.json` and `result.json` live beside the candidate. Checkpoints contain model text. Keep them private. `runs/<id>.jsonl` contains only timestamped progress and comparison metadata. Resume one process per ID with unchanged source. Omega checkpoints are atomically replaced. An interrupted step can repeat (the verifier needs no external effect journal).

The verifier compares 3,816 calls across the callable export, `format` and `parse`, including boundary values, signs, options and exceptions. The reported hash covers the baseline inputs and outcomes. Each module runs separately with a five-second timeout, empty environment and Node permissions limited to reading the worker and that module. **Use trusted local code only.** Node permissions may allow network access and do not isolate hostile code. Matching is not formal proof or a security review. Review the diff, run upstream tests and require a real Sonar quality gate before any merge. No scheduler or publishing.

## Test recovery

Start a local run, save the printed ID and watch `runs/<id>.jsonl` in a second terminal. After the checkpoint includes `analyze`, press Ctrl+C in the first terminal while the rewrite is running. Restart with `node cli.mjs --resume <id>`, substituting the saved ID. Check that the log continues with the rewrite and no second analysis. Keep this drill separate from any unattended run.

## Credits

Bommagani Veera Varma releases ProofShift under the MIT license. The unmodified sample is `visionmedia/bytes.js` tag `3.1.2` (TJ Holowaychuk and Jed Watson), with its own MIT license under `targets/bytes/`. Workflow recovery follows Omega cookbook 39, adapted for `@future-agi/omega-core` 1.9.0. Built for WeMakeDevs Night Shift with Tirion as the main implementation tool and OpenAI Codex for planning, checks and setup.
