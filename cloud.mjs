import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hash, original } from './verify.mjs';

const target = 'targets/bytes/index.js';
const revisionPattern = /^[a-f0-9]{40}$/;
export const projectPattern = /^[\w.:-]{1,400}$/;

function git(cwd, ...args) {
  const result = spawnSync('/usr/bin/git', args, { cwd, timeout: 10000, env: { ...process.env, PATH: '/usr/bin:/bin',
    GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' } });
  if (result.error || result.signal) throw Error();
  return result;
}

export function pin(cwd) {
  const ref = git(cwd, 'show-ref', '--verify', '--quiet', 'refs/remotes/origin/main');
  if (![0, 1].includes(ref.status)) throw Error();
  const base = ref.status === 0 ? 'origin/main' : 'HEAD';
  const head = git(cwd, 'rev-parse', base);
  const revision = head.stdout.toString().trim();
  if (head.status || !revisionPattern.test(revision)) throw Error();
  const blob = git(cwd, 'show', `${revision}:${target}`);
  if (blob.status) throw Error();
  return { base, revision, digest: hash(blob.stdout) };
}

async function get(request, endpoint, params) {
  const url = new URL(`/api/${endpoint}`, 'https://sonarcloud.io');
  url.search = new URLSearchParams(params);
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error();
  return response.json();
}

function openIssues(data, project, component) {
  if (!Array.isArray(data?.issues)) return null;
  return data.issues.filter(i => i?.project === project && i.component === component && !i.resolution &&
    (i.issueStatus ?? i.status) === 'OPEN' && typeof i.key === 'string' && /^[\w-]{1,128}$/.test(i.key) &&
    typeof i.message === 'string' && i.message.trim() && typeof i.rule === 'string' && /^[\w.-]+:[\w.-]+$/.test(i.rule));
}

export async function scan(project, request = fetch) {
  const component = `${project}:${target}`;
  const [analysis, status, findings] = await Promise.allSettled([
    get(request, 'project_analyses/search', { project, ps: '1' }),
    get(request, 'qualitygates/project_status', { projectKey: project, branch: 'main' }),
    get(request, 'issues/search', { componentKeys: component, resolved: 'false' })
  ]);
  const sha = analysis.value?.analyses?.[0]?.revision;
  const gate = status.value?.projectStatus?.status;
  return {
    revision: typeof sha === 'string' && revisionPattern.test(sha) ? sha : null,
    gate: ['OK', 'ERROR', 'WARN', 'NONE'].includes(gate) ? gate : null,
    issues: openIssues(findings.value, project, component)
  };
}

export function blockReason(state, snapshot) {
  if (!snapshot.revision) return 'analysis-unavailable';
  if (snapshot.revision !== state.revision) return 'revision-mismatch';
  if (!snapshot.gate) return 'gate-unavailable';
  if (snapshot.gate !== 'OK') return 'gate-not-ok';
  if (!snapshot.issues) return 'issues-unavailable';
  return null;
}

export function sourceAt(digest) {
  const bytes = readFileSync(original);
  if (hash(bytes) !== digest) throw Error('Source changed');
  return bytes.toString();
}
