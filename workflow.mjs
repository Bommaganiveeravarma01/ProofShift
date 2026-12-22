import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry, ToolRegistry,
  agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';
import { atomic, exactEdit, extended, hash, original, verify } from './verify.mjs';

export const validId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

export async function run({ root, logs = join(root, 'runs'), id, model, finding, strictLine, baseline }) {
  if (!validId(id)) throw Error('Invalid run ID');
  const dir = join(root, id);
  const path = join(dir, 'checkpoint.json');
  const source = readFileSync(original, 'utf8');
  const saved = finding ? null : JSON.parse(readFileSync(path, 'utf8'));
  const input = saved?.checkpoint.state.input ?? { source, finding };
  if (baseline !== undefined && (hash(source) !== baseline || !Number.isSafeInteger(strictLine))) throw Error('Baseline changed');
  if (saved && (saved.strictLine !== strictLine || saved.id !== id || saved.sourceHash !== hash(source) || input.source !== source)) {
    throw Error('Source or run ID changed');
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  if (!saved) {
    if (existsSync(path) || existsSync(join(dir, 'result.json'))) throw Error('Run already exists');
    mkdirSync(dir, { recursive: baseline !== undefined, mode: 0o700 });
  }
  function log(event, fields = {}) {
    appendFileSync(join(logs, id + '.jsonl'), JSON.stringify({ time: new Date().toISOString(), id, event, ...fields }) + '\n', { mode: 0o600 });
  }
  log(saved ? 'resume' : 'start', { sourceHash: hash(source) });
  const spec = (id, instructions) => ({ id, name: id, instructions, model: model.id, tools: [] });
  const analyst = spec('analyst', 'Focus on the supplied finding only. Return a short concrete behavior-preserving refactoring plan, naming the relevant code and edge cases.');
  const refactor = spec('refactor', 'Make the smallest fix for the supplied finding and line using the plan. Retain the license, CommonJS API and behavior. No dependencies, I/O or side effects. Provide the entire modified JavaScript file.' +
    (strictLine === undefined ? '' : ` Only insert Number. before the global call on line ${strictLine}. Preserve every other byte including the final newline.`));
  const workflow = defineWorkflow({ id: 'proofshift', name: 'ProofShift', steps: [
    inputStep(),
    agentStep('analyze', analyst, { input: 'Finding: {{input.finding}}\nSource:\n{{input.source}}' }),
    agentStep('rewrite', refactor, { input: 'Finding: {{input.finding}}\nPlan: {{nodes.analyze.content}}\nSource:\n{{input.source}}' }),
    toolStep('compare', 'verify', { arguments: { proposal: '{{nodes.rewrite.content}}' } }),
    outputStep('final', { inputFrom: 'nodes.compare.content' })
  ] }).workflow;
  const tools = new ToolRegistry();
  tools.register(tool({ name: 'verify', description: 'Compare bytes behavior in restricted processes',
    annotations: { idempotent: true }, inputSchema: { proposal: 'string' }, execute: ({ proposal }) => verify(dir, source, proposal, strictLine) }));
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  const result = await execute({ dir, id, runtime, agents: [analyst, refactor], workflow, input, saved,
    metadata: { strictLine, sourceHash: hash(source) }, log });
  if (result.status !== 'succeeded' || typeof result.output?.ok !== 'boolean') {
    log('interrupted');
    throw Error('Workflow interrupted');
  }
  const report = { finding: input.finding, ...result.output };
  if (strictLine !== undefined && report.ok && !exactEdit(source, readFileSync(join(dir, 'candidate.cjs'), 'utf8'), strictLine)) {
    throw Error('Invalid strict artifact');
  }
  if (report.before !== hash(readFileSync(original)) ||
      (report.after && report.after !== hash(readFileSync(join(dir, 'candidate.cjs'))))) {
    log('artifact-changed');
    throw Error('Comparison artifacts changed');
  }
  atomic(join(dir, 'result.json'), JSON.stringify(report, null, 2));
  log(report.ok ? 'matched' : 'rejected', { cases: report.cases, after: report.after });
  return report;
}

async function execute({ dir, id, runtime, agents = [], workflow, input, saved, metadata, log }) {
  const runner = new AgentWorkflowRunner({ runtime, agents,
    journal: { store: new FileOmegaDurableTaskJournalStore(join(dir, 'journal.json')), runId: id },
    onEvent(event) {
      if (event.kind !== 'workflow.checkpointed') return;
      const { checkpoint } = event;
      atomic(join(dir, 'checkpoint.json'), JSON.stringify({ id, ...metadata, checkpoint }));
      log?.('checkpoint', { step: checkpoint.superstep, phase: checkpoint.phase, completed: checkpoint.completedNodeIds });
    }
  });
  return saved ? runner.resume(workflow, { input }, { checkpoint: saved.checkpoint })
    : runner.run(workflow, { input });
}

export async function validate(root, job, before, seed) {
  if (!validId(job.id) || !Number.isSafeInteger(seed) || seed < 1) throw Error();
  const id = `${job.id}-${seed}`;
  const dir = join(root, job.id, `pass-${seed}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'checkpoint.json');
  const saved = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  const input = { before, after: job.after, seed };
  const file = join(root, job.id, 'candidate.cjs');
  function check() {
    const source = readFileSync(original, 'utf8');
    const candidate = readFileSync(file, 'utf8');
    if (hash(source) !== before || hash(candidate) !== job.after || !exactEdit(source, candidate, job.line)) throw Error();
  }
  if (saved && (saved.id !== id || JSON.stringify(saved.checkpoint.state.input) !== JSON.stringify(input))) throw Error();
  check();
  const tools = new ToolRegistry();
  tools.register(tool({ name: 'differential', description: 'Compare seeded parsing cases',
    annotations: { idempotent: true }, inputSchema: {}, execute: () => extended(file, before, job.after, seed) }));
  const workflow = defineWorkflow({ id: 'extended', name: 'Extended verification', steps: [
    inputStep(), toolStep('compare', 'differential', { arguments: {} }),
    outputStep('final', { inputFrom: 'nodes.compare.content' })
  ] }).workflow;
  const result = await execute({ dir, id, runtime: new OmegaRuntime({ tools }), workflow, input, saved });
  check();
  if (result.status !== 'succeeded' || result.output?.cases !== 256 || !Number.isInteger(result.output.mismatch)) throw Error();
  return result.output;
}
