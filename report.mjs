const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const component = value => esc(encodeURIComponent(value));
const number = new Intl.NumberFormat('en-US');
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'medium' });
const stamp = value => `<time>${clock.format(new Date(value))} UTC</time>`;
const comparisons = rows => number.format(rows.reduce((sum, row) => sum + (row.cases ?? 0), 0));
const css = `
*{box-sizing:border-box}body{margin:auto;max-width:1024px;padding:3vw;background:#f6f7f3;color:#11233f;font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
header{background:#11233f;color:white;border-radius:22px;padding:4%}svg{float:right;width:17%;max-width:104px}
h1,h2{font:normal 2rem/1.15 Georgia,serif;margin:1.2em 0 .45em}h1{font-size:clamp(32px,5vw,54px);margin:.25em 0}
small{color:#95ebcd;text-transform:uppercase;letter-spacing:.14em;font-weight:700}a,summary{color:#006457;text-underline-offset:4px}summary{cursor:pointer}
.grid{clear:both;display:grid;grid-template-columns:2fr 1fr 1fr;gap:16px;margin:20px 0;padding:14px 0;border-block:1px solid #516179}
strong{display:block;font-size:32px;color:#95ebcd}time,.meta,summary{font-size:.9rem;font-variant-numeric:tabular-nums}
article,aside{background:white;border:1px solid #d6dedc;border-radius:14px;padding:16px;margin:10px 0}aside{background:#dcf6ec}
article b{display:block;font-size:1.1rem}details{margin-top:6px}pre,code{font:14px/1.6 ui-monospace,monospace}pre{white-space:pre-wrap;background:#eff3f5;padding:12px}
.track{height:6px;background:#516179;position:relative;margin:24px 6px 12px}.track i{position:absolute;top:50%;transform:translate(-50%,-50%);border:6px solid #95ebcd;border-radius:50%}
.track .blocked{border-color:#ffc18b;border-radius:0}.blocked{color:#944109}header .blocked{color:#ffc18b}
.timeline details{border-top:1px solid #ccd6dc;padding:12px 0}.timeline summary{color:inherit}.timeline time{color:#46596e;margin:0 12px}
@media(max-width:620px){body{font-size:15px}.grid{grid-template-columns:1fr;gap:6px}strong{display:inline-block;min-width:2ch;font-size:22px}.timeline time{display:block;margin:0}}
@media print{body{padding:0;font-size:10pt}header,small,strong,header .blocked{background:white;color:#11233f}header{padding:0}svg{display:none}.track{border-top:1px solid gray}.track i,.track .blocked{border-color:#11233f}article,aside,summary{break-inside:avoid}h2{break-after:avoid}}`;

function elapsed(ms) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m ${seconds % 60}s`;
}

function scansFrom(events) {
  const groups = Map.groupBy(events, row => row.scan);
  return events.filter(row => row.event === 'scan').map(start => {
    const rows = groups.get(start.scan);
    const result = rows.find(row => ['scanned', 'blocked'].includes(row.event));
    return { start, rows, result };
  });
}

function strip(start, scans) {
  const markers = scans.filter(scan => scan.result).map(scan => {
    const fraction = (Date.parse(scan.start.time) - start) / (365 * 60000);
    const position = Math.min(100, Math.max(0, fraction * 100));
    return `<i class="${esc(scan.result.event)}" style="left:${position}%"></i>`;
  });
  return `<div class="track" aria-hidden="true">${markers.join('')}</div>
    <div class="meta">365 min window · ● Scanned · <span class="blocked">■ Blocked</span> · Late starts beyond the window appear at the right edge</div>`;
}

function header(state, scans, proposals, decisions) {
  const last = state.events.at(-1);
  const overnight = state.mode === 'overnight';
  const blocked = scans.filter(scan => scan.result?.event === 'blocked').length;
  const next = last.event === 'waiting' ? ` · Next expected scan ${stamp(last.next)}` : '';
  return `<header><svg viewBox="0 0 120 110" aria-hidden="true"><path fill="#95ebcd" d="M71 8a44 44 0 1 0 33 65A48 48 0 0 1 71 8"/><path stroke="#fff" stroke-width="3" fill="none" d="M94 13v20m-10-10h20M8 91h68l14-16 8 8 17-18"/></svg>
    <small>ProofShift · ${overnight ? 'Overnight' : 'Single-pass preflight'}</small>
    <h1>Developer handoff</h1>${esc(state.status)} · ${elapsed(Date.parse(last.time) - state.start)} elapsed${state.disrupted ? ' · interrupted or delayed' : ''}
    <div class="grid"><div><strong>${proposals.length}</strong> Verified local proposals awaiting review</div>
    <div><strong>${decisions.length}</strong> Human decisions</div><div><strong>${blocked}</strong> Blocked scans</div></div>
    <div class="meta">Started ${stamp(state.start)}<br>Last updated ${stamp(last.time)}${next}</div>
    ${overnight ? strip(state.start, scans) : ''}</header>`;
}

const guidance = new Map([
  ['analysis-unavailable', 'Check whether Sonar published an analysis.'],
  ['revision-mismatch', 'Compare the latest Sonar revision with the pinned commit before retrying.'],
  ['gate-unavailable', 'Check whether the main quality gate is available.'],
  ['gate-not-ok', 'Review the failing gate conditions on main.'],
  ['issues-unavailable', 'Check whether Sonar can return the open findings.'],
  ['source-changed', 'Compare the local target with the pinned file before retrying.']
]);

function gate(state, latest) {
  const link = `https://sonarcloud.io/project/overview?id=${component(state.project)}`;
  return `<aside><b>Quality gate · main only · ${esc(latest?.gate ?? 'unavailable')}</b> · <a href="${link}">Open ${esc(state.project)} in Sonar</a>
    <br>targets/bytes/index.js · Scans started ${esc(state.scans)} · Attempts ${esc(state.attempts)} · ${comparisons(state.events)} comparisons
    <br>${guidance.get(latest?.reason) ?? ''}
    <details><summary>Run ID and pinned source</summary><code>${esc(state.id)}<br>${esc(state.base)} · ${esc(state.revision)}
    <br>Latest analysis · ${esc(latest?.revision ?? 'unavailable')}<br>SHA256 · ${esc(state.digest)}</code></details></aside>`;
}

function location(row) {
  return `${esc(row.rule)} · line ${esc(row.line ?? 'unknown')}`;
}

function log(job) {
  return `<a href="${component(job.id)}.jsonl">Job log</a>`;
}

function proposal(job, events) {
  const rows = events.filter(row => row.job === job.id);
  return `<article><b><code>${esc(job.name)} → Number.${esc(job.name)}</code></b>
    ${location(job)} · ${comparisons(rows)} comparisons · ${log(job)}
    ${job.pendingSeed ? ' · Additional check pending' : ''}
    <details><summary>Issue and candidate</summary><code>${esc(job.key)} · ${esc(job.id)}<br>SHA256 · ${esc(job.after)}</code></details></article>`;
}

const actions = new Map([
  ['human-review', 'Review this finding in Sonar and decide whether to edit it manually.'],
  ['finding-changed', 'Check the changed location or call against the original finding.'],
  ['budget', 'Attempt limit reached. Inspect the finding before starting another shift.'],
  ['rejected', 'Edit rejected. Inspect the job log before revising the change.'],
  ['quarantined', 'Do not apply this candidate. Investigate the failed comparison.']
]);

function reviewQueue(scans, jobs) {
  const decisions = new Map();
  const queued = new Map();
  function add(row, reason) {
    decisions.set(`${row.key}/${reason}`, { row, reason });
  }
  for (const job of jobs) {
    if (job.status === 'exhausted') add(job, 'budget');
    if (actions.has(job.status)) add(job, job.status);
  }
  // A blocked scan has no fresh issue list. Keep the last usable snapshot.
  const latest = scans.findLast(scan => scan.result?.event === 'scanned');
  for (const row of latest?.rows ?? []) {
    if (row.event !== 'deferred') continue;
    if (actions.has(row.reason)) add(row, row.reason);
    if (row.reason === 'next-pass' && !jobs.some(job => job.key === row.key)) queued.set(row.key, row);
  }
  return { decisions: [...decisions.values()], queued: [...queued.values()] };
}

function decision({ row, reason }) {
  // Regex declarations in the pinned bytes target. Issue messages are not logged.
  const regex = reason === 'human-review' && [24, 26, 37].includes(row.line);
  const action = regex ? 'Deferred regex review. Check matching behavior and worst-case inputs by hand.' : actions.get(reason);
  return `<article><b>${action}</b>${location(row)}${row.id ? ` · ${log(row)}` : ''}
    <details><summary>Issue key</summary><code>${esc(row.key)}</code></details></article>`;
}

function outcome({ result, rows }) {
  if (!result) return 'No scan result recorded';
  if (result.event === 'blocked') return `<b class="blocked">Blocked</b> · ${guidance.get(result.reason) ?? 'Check the scan evidence.'}`;
  return `Scanned · ${esc(result.count)} open findings · ${comparisons(rows)} comparisons`;
}

function timelineRow(scan) {
  const raw = scan.rows.map(row => esc(JSON.stringify(row))).join('\n');
  return `<details><summary><b>Scan ${esc(scan.start.scan)}</b> ${stamp(scan.start.time)} ${outcome(scan)}</summary><pre>${raw}</pre></details>`;
}

export function morning(state) {
  const scans = scansFrom(state.events);
  const latest = scans.findLast(scan => scan.result)?.result;
  const proposals = state.jobs.filter(job => job.status === 'matched');
  const { decisions, queued } = reviewQueue(scans, state.jobs);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>ProofShift developer handoff</title><style>${css}</style><body>
    ${header(state, scans, proposals, decisions)}${gate(state, latest)}
    <main><h2>Local proposals</h2>
    ${proposals.map(job => proposal(job, state.events)).join('') || 'No verified local proposals yet.'}
    <p>Nothing applied or merged. Sample matches only cover the tested inputs. Review the diff, run upstream tests and check the gate on the proposed revision.</p>
    <h2>Review queue</h2>${decisions.map(decision).join('') || 'No human decisions recorded.'}
    ${queued.length ? `<h2>Queued changes</h2>Not yet attempted. A later scan must confirm eligibility.<ul>${queued.map(row => `<li>${location(row)}</li>`).join('')}</ul>` : ''}
    <section class="timeline"><h2>Shift timeline</h2><p>Latest first · Expand a scan for raw events · <a href="events.jsonl">Full chronological evidence</a></p>
    ${scans.toReversed().map(timelineRow).join('') || 'Awaiting the first scan.'}</section></main></body></html>`;
}
