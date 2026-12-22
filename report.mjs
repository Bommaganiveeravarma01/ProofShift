const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const short = revision => esc(revision?.slice(0, 10) ?? 'unknown');
const css = `
*{box-sizing:border-box}body{margin:auto;max-width:1080px;padding:4vw;background:#faf7ef;color:#17263b;font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
header{background:#11233f;color:#fff;border-radius:24px;padding:5%;position:relative}svg{float:right;width:24%;max-width:150px}
h1,h2{font-family:Georgia,serif;font-weight:400;line-height:1.1}h1{font-size:clamp(36px,6vw,68px);margin:.3em 0}h2{font-size:30px;margin:36px 0 16px}
small{color:#95ebcd;text-transform:uppercase;letter-spacing:.15em;font-weight:700}a{color:#006457;text-underline-offset:4px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:20px 0}
article,aside{background:#fffdf8;border:1px solid #dddcd1;border-radius:16px;padding:18px;margin-bottom:8px}aside{background:#d7f5e7}strong{display:block;font-size:28px}
li{margin:.5em 0}time,code{font:13px/1.6 ui-monospace,monospace}section{display:grid;grid-template-columns:220px 1fr;gap:10px;border-top:1px solid #dddcd1;padding:12px 0}time{color:#526071}
@media(max-width:620px){section{grid-template-columns:1fr}body{font-size:15px}}@media print{body{padding:0;font-size:11pt}header,small{background:white;color:#11233f}svg{display:none}section,article,aside{break-inside:avoid}h2{break-after:avoid}}`;

function detail(row) {
  return Object.entries(row).filter(([key]) => !['time', 'event'].includes(key))
    .map(([key, value]) => `${esc(key)} ${esc(value ?? 'unavailable')}`).join(' · ');
}

function card(job) {
  return `<article><b>${esc(job.status)} · ${esc(job.rule)} · line ${esc(job.line)}</b><br>
    ${job.after ? `Local proposal <code>${esc(job.name)} → Number.${esc(job.name)}</code>` : 'No verified proposal'}
    <br>${esc(job.key)} · <a href="${esc(encodeURIComponent(job.id))}.jsonl">${esc(job.id)}</a></article>`;
}

export function morning(state) {
  const { events, jobs } = state;
  const latest = events.findLast(e => ['scanned', 'blocked'].includes(e.event));
  const end = events.at(-1).time;
  const elapsed = Math.floor((Date.parse(end) - state.start) / 60000);
  const attention = events.filter(e => ['blocked', 'interrupted', 'rejected', 'quarantined', 'delay', 'restart'].includes(e.event) ||
    (e.event === 'deferred' && e.reason !== 'already-seen'));
  const stats = [[state.scans, 'Scans started'], [jobs.length, 'Finding jobs'], [state.attempts, 'Attempts'],
    [jobs.filter(j => j.status === 'matched').length, 'Local matches'],
    [events.reduce((n, e) => n + (e.cases ?? 0), 0), 'Comparisons']];
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ProofShift morning report</title><style>${css}</style><body>
<header><svg viewBox="0 0 120 110" aria-hidden="true"><path fill="#95ebcd" d="M71 8a44 44 0 1 0 33 65A48 48 0 0 1 71 8"/><path stroke="#fff" stroke-width="3" fill="none" d="M94 13v20m-10-10h20M8 91h68l14-16 8 8 17-18"/></svg>
<small>ProofShift · ${state.mode === 'preflight' ? 'Single-pass preflight' : 'Overnight'}</small>
<h1>Morning report</h1><b>${esc(state.status)} · ${elapsed} min${state.disrupted ? ' · interrupted or delayed' : ''}</b>
<p>${esc(new Date(state.start).toISOString())} → ${esc(end)}</p><code>${esc(state.id)}</code></header>
<div class="grid">${stats.map(([n, title]) => `<article><strong>${n}</strong>${title}</article>`).join('')}</div>
<aside>Main gate <b>${esc(latest?.gate ?? 'unavailable')}</b> · analysis ${short(latest?.revision)} · pinned ${esc(state.base)} ${short(state.revision)}
<br><a href="https://sonarcloud.io/project/overview?id=${esc(encodeURIComponent(state.project))}">${esc(state.project)}</a> · ${esc(latest?.reason ?? latest?.event ?? 'awaiting scan')}
<br><code>targets/bytes/index.js · SHA256 ${esc(state.digest)}</code></aside>
<h2>Local proposals</h2>${jobs.map(card).join('') || 'No finding jobs started.'}
<p>Nothing applied or merged. Review each matched diff, run upstream tests and check the gate on the proposed revision. Sample matches are not proof.</p>
<h2>Review queue</h2>${attention.length ? `<ul>${attention.map(e => `<li>${esc(e.event)} · ${detail(e)}</li>`).join('')}</ul>` : 'No attention events recorded.'}
<h2>Shift timeline</h2><p>Latest first · <a href="events.jsonl">Chronological evidence</a></p>
${events.toReversed().map(e => `<section><time>${esc(e.time)}</time><div><b>${esc(e.event)}</b> · ${detail(e)}</div></section>`).join('')}
</body></html>`;
}
