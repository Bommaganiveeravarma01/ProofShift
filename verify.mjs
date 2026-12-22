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

const calls = new Map([
  ['    floatValue = parseInt(val, 10);', 'parseInt'],
  ['    floatValue = parseFloat(results[1]);', 'parseFloat'],
  ['  if (isNaN(floatValue)) {', 'isNaN']
]);

export function builtin(source, line) {
  if (Number.isSafeInteger(line)) return calls.get(source.split('\n')[line - 1]);
}

export function exactEdit(source, proposal, line) {
  const name = builtin(source, line);
  if (!name) return false;
  const lines = source.split('\n');
  lines[line - 1] = lines[line - 1].replace(name, `Number.${name}`);
  return proposal === lines.join('\n');
}

function sample(file, seed, digest) {
  const child = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${worker}`,
    `--allow-fs-read=${file}`, '--max-old-space-size=96', worker, file, digest ?? '', seed ?? ''], {
    env: {}, shell: false, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  });
  if (child.error || child.status !== 0) throw Error();
  const rows = JSON.parse(child.stdout);
  if (!Array.isArray(rows) || !rows.length) throw Error();
  return rows;
}

export function extended(file, before, after, seed) {
  const expected = sample(original, seed, before);
  const actual = sample(file, seed, after);
  if (expected.length !== 256 || actual.length !== expected.length) throw Error();
  const mismatch = expected.findIndex((row, i) => JSON.stringify(row) !== JSON.stringify(actual[i]));
  return { cases: expected.length, mismatch };
}

export function verify(dir, source, proposal, strictLine) {
  let candidate = typeof proposal === 'string' ? proposal : '';
  if (strictLine === undefined) candidate = candidate.trim() + '\n';
  else if (source.endsWith('\n') && !candidate.endsWith('\n')) candidate += '\n';
  const file = join(dir, 'candidate.cjs');
  const info = { before: hash(source), beforeLines: source.trimEnd().split('\n').length, cases: 0, ok: false };
  if (strictLine !== undefined && !exactEdit(source, candidate, strictLine)) {
    return { ...info, reason: 'Strict edit required' };
  }
  if (!candidate.trim() || candidate.length > 64000) return { ...info, reason: 'Empty or oversized proposal' };
  const license = source.slice(0, source.indexOf('*/') + 2);
  if (!candidate.startsWith(license) || !candidate.includes('module.exports') || candidate.includes('```')) {
    return { ...info, reason: 'Expected raw CommonJS source with original license' };
  }
  info.after = hash(candidate);
  info.afterLines = candidate.trimEnd().split('\n').length;
  atomic(file, candidate);
  if (source.trim() === candidate.trim()) return { ...info, reason: 'Identical proposal' };
  try {
    if (readFileSync(original, 'utf8') !== source) throw Error();
    const expected = sample(original, '', info.before);
    const actual = sample(file, '', info.after);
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
