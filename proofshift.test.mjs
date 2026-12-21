import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { atomic, original, verify } from './verify.mjs';
import { run } from './workflow.mjs';
import { sonar, tirion } from './inputs.mjs';

const source = readFileSync(original, 'utf8');
const changed = source.replace('Math.abs(value)', 'Math.abs(+value)');
function temp(t) {
  mkdirSync('.proofshift', { recursive: true });
  const dir = mkdtempSync(resolve('.proofshift/test-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}

test('headless calls request and unwrap only the agent-specific JSON field', async t => {
  const responses = [{ plan: 'Change only the threshold' }, { source: changed }];
  t.mock.method(childProcess, 'execFile', (_, args, options, done) => {
    assert.equal(options.shell, false);
    assert.deepEqual(args.slice(0, -3), ['--mode', 'build', '--deny-tool', '*', '--no-subagents',
      '--access', 'manual', '--prompt-permission-mode', 'fail-on-ask', '--no-memory-auto-save', '--ephemeral', '--output-schema']);
    const response = responses.shift();
    const key = Object.keys(response)[0];
    assert.deepEqual(JSON.parse(args.at(-3)), { type: 'object', properties: { [key]: { type: 'string' } },
      required: [key], additionalProperties: false });
    assert.equal(args.at(-2), '--prompt');
    assert.ok(args.at(-1).includes('finding:23'));
    done(null, JSON.stringify(response));
    return {};
  });
  for (const id of ['analyst', 'refactor']) {
    const result = await tirion.generate({ agent: { id }, messages: [{ role: 'user', content: 'finding:23' }] });
    assert.equal(result.content, id === 'analyst' ? 'Change only the threshold' : changed);
  }
});

test('reject prose, malformed envelopes and wrapped code before comparison', async t => {
  let stdout;
  t.mock.method(childProcess, 'execFile', (_, args, options, done) => {
    done(null, stdout);
    return {};
  });
  for (stdout of ['Here is the fix', 'null', '{', '{"source":"I changed the file"}', '{"plan":"wrong role"}',
    '{"source":42}', JSON.stringify({ source: changed, notes: 'extra' }), JSON.stringify({ source: '```js\n' + changed + '```' })]) {
    await assert.rejects(tirion.generate({ agent: { id: 'refactor' }, messages: [] }), /Invalid Tirion response/);
  }
  stdout = '{"plan":"  "}';
  await assert.rejects(tirion.generate({ agent: { id: 'analyst' }, messages: [] }), /Invalid Tirion response/);
  const dir = temp(t);
  for (const proposal of ['Here is the fix', '```js\n' + changed + '```', changed.replace('MIT Licensed', '')]) {
    assert.equal(verify(dir, source, proposal).ok, false);
    assert.equal(existsSync(join(dir, 'candidate.cjs')), false);
  }
});

test('threshold mutation gives a witness; unchanged and invalid files fail closed', t => {
  const dir = temp(t);
  const result = verify(dir, source, source.replace('mag >= map.kb', 'mag > map.kb'));
  assert.equal(result.ok, false);
  assert.equal(result.counterexample.input.value.number, '1024');
  assert.equal(verify(dir, source, source).ok, false);
  assert.equal(verify(dir, source, 'not valid js!').ok, false);
});

test('Omega resumes after failed rewrite without re-running analyst', async t => {
  const root = temp(t), id = randomUUID();
  const calls = [];
  let offline = true;
  const model = { id: 'test', supports: ['text'], async generate({ agent, messages }) {
    calls.push(agent.id);
    const prompt = messages.at(-1).content;
    assert.ok(prompt.includes(source.trim()));
    assert.ok(prompt.includes('test objective'));
    if (agent.id === 'analyst') return { content: 'Use unary plus here' };
    assert.match(prompt, /Use unary plus here/);
    if (offline) throw Error('interruption');
    return { content: changed };
  } };
  await assert.rejects(run({ root, logs: root, id, model, finding: 'test objective' }), /interrupted/);
  const path = join(root, id, 'checkpoint.json');
  const saved = readFileSync(path, 'utf8');
  atomic(path, JSON.stringify({ ...JSON.parse(saved), sourceHash: 'wrong' }));
  await assert.rejects(run({ root, logs: root, id, model }), /Source or run ID changed/);
  atomic(path, saved);
  offline = false;
  const result = await run({ root, logs: root, id, model });
  assert.equal(result.ok, true);
  const count = calls.length;
  assert.deepEqual(await run({ root, logs: root, id, model }), result);
  assert.equal(calls.length, count);
  assert.ok(result.cases > 3000);
  assert.equal(readFileSync(join(root, id, 'candidate.cjs'), 'utf8'), changed);
  assert.equal(calls.filter(id => id === 'analyst').length, 1);
  assert.doesNotMatch(readFileSync(join(root, id + '.jsonl'), 'utf8'), /unary plus|Math.abs/);
});

test('public issue selection binds project, path and key', async () => {
  const issue = { project: 'demo', component: 'demo:targets/bytes/index.js', key: 'A', rule: 'js:S123', message: 'Simplify' };
  const request = async url => {
    assert.equal(url.searchParams.get('componentKeys'), issue.component);
    return Response.json({ issues: [{ ...issue, component: 'demo:other.js', key: 'B' }, issue] });
  };
  await assert.rejects(sonar('demo', 'B', request), /No matching/);
  assert.match(await sonar('demo', 'A', request), /js:S123/);
});
