import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { atomic, original, verify } from './verify.mjs';
import { run } from './workflow.mjs';
import { sonar } from './inputs.mjs';

const source = readFileSync(original, 'utf8');
const changed = source.replace('Math.abs(value)', 'Math.abs(+value)');
function temp(t) {
  mkdirSync('.proofshift', { recursive: true });
  const dir = mkdtempSync(resolve('.proofshift/test-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}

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
    if (agent.id === 'analyst') return { content: 'Use unary plus here' };
    assert.match(prompt, /Use unary plus here/);
    if (offline) throw Error('interruption');
    return { content: '```js\n' + changed + '```' };
  } };
  await assert.rejects(run({ root, id, model, finding: 'test objective' }), /interrupted/);
  const path = join(root, id, 'checkpoint.json');
  const saved = readFileSync(path, 'utf8');
  atomic(path, JSON.stringify({ ...JSON.parse(saved), sourceHash: 'wrong' }));
  await assert.rejects(run({ root, id, model }), /Source or run ID changed/);
  atomic(path, saved);
  offline = false;
  const result = await run({ root, id, model });
  assert.equal(result.ok, true);
  const count = calls.length;
  assert.deepEqual(await run({ root, id, model }), result);
  assert.equal(calls.length, count);
  assert.ok(result.cases > 3000);
  assert.equal(readFileSync(join(root, id, 'candidate.cjs'), 'utf8'), changed);
  assert.equal(calls.filter(id => id === 'analyst').length, 1);
  assert.doesNotMatch(readFileSync(join(root, 'runs', id + '.jsonl'), 'utf8'), /unary plus|Math.abs/);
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
