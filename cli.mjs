import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { local, sonar, tirion } from './inputs.mjs';
import { run } from './workflow.mjs';

const usage = 'node cli.mjs [--local | --issue KEY | --resume RUN_ID]';
const root = fileURLToPath(new URL('./.proofshift/', import.meta.url));
const gate = 'Sampled comparison is not formal proof. Human review and a real Sonar quality gate are required before any merge.';
const plain = value => value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/[<>`]/g, '');
let next = `Usage: ${usage}. Choose only one mode.`;
try {
  const { values } = parseArgs({ options: {
    local: { type: 'boolean' }, issue: { type: 'string' }, resume: { type: 'string' }, help: { type: 'boolean' }
  } });
  if (values.help) {
    console.log(`${usage}\nDefault: first matching open issue for SONAR_PROJECT_KEY. --local: exploratory, no Sonar evidence. Both require Tirion.`);
  } else {
    if (Object.keys(values).length > 1 || values.resume === '' || values.issue === '') throw Error();
    const id = values.resume ?? randomUUID();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw Error();
    console.log(`# ProofShift morning report\n\nRun: ${id}`);
    next = 'No verified Sonar finding available. Check SONAR_PROJECT_KEY, issue key, component and connectivity.';
    const finding = values.resume ? undefined : values.local ? local : await sonar(process.env.SONAR_PROJECT_KEY, values.issue);
    if (finding) console.log(`\nFinding: ${plain(finding)}`);
    next = `Workflow incomplete. Check Tirion, source hash and private checkpoint; retry with node cli.mjs --resume ${id} if a valid checkpoint exists.`;
    const logs = fileURLToPath(new URL('./runs/', import.meta.url));
    const r = await run({ root, logs, id, model: tirion, finding });
    if (!finding) console.log(`\nFinding: ${plain(r.finding)}`);
    console.log(`
- Before: targets/bytes/index.js (${r.beforeLines} lines) — SHA-256 ${r.before}
- After: ${r.after ? `.proofshift/${id}/candidate.cjs (${r.afterLines} lines) — SHA-256 ${r.after}` : 'no candidate saved'}
- Comparison: ${r.cases} cases; baseline trace SHA-256: ${r.hash ?? 'unavailable'}
- **${r.ok ? 'MATCH ON CORPUS' : 'REJECTED'}** — ${r.reason}`);
    if (r.counterexample) console.log(`- First counterexample: \`${plain(JSON.stringify(r.counterexample))}\``);
    console.log(`\nNext: ${r.ok ? 'Review the local diff and run upstream tests.' : 'Discard the proposal and start a corrected run.'}\n\n${gate}`);
    if (!r.ok) process.exitCode = 1;
  }
} catch {
  console.error(`\n**BLOCKED** — no comparison accepted. ${next}\n\n${gate}`);
  process.exitCode = 1;
}
