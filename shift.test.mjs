import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pin } from './cloud.mjs';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomic, builtin, extended, hash, original, verify } from './verify.mjs';
import { run, validate } from './workflow.mjs';
import { acquire, shift } from './scheduler.mjs';
import { morning } from './report.mjs';

const source = readFileSync(original, 'utf8');
const proposal = source.replace('parseInt(val, 10)', 'Number.parseInt(val, 10)');
const line = source.split('\n').findIndex(l => l.includes('parseInt(val, 10)')) + 1;
const digest = hash(source), revision = 'a'.repeat(40);
const issue = { key: 'A', project: 'demo', component: 'demo:targets/bytes/index.js', status: 'OPEN',
  rule: 'javascript:S7773', line, message: 'Prefer Number.parseInt over parseInt private-message' };
const read = path => readFileSync(path, 'utf8');
function fixture(t) {
  const cwd = mkdtempSync(join(fs.realpathSync(tmpdir()), 'proofshift-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  let clock = Date.UTC(2026, 0, 1);
  const calls = [], requests = [];
  const data = { revision, gate: 'OK', issues: [issue] };
  const config = { cwd, id: randomUUID(), project: 'demo', once: true,
    now: () => clock, wait: async ms => { assert.ok(ms > 0); clock += ms; },
    base: () => ({ revision, digest, base: 'origin/main' }),
    request: async url => {
      requests.push(url);
      if (data.offline) throw Error('private-message');
      if (url.pathname.includes('analyses')) return Response.json({ analyses: [{ revision: data.revision }] });
      if (url.pathname.includes('qualitygates')) return Response.json({ projectStatus: { status: data.gate } });
      return Response.json({ issues: data.issues });
    },
    model: { id: 'test', supports: ['text'], async generate({ agent }) {
      calls.push(agent.id);
      if (agent.id === 'analyst') return { content: 'secret-plan' };
      if (data.fail) throw Error('private-message');
      return { content: data.proposal ?? proposal.slice(0, -1) };
    } } };
  return { config, calls, requests, data, logs: join(cwd, 'runs', config.id),
    root: join(cwd, '.proofshift', 'shifts', config.id) };
}

test('shift CLI rejects scheduler overrides and invalid resume IDs', () => {
  const cli = fileURLToPath(new URL('./shift.mjs', import.meta.url));
  for (const args of [['--cwd', '.'], ['--id', randomUUID()], ['--resume', '../invalid']]) {
    const result = childProcess.spawnSync(process.execPath, [cli, ...args], { env: {}, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Shift unavailable/);
  }
});

test('Git pinning uses only system Git and fails closed when missing', t => {
  const calls = [];
  t.mock.method(childProcess, 'spawnSync', (bin, args, options) => {
    calls.push([bin, options.env.PATH]);
    return { error: Error('ENOENT') };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => pin(process.cwd()));
  assert.deepEqual(calls, [['/usr/bin/git', '/usr/bin:/bin']]);
});

test('worker requires permission mode, a literal role and the matching digest', t => {
  const { config: { cwd } } = fixture(t);
  const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));
  const flags = ['--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${original}`];
  const runWorker = (args, permissions = flags) => childProcess.spawnSync(process.execPath,
    [...permissions, worker, ...args], { cwd, env: {}, timeout: 5000 });
  assert.equal(runWorker(['original', digest, '1']).status, 0);
  assert.equal(runWorker(['original', digest], []).status, 1);
  for (const args of [[original, digest], ['unknown', digest], ['original'], ['original', ''],
    ['original', hash(proposal)], ['original', digest, '../1']]) {
    assert.equal(runWorker(args).status, 1);
  }
});

test('candidate selection rejects other names, symlinks and stale digests', t => {
  const { config: { cwd } } = fixture(t);
  const other = join(cwd, 'other.cjs'), file = join(cwd, 'candidate.cjs');
  atomic(other, proposal);
  assert.throws(() => extended(other, digest, hash(proposal), 1));
  fs.symlinkSync(other, file);
  assert.throws(() => extended(file, digest, hash(proposal), 1));
  assert.equal(verify(cwd, source, proposal, line).ok, false);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  atomic(file, proposal);
  assert.throws(() => extended(file, digest, digest, 1));
});

test('strict verification allows only the selected exact line and one omitted final newline', t => {
  const { config: { cwd } } = fixture(t);
  assert.equal(builtin('\n' + source, line + 1), 'parseInt');
  for (const bad of [proposal + '\n', ' ' + proposal, source, proposal + 'throw Error()', proposal.trimEnd() + ' ']) {
    assert.equal(verify(cwd, source, bad, line).reason, 'Strict edit required');
    assert.ok(!existsSync(join(cwd, 'candidate.cjs')));
  }
  assert.ok(verify(cwd, source, proposal.slice(0, -1), line).ok);
  assert.equal(read(join(cwd, 'candidate.cjs')), proposal);
});

test('preflight filters issues and replays disk-backed extended verification', async t => {
  const { config, root, logs, data, requests, calls } = fixture(t);
  data.issues.push({ ...issue, status: 'CLOSED' }, { ...issue, component: 'other' },
    { ...issue, key: 'B', rule: 'javascript:S8786' }, { ...issue, key: 'C', message: 'Use Number.isNaN' });
  const state = await shift(config);
  assert.equal(requests.length, 3);
  assert.equal(state.events.filter(e => e.reason === 'human-review').length, 2);
  const [job] = state.jobs;
  assert.equal(job.status, 'matched');
  assert.deepEqual(await validate(root, job, digest, 1), { cases: 256, mismatch: -1 });
  assert.match(read(join(root, job.id, 'pass-1', 'journal.json')), /succeeded/);
  const html = read(join(logs, 'morning.html'));
  assert.match(html, /Single-pass preflight/);
  assert.match(html, /parseInt → Number.parseInt/);
  assert.match(html, /Scans started 1 · Attempts 1 · 4,072 comparisons/);
  assert.ok(html.includes('Sample matches only cover the tested inputs.'));
  assert.match(html, /<strong>2<\/strong> Human decisions/);
  assert.doesNotMatch(html, /365 min window|<script/);
  assert.ok(html.includes(`href="${job.id}.jsonl"`));
  assert.match(morning({ ...state, project: '<script>' }), /&lt;script&gt;/);
  assert.doesNotMatch(html + read(join(logs, 'events.jsonl')) + read(join(logs, job.id + '.jsonl')), /private-message|secret-plan|\/tmp\//);
  await shift({ ...config, resume: true });
  assert.equal(calls.length, 2);
  assert.equal(requests.length, 3);
  atomic(join(root, job.id, 'candidate.cjs'), source);
  await assert.rejects(validate(root, job, digest, 1));
});

test('waiting handoff separates repeated regex decisions from queued work', async t => {
  const { config, data, logs } = fixture(t);
  data.issues = [{ ...issue, rule: 'javascript:S8786', line: 24 }, { ...issue, key: 'B' }, { ...issue, key: 'C' }];
  let waiting;
  await shift({ ...config, once: false, wait: async ms => {
    waiting = read(join(logs, 'morning.html'));
    await config.wait(365 * 60000);
  } });
  assert.match(waiting, /Last updated .* UTC.*Next expected scan .*00:15:00 UTC/);
  assert.match(waiting, /Queued changes/);
  const html = read(join(logs, 'morning.html'));
  assert.equal(html.match(/Deferred regex review/g).length, 1);
  assert.match(html, /<strong>1<\/strong> Human decisions/);
  assert.doesNotMatch(html, /Queued changes/);
});

test('blocked scans never call a model', async t => {
  for (const [change, reason] of [[{ revision: 'b'.repeat(40) }, 'revision-mismatch'], [{ gate: 'ERROR' }, 'gate-not-ok'],
    [{ gate: null }, 'gate-unavailable'], [{ offline: true }, 'analysis-unavailable'], [{ digest: 'bad' }, 'source-changed']]) {
    const { config, calls, data } = fixture(t);
    Object.assign(data, change);
    if (change.digest) config.base = () => ({ revision, digest: change.digest });
    const state = await shift(config);
    assert.equal(state.events.at(-2).reason, reason);
    assert.equal(calls.length, 0);
  }
});

test('overnight dedupes across restart and skipped slots and verifies every valid pass', async t => {
  const { config, calls, requests, root, data } = fixture(t);
  config.once = false;
  const advance = config.wait;
  data.fail = true;
  await assert.rejects(shift({ ...config, wait: async () => { throw Error('stop'); } }), /stop/);
  data.fail = false;
  await advance(60000);
  let waits = 0;
  config.wait = async ms => {
    waits++;
    await advance(ms + (waits === 1 ? 17 * 60000 : 0));
    data.offline = waits === 2;
  };
  const state = await shift({ ...config, resume: true });
  assert.equal(state.jobs.length, 1);
  assert.equal(state.attempts, 2);
  assert.deepEqual(calls, ['analyst', 'refactor', 'refactor']);
  assert.equal(requests.length, state.scans * 3);
  assert.equal(state.scans, 26);
  const html = morning(state);
  assert.match(html, /6h 5m 0s elapsed/);
  assert.match(html, /365 min window/);
  assert.match(html, /<strong>1<\/strong> Blocked scans/);
  assert.equal(html.match(/<summary><b>Scan /g).length, state.scans);
  assert.ok(html.indexOf('Scan 26<') < html.indexOf('Scan 1<'));
  assert.equal(state.events.at(-1).event, 'final');
  assert.equal(Date.parse(state.events.findLast(e => e.event === 'scan').time) - state.start, 365 * 60000);
  for (const event of ['delay', 'restart', 'blocked']) assert.equal(state.events.filter(e => e.event === event).length, 1);
  const checks = state.events.filter(e => e.event === 'verified');
  assert.equal(new Set(checks.map(e => e.seed)).size, state.scans - 2);
  for (const row of checks) {
    assert.equal(row.cases, 256);
    assert.equal(row.mismatch, -1);
    assert.ok(existsSync(join(root, row.job, `pass-${row.seed}`, 'checkpoint.json')));
  }
});

test('a pass with no findings still checks every accepted candidate', async t => {
  const { config, data } = fixture(t);
  const second = source.split('\n').findIndex(l => l.includes('parseFloat(results[1])')) + 1;
  data.issues.push({ ...issue, key: 'B', line: second, message: 'Prefer Number.parseFloat' });
  const state = await shift({ ...config, once: false, wait: async ms => {
    if (data.proposal) {
      data.issues = [];
      await config.wait(350 * 60000);
    } else {
      data.proposal = source.replace('parseFloat(results[1])', 'Number.parseFloat(results[1])');
      await config.wait(ms);
    }
  } });
  assert.deepEqual(state.events.filter(e => e.event === 'scanned').map(e => e.count), [2, 2, 0]);
  assert.doesNotMatch(morning(state), /Queued changes/);
  assert.deepEqual(state.events.filter(e => e.event === 'verified').map(e => e.seed), [1, 2, 2, 3, 3]);
});

test('rejections stay final and errors consume at most two attempts per issue and six overall', async t => {
  const { config, data, calls } = fixture(t);
  data.proposal = source;
  data.issues = Array.from('ABCDE', key => ({ ...issue, key }));
  const state = await shift({ ...config, once: false, progress(row) {
    if (row.event === 'rejected') data.fail = true;
  } });
  assert.equal(state.attempts, 6);
  assert.equal(state.jobs[0].status, 'rejected');
  assert.deepEqual(state.jobs.map(j => j.attempts), [1, 2, 2, 1]);
  assert.equal(calls.filter(name => name === 'refactor').length, 6);
  assert.ok(!state.events.some(e => e.event === 'checking'));
});

test('interrupted validation replays and altered candidates are quarantined', async t => {
  const { config, root, calls } = fixture(t);
  let id;
  await assert.rejects(shift({ ...config, once: false, progress(row) {
    if (row.event === 'checking') { id = row.job; throw Error('stop'); }
  } }), /stop/);
  await config.wait(365 * 60000);
  const state = await shift({ ...config, resume: true, progress(row) {
    if (row.event === 'verified') atomic(join(root, id, 'candidate.cjs'), source);
  } });
  assert.equal(state.jobs[0].status, 'quarantined');
  assert.match(morning(state), /<strong>0<\/strong> Verified local proposals/);
  assert.deepEqual(state.events.filter(e => e.cases !== undefined).map(e => e.cases), [3816, 256, 0]);
  assert.equal(calls.length, 2);
});

test('journal restores a completed tool from a checkpoint predating comparison', async t => {
  const { config: { cwd, id, model }, calls } = fixture(t);
  const dir = join(cwd, id), path = join(dir, 'checkpoint.json');
  const rename = fs.renameSync;
  let before;
  t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to);
    if (to !== path) return;
    const saved = read(path);
    const ids = JSON.parse(saved).checkpoint.completedNodeIds;
    if (ids.includes('rewrite') && !ids.includes('compare')) before = saved;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const options = { root: cwd, id, model, baseline: digest, strictLine: line };
  const first = await run({ ...options, finding: 'test' });
  const journal = read(join(dir, 'journal.json'));
  assert.match(journal, /succeeded/);
  atomic(path, before);
  await assert.rejects(run({ ...options, strictLine: undefined }), /changed/);
  assert.deepEqual(await run(options), first);
  assert.equal(read(join(dir, 'journal.json')), journal);
  assert.equal(calls.length, 2);
});

test('lock excludes live owners and safely replaces stale owners', t => {
  const { config: { cwd } } = fixture(t);
  const release = acquire(cwd);
  assert.throws(() => acquire(cwd), /Active/);
  release();
  const malformed = join(cwd, 'active', '2147483647-stale');
  mkdirSync(malformed, { recursive: true });
  assert.throws(() => acquire(cwd));
  assert.ok(existsSync(malformed));
  fs.renameSync(malformed, join(cwd, 'active', `2147483647-${randomUUID()}`));
  acquire(cwd)();
  const owner = join(cwd, 'other', `2147483647-${randomUUID()}`);
  mkdirSync(owner, { recursive: true });
  fs.symlinkSync(join(cwd, 'other'), join(cwd, 'active'));
  assert.throws(() => acquire(cwd));
  assert.ok(existsSync(owner));
});
