import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { blockReason, pin, projectPattern, scan, sourceAt } from './cloud.mjs';
import { atomic, builtin } from './verify.mjs';
import { run, validate, validId } from './workflow.mjs';
import { morning } from './report.mjs';

const minute = 60000;
const iso = ms => new Date(ms).toISOString();
const read = file => JSON.parse(readFileSync(file, 'utf8'));

export function acquire(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = join(root, 'active');
  const owner = `${process.pid}-${randomUUID()}`;
  const staging = join(root, `lock-${owner}`);
  mkdirSync(join(staging, owner), { recursive: true, mode: 0o700 });
  // Rename can replace an empty directory but not another owner's populated lock.
  try {
    if (existsSync(lock)) removeStale(lock);
    renameSync(staging, lock);
  } catch (error) {
    rmdirSync(join(staging, owner));
    rmdirSync(staging);
    throw error;
  }
  return () => {
    rmdirSync(join(lock, owner));
    try { rmdirSync(lock); } catch (e) { if (e.code !== 'ENOTEMPTY') throw e; }
  };
}

function removeStale(lock) {
  if (!lstatSync(lock).isDirectory()) throw Error();
  const owners = readdirSync(lock);
  if (!owners.length) return;
  const [previous] = owners;
  const match = /^([1-9]\d{0,9})-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.exec(previous);
  if (owners.length !== 1 || !match || Number(match[1]) > 2147483647) throw Error();
  const pid = Number(match[1]);
  try { process.kill(pid, 0); }
  catch (error) {
    if (error.code !== 'ESRCH') throw error;
    rmdirSync(join(lock, previous));
    return;
  }
  throw Error('Active shift');
}

function initialState({ cwd, id, once, project, now, base }) {
  return { id, project, ...base(cwd), mode: once ? 'preflight' : 'overnight',
    start: now(), scans: 0, attempts: 0, jobs: [], events: [], status: 'running' };
}

function session(options) {
  const { cwd, id, resume, now, progress } = options;
  const root = join(cwd, '.proofshift', 'shifts', id);
  const logs = join(cwd, 'runs', id);
  const path = join(root, 'state.json');
  if (!resume) mkdirSync(root, { mode: 0o700 });
  const state = resume ? read(path) : initialState(options);
  if (state.id !== id || typeof state.project !== 'string' || !projectPattern.test(state.project) ||
      !state.jobs.every(job => validId(job.id) && job.digest === state.digest)) throw Error();
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  function record(event, fields = {}) {
    const row = { time: iso(now()), event, scan: state.scans, ...fields };
    state.events.push(row);
    atomic(path, JSON.stringify(state));
    publish();
    progress(row);
  }
  function publish() {
    atomic(join(logs, 'events.jsonl'), state.events.map(e => JSON.stringify(e) + '\n').join(''));
    atomic(join(logs, 'morning.html'), morning(state));
  }
  return { state, root, logs, record, publish };
}

function deferReason(issue, name, line, job, attempts, selected) {
  const mentions = issue.message.match(/\b(?:parseInt|parseFloat|isNaN)\b/g);
  if (issue.rule !== 'javascript:S7773' || !name || !mentions?.every(call => call === name)) return 'human-review';
  if (job && (job.line !== line || job.name !== name)) return 'finding-changed';
  if (job && job.status !== 'pending') return 'already-seen';
  if (attempts >= 6) return 'budget';
  if (selected) return 'next-pass';
}

function select(ctx, issues, source) {
  const { state, record } = ctx;
  let selected;
  for (const issue of issues) {
    const { key, rule } = issue;
    const line = Number.isSafeInteger(issue.line) ? issue.line : null;
    const name = builtin(source, line);
    const job = state.jobs.find(j => j.key === key && j.digest === state.digest);
    const reason = deferReason(issue, name, line, job, state.attempts, selected);
    if (!reason) {
      selected = { issue, job: job ?? { id: randomUUID(), key, rule, line, name, digest: state.digest,
        attempts: 0, status: 'pending' } };
      continue;
    }
    record('deferred', { key, rule, line, reason, job: job?.id });
  }
  return selected;
}

async function work(ctx, selected, model) {
  const { job, issue } = selected;
  const { root, logs, state, record } = ctx;
  if (!job.attempts) state.jobs.push(job);
  job.attempts++;
  state.attempts++;
  const details = { job: job.id, key: job.key, rule: job.rule, line: job.line, name: job.name, attempt: job.attempts };
  record('intent', details);
  const checkpoint = join(root, job.id, 'checkpoint.json');
  const finding = `SonarQube Cloud ${job.key} • ${job.rule} • ${issue.component}:${job.line} — ${issue.message}`;
  let result;
  try {
    result = await run({ root, logs, id: job.id, model, baseline: state.digest, strictLine: job.line,
      finding: existsSync(checkpoint) ? undefined : finding });
  } catch {
    job.status = job.attempts >= 2 || state.attempts >= 6 ? 'exhausted' : 'pending';
    record('interrupted', { ...details, reason: job.status });
    return;
  }
  finish(ctx, job, result);
}

function resultReason(result) {
  if (result.ok) return 'baseline-match';
  return result.reason === 'Strict edit required' ? 'strict-edit' : 'verification-failed';
}

function finish({ record }, job, result) {
  job.status = result.ok ? 'matched' : 'rejected';
  job.after = result.after;
  record(job.status, { job: job.id, after: job.after, cases: result.cases,
    reason: resultReason(result) });
}

function recover(ctx) {
  for (const job of ctx.state.jobs.filter(j => j.status === 'pending')) {
    const file = join(ctx.root, job.id, 'result.json');
    if (existsSync(file)) finish(ctx, job, read(file));
    else if (job.attempts >= 2 || ctx.state.attempts >= 6) {
      job.status = 'exhausted';
      ctx.record('interrupted', { job: job.id, reason: 'budget' });
    }
  }
}

function comparisonReason(mismatch) {
  if (mismatch === null) return 'artifact-or-worker-error';
  return mismatch === -1 ? 'sample-match' : 'mismatch';
}

async function compare(ctx, job, seed) {
  const { root, state, record } = ctx;
  job.pendingSeed = seed;
  record('checking', { job: job.id, seed });
  let cases = 0, mismatch = null;
  try { ({ cases, mismatch } = await validate(root, job, state.digest, seed)); }
  catch { /* No complete comparison */ }
  delete job.pendingSeed;
  if (mismatch !== -1) job.status = 'quarantined';
  record(mismatch === -1 ? 'verified' : 'quarantined', { job: job.id, seed, cases, mismatch,
    reason: comparisonReason(mismatch) });
}

async function pass(ctx, options) {
  const { state, record } = ctx;
  state.scans++;
  record('scan');
  const snapshot = await scan(state.project, options.request);
  const { revision, gate, issues } = snapshot;
  let reason = blockReason(state, snapshot);
  let source;
  try { source = sourceAt(state.digest); } catch { reason = 'source-changed'; }
  record(reason ? 'blocked' : 'scanned', { revision, gate, count: issues?.length ?? null, reason });
  if (reason) return;
  const selected = select(ctx, issues, source);
  if (selected) await work(ctx, selected, options.model);
  for (const job of state.jobs) {
    if (job.pendingSeed) await compare(ctx, job, job.pendingSeed);
    if (job.status === 'matched') await compare(ctx, job, state.scans);
  }
}

function firstDue(ctx, { now, resume }, end) {
  const { state, record } = ctx;
  const expected = state.events.at(-1)?.next;
  if (resume) {
    state.disrupted = true;
    record('restart', { reason: 'process-restarted' });
    recover(ctx);
    return Math.min(now(), expected ? Date.parse(expected) : end);
  }
  const { id, mode, project, revision, base, digest } = state;
  record('start', { id, mode, project, revision, base, digest });
  return state.start;
}

async function schedule(ctx, options) {
  const { state, record, publish } = ctx;
  const { now, wait } = options;
  if (state.status === 'complete') { publish(); return state; }
  const end = state.start + (state.mode === 'preflight' ? 0 : 365 * minute);
  let due = firstDue(ctx, options, end);
  while (true) {
    for (let remaining = due - now(); remaining > 0; remaining = due - now()) await wait(remaining);
    const started = now();
    if (started - due > 2 * minute) {
      state.disrupted = true;
      record('delay', { expected: iso(due), delayMs: started - due });
    }
    await pass(ctx, options);
    if (started >= end) break;
    const slot = Math.floor((started - state.start) / (15 * minute)) + 1;
    due = Math.min(end, state.start + slot * 15 * minute);
    record('waiting', { next: iso(due) });
  }
  state.status = 'complete';
  record('final', { mode: state.mode, attempts: state.attempts, disrupted: !!state.disrupted });
  return state;
}

export async function shift(options) {
  if (!validId(options.id)) throw Error();
  const release = acquire(join(options.cwd, '.proofshift', 'shifts'));
  try {
    const config = { now: Date.now, wait: sleep, base: pin, progress: () => {}, ...options };
    return await schedule(session(config), config);
  } finally { release(); }
}
