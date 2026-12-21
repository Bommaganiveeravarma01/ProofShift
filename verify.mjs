import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const original = fileURLToPath(new URL('./targets/bytes/index.js', import.meta.url));
const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));
export const hash = data => createHash('sha256').update(data).digest('hex');
export function atomic(path, data) {
  writeFileSync(path + '.tmp', data, { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

function sample(file) {
  const child = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${worker}`,
    `--allow-fs-read=${file}`, '--max-old-space-size=96', worker, file], {
    env: {}, shell: false, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  });
  if (child.error || child.status !== 0) throw Error();
  const rows = JSON.parse(child.stdout);
  if (!Array.isArray(rows) || !rows.length) throw Error();
  return rows;
}

export function verify(dir, source, proposal) {
  const candidate = typeof proposal === 'string' ? proposal.trim() : '';
  const file = join(dir, 'candidate.cjs');
  const info = { before: hash(source), beforeLines: source.trimEnd().split('\n').length, cases: 0, ok: false };
  if (!candidate || candidate.length > 64000) return { ...info, reason: 'Empty or oversized proposal' };
  const license = source.slice(0, source.indexOf('*/') + 2);
  if (!candidate.startsWith(license) || !candidate.includes('module.exports') || candidate.includes('```')) {
    return { ...info, reason: 'Expected raw CommonJS source with original license' };
  }
  info.after = hash(candidate + '\n');
  info.afterLines = candidate.split('\n').length;
  atomic(file, candidate + '\n');
  if (source.trim() === candidate) return { ...info, reason: 'Identical proposal' };
  try {
    if (readFileSync(original, 'utf8') !== source) throw Error();
    const expected = sample(original);
    const actual = sample(file);
    if (actual.length !== expected.length) throw Error();
    info.cases = expected.length;
    info.hash = hash(JSON.stringify(expected));
    const index = expected.findIndex((row, i) => JSON.stringify(row) !== JSON.stringify(actual[i]));
    if (index !== -1) return { ...info, reason: 'Behavior mismatch', counterexample: {
      input: expected[index][0], expected: expected[index][1], actual: actual[index]?.[1]
    } };
    return { ...info, ok: true, reason: 'All sampled outcomes matched' };
  } catch {
    return { ...info, reason: 'Invalid module, changed source, timeout or verifier failure' };
  }
}
