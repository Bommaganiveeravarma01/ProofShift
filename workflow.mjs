import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry,
  agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';
import { atomic, hash, original, verify } from './verify.mjs';

export async function run({ root, logs = join(root, 'runs'), id, model, finding }) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid run ID');
  const dir = join(root, id);
  const path = join(dir, 'checkpoint.json');
  const source = readFileSync(original, 'utf8');
  const saved = finding ? null : JSON.parse(readFileSync(path, 'utf8'));
  const input = saved?.checkpoint.state.input ?? { source, finding };
  if (saved && (saved.id !== id || saved.sourceHash !== hash(source) || input.source !== source)) {
    throw Error('Source or run ID changed');
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  if (!saved) mkdirSync(dir, { mode: 0o700 });
  function log(event, fields = {}) {
    appendFileSync(join(logs, id + '.jsonl'), JSON.stringify({ time: new Date().toISOString(), id, event, ...fields }) + '\n', { mode: 0o600 });
  }
  log(saved ? 'resume' : 'start', { sourceHash: hash(source) });
  const spec = (id, instructions) => ({ id, name: id, instructions, model: model.id, tools: [] });
  const analyst = spec('analyst', 'Focus on the supplied finding only. Return a short concrete behavior-preserving refactoring plan, naming the relevant code and edge cases.');
  const refactor = spec('refactor', 'Make the smallest fix for the supplied finding and line using the plan. Retain the license, CommonJS API and behavior. No dependencies, I/O or side effects. Provide the entire modified JavaScript file.');
  const workflow = defineWorkflow({ id: 'proofshift', name: 'ProofShift', steps: [
    inputStep(),
    agentStep('analyze', analyst, { input: 'Finding: {{input.finding}}\nSource:\n{{input.source}}' }),
    agentStep('rewrite', refactor, { input: 'Finding: {{input.finding}}\nPlan: {{nodes.analyze.content}}\nSource:\n{{input.source}}' }),
    toolStep('compare', 'verify', { arguments: { proposal: '{{nodes.rewrite.content}}' } }),
    outputStep('final', { inputFrom: 'nodes.compare.content' })
  ] }).workflow;
  const tools = new ToolRegistry();
  tools.register(tool({ name: 'verify', description: 'Compare bytes behavior in restricted processes',
    inputSchema: { proposal: 'string' }, execute: ({ proposal }) => verify(dir, source, proposal) }));
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  const runner = new AgentWorkflowRunner({ runtime, agents: [analyst, refactor], onEvent(event) {
    if (event.kind !== 'workflow.checkpointed') return;
    const { checkpoint } = event;
    atomic(path, JSON.stringify({ id, sourceHash: hash(source), checkpoint }));
    log('checkpoint', { step: checkpoint.superstep, phase: checkpoint.phase, completed: checkpoint.completedNodeIds });
  } });
  const result = saved ? await runner.resume(workflow, { input }, { checkpoint: saved.checkpoint })
    : await runner.run(workflow, { input });
  if (result.status !== 'succeeded' || typeof result.output?.ok !== 'boolean') {
    log('interrupted');
    throw Error('Workflow interrupted');
  }
  const report = { finding: input.finding, ...result.output };
  if (report.before !== hash(readFileSync(original)) ||
      (report.after && report.after !== hash(readFileSync(join(dir, 'candidate.cjs'))))) {
    log('artifact-changed');
    throw Error('Comparison artifacts changed');
  }
  atomic(join(dir, 'result.json'), JSON.stringify(report, null, 2));
  log(report.ok ? 'matched' : 'rejected', { cases: report.cases, after: report.after });
  return report;
}
