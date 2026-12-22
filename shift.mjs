import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { shift } from './scheduler.mjs';
import { validId } from './workflow.mjs';
import { tirion } from './inputs.mjs';

const usage = `npm run shift -- [--once | --resume ID | --help]
Run a real overnight shift for at least 365 minutes with scans every 15 minutes.
--once runs one real preflight scan only. Resume keeps the saved mode and project.`;
function label({ resume, once }) {
  if (resume) return 'resume';
  return once ? 'single-pass preflight' : 'overnight';
}

try {
  const { values } = parseArgs({ options: { help: { type: 'boolean' }, once: { type: 'boolean' }, resume: { type: 'string' } } });
  const id = values.resume ?? randomUUID();
  if (Object.keys(values).length > 1 || !validId(id)) throw Error();
  if (values.help) console.log(usage);
  else {
    const once = values.once === true;
    const resume = values.resume !== undefined;
    console.log(`ProofShift ${label({ once, resume })} ${id}`);
    const state = await shift({ cwd: fileURLToPath(new URL('.', import.meta.url)), id, once, resume, model: tirion,
      project: process.env.SONAR_PROJECT_KEY ?? 'Bommaganiveeravarma01_ProofShift',
      progress: row => console.log([row.time, row.event, row.scan, row.job, row.reason, row.next].filter(Boolean).join(' ')) });
    console.log(`Report runs/${id}/morning.html`);
    if (state.mode === 'preflight' && state.events.some(e => ['blocked', 'interrupted', 'quarantined', 'rejected'].includes(e.event))) process.exitCode = 1;
  }
} catch {
  console.error(`Shift unavailable. Check arguments, active lock, Git base and private state.\n${usage}`);
  process.exitCode = 1;
}
