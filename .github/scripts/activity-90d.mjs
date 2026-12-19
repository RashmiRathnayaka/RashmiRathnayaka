// Builds a 90-day commit activity chart for the profile README.
//   node .github/scripts/activity-90d.mjs            -> fetch from GitHub, write to ./activity-90d-dist
//   node .github/scripts/activity-90d.mjs data.json  -> render from a saved data file (for testing)
// Outputs: activity-90d.svg (static, for the README) and index.html (interactive, hover per day)
import fs from 'node:fs';
import path from 'node:path';

const USER = process.env.ACTIVITY_USER || 'RashmiRathnayaka';
const DAYS = 90;
const TZ = 'Asia/Colombo';
const OUT = process.env.ACTIVITY_OUT || 'activity-90d-dist';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';

// Repos that must not be named publicly: shown under a neutral label, with no link and filtered messages.
const ALIASES = {
  'PradeshiyaSabhaProject/pradeshiya-sabha-staff': 'Public Service Management System (SLT)',
};
const SENSITIVE = /pradeshiya|sabha|homagama/i;
// Friendlier display names (repo stays linked).
const DISPLAY = { [`${USER}/${USER}`]: 'Profile README' };
// Repos to always check, in case the contributions API misses them.
const EXTRA_REPOS = ['PradeshiyaSabhaProject/pradeshiya-sabha-staff', 'Dini-s/All-in-one-Personal-Assistance-App', `${USER}/employee-saas`];
// Private repos: counted (needs PRIVATE_REPOS_TOKEN), but linked to their public showcase instead.
const LINKS = { [`${USER}/employee-saas`]: `https://github.com/${USER}/employee-saas-showcase` };

const PALETTE = ['#39d353', '#58a6ff', '#d2a8ff', '#ffa657', '#ff7b72', '#79c0ff'];
const OTHER_COLOR = '#6e7681';

// ── dates ────────────────────────────────────────────────────────────────────
const dayKey = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
function dayList(endKey, n) {
  const [y, m, d] = endKey.split('-').map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  return out;
}

// ── fetch ────────────────────────────────────────────────────────────────────
async function gh(url, opts = {}) {
  const res = await fetch(url.startsWith('http') ? url : `https://api.github.com${url}`, {
    ...opts,
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'activity-90d', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}), ...opts.headers },
  });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function discoverRepos(sinceIso) {
  const repos = new Set(EXTRA_REPOS);
  const own = await gh(`/users/${USER}/repos?per_page=100&type=owner&sort=pushed`);
  for (const r of own) if (!r.private && new Date(r.pushed_at) >= new Date(sinceIso)) repos.add(r.full_name);
  if (TOKEN) {
    try {
      const q = `query($u:String!,$f:DateTime!){user(login:$u){contributionsCollection(from:$f){commitContributionsByRepository(maxRepositories:100){repository{nameWithOwner isPrivate}}}}}`;
      const j = await gh('/graphql', { method: 'POST', body: JSON.stringify({ query: q, variables: { u: USER, f: sinceIso } }) });
      for (const c of j.data?.user?.contributionsCollection?.commitContributionsByRepository ?? [])
        if (!c.repository.isPrivate) repos.add(c.repository.nameWithOwner);
    } catch (e) {
      console.warn('GraphQL discovery skipped:', e.message);
    }
  }
  return [...repos];
}

async function fetchCommits(repo, sinceIso) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    let batch;
    try {
      batch = await gh(`/repos/${repo}/commits?author=${USER}&since=${sinceIso}&per_page=100&page=${page}`);
    } catch (e) {
      console.warn(`skip ${repo}: ${e.message}`);
      break;
    }
    for (const c of batch) {
      if ((c.parents?.length ?? 0) > 1) continue; // merge commits
      all.push({ date: c.commit.author.date, message: c.commit.message.split('\n')[0] });
    }
    if (batch.length < 100) break;
  }
  return all;
}

async function collect() {
  const todayKey = dayKey(new Date());
  const days = dayList(todayKey, DAYS);
  const sinceIso = new Date(Date.parse(days[0] + 'T00:00:00+05:30')).toISOString();
  const repos = await discoverRepos(sinceIso);
  const byRepo = {};
  for (const repo of repos) {
    const commits = await fetchCommits(repo, sinceIso);
    if (commits.length) byRepo[repo] = commits;
  }
  return { user: USER, generatedAt: new Date().toISOString(), days, byRepo };
}

// ── shape ────────────────────────────────────────────────────────────────────
function shape(raw) {
  const { days } = raw;
  const daySet = new Set(days);
  const repos = Object.entries(raw.byRepo).map(([full, commits]) => {
    const alias = ALIASES[full];
    return {
      full,
      name: alias || DISPLAY[full] || full.split('/')[1],
      url: alias ? null : (LINKS[full] || `https://github.com/${full}`),
      commits: commits
        .map((c) => ({ day: dayKey(new Date(c.date)), message: alias || SENSITIVE.test(c.message) ? 'Internal project commit' : c.message.slice(0, 100) }))
        .filter((c) => daySet.has(c.day)),
    };
  }).filter((r) => r.commits.length);
  repos.sort((a, b) => b.commits.length - a.commits.length);
  repos.forEach((r, i) => (r.color = i < PALETTE.length - 1 ? PALETTE[i] : OTHER_COLOR));
  const perDay = days.map((day) => {
    const items = repos
      .map((r) => ({ repo: r.name, url: r.url, color: r.color, messages: r.commits.filter((c) => c.day === day).map((c) => c.message) }))
      .filter((x) => x.messages.length);
    return { day, total: items.reduce((s, x) => s + x.messages.length, 0), items };
  });
  const total = perDay.reduce((s, d) => s + d.total, 0);
  const activeDays = perDay.filter((d) => d.total).length;
  let streak = 0, best = 0;
  for (const d of perDay) { streak = d.total ? streak + 1 : 0; best = Math.max(best, streak); }
  const busiest = perDay.reduce((a, b) => (b.total > a.total ? b : a), perDay[0]);
  return { user: raw.user, generatedAt: raw.generatedAt, days, perDay, repos: repos.map(({ name, url, color, commits }) => ({ name, url, color, count: commits.length })), total, activeDays, bestStreak: best, busiest };
}

// ── render helpers ───────────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtDay = (k, opts) => new Date(k + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });

function chartGeometry(data, W, H, pad) {
  const max = Math.max(1, ...data.perDay.map((d) => d.total));
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const slot = plotW / data.perDay.length;
  const barW = Math.max(2, slot * 0.72);
  const niceMax = max <= 5 ? max : Math.ceil(max / 5) * 5;
  return { max: niceMax, plotW, plotH, slot, barW, y: (v) => pad.t + plotH - (v / niceMax) * plotH };
}

function barsSvg(data, g, pad, interactive) {
  let out = '';
  data.perDay.forEach((d, i) => {
    const x = pad.l + i * g.slot + (g.slot - g.barW) / 2;
    let acc = 0;
    if (interactive) out += `<rect class="hit" data-i="${i}" x="${(pad.l + i * g.slot).toFixed(2)}" y="${pad.t}" width="${g.slot.toFixed(2)}" height="${g.plotH}" fill="transparent"/>`;
    if (!d.total) {
      out += `<rect x="${x.toFixed(2)}" y="${(pad.t + g.plotH - 2).toFixed(2)}" width="${g.barW.toFixed(2)}" height="2" rx="1" fill="#21262d"${interactive ? ` class="bar" data-i="${i}"` : ''}/>`;
      return;
    }
    d.items.forEach((it, j) => {
      const y0 = g.y(acc), y1 = g.y(acc + it.messages.length);
      acc += it.messages.length;
      const top = j === d.items.length - 1;
      const h = Math.max(1, y0 - y1 - (top ? 0 : 1));
      out += `<rect x="${x.toFixed(2)}" y="${y1.toFixed(2)}" width="${g.barW.toFixed(2)}" height="${h.toFixed(2)}" rx="${top ? Math.min(2, g.barW / 2) : 0}" fill="${it.color}"${interactive ? ` class="bar" data-i="${i}"` : ''}/>`;
    });
  });
  return out;
}

function axesSvg(data, g, pad, W) {
  let out = '';
  const steps = 4;
  for (let s = 0; s <= steps; s++) {
    const v = Math.round((g.max / steps) * s);
    const y = g.y(v);
    out += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#21262d" stroke-width="1"${s ? ' stroke-dasharray="2 4"' : ''}/>`;
    out += `<text x="${pad.l - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="axis">${v}</text>`;
  }
  data.perDay.forEach((d, i) => {
    if (d.day.endsWith('-01') || i === 0) {
      const x = pad.l + i * g.slot;
      out += `<text x="${x.toFixed(1)}" y="${pad.t + g.plotH + 18}" class="axis">${fmtDay(d.day, { month: 'short' })}</text>`;
    }
  });
  return out;
}

function legendSvg(data, x, y, maxW) {
  let out = '', cx = x, cy = y;
  const items = data.repos.slice(0, PALETTE.length - 1);
  const rest = data.repos.slice(PALETTE.length - 1);
  const list = items.map((r) => ({ name: r.name, color: r.color, count: r.count }));
  if (rest.length) list.push({ name: `${rest.length} more`, color: OTHER_COLOR, count: rest.reduce((s, r) => s + r.count, 0) });
  for (const it of list) {
    const label = `${it.name} · ${it.count}`;
    const w = 22 + label.length * 6.6;
    if (cx + w > x + maxW) { cx = x; cy += 20; }
    out += `<rect x="${cx}" y="${cy - 9}" width="10" height="10" rx="2" fill="${it.color}"/><text x="${cx + 16}" y="${cy}" class="legend">${esc(label)}</text>`;
    cx += w + 14;
  }
  return { svg: out, bottom: cy + 12 };
}

function renderSvg(data) {
  const W = 900, pad = { l: 44, r: 20, t: 78, b: 30 }, chartH = 300;
  const g = chartGeometry(data, W, chartH, pad);
  const legend = legendSvg(data, pad.l, chartH + 22, W - pad.l - pad.r);
  const H = legend.bottom + 22;
  const range = `${fmtDay(data.days[0], { day: 'numeric', month: 'short' })} – ${fmtDay(data.days.at(-1), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const stats = [
    [String(data.total), 'commits'],
    [String(data.activeDays), 'active days'],
    [String(data.repos.length), 'repositories'],
    [`${data.bestStreak}d`, 'best streak'],
  ];
  let statsSvg = '';
  stats.forEach(([v, l], i) => {
    const x = W - pad.r - (stats.length - i) * 96 + 6;
    statsSvg += `<text x="${x}" y="40" class="stat">${esc(v)}</text><text x="${x}" y="56" class="muted">${esc(l)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${data.total} commits in the last ${DAYS} days across ${data.repos.length} repositories`)}">
<style>
text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;fill:#e6edf3}
.title{font-size:18px;font-weight:700}.muted{font-size:11px;fill:#8b949e}.axis{font-size:10px;fill:#8b949e}
.stat{font-size:18px;font-weight:700;fill:#39d353}.legend{font-size:11px;fill:#c9d1d9}
</style>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="#0d1117" stroke="#30363d"/>
<text x="${pad.l - 20}" y="38" class="title">Last ${DAYS} days of commits</text>
<text x="${pad.l - 20}" y="56" class="muted">${esc(range)} · click for per-day repos and commits</text>
${statsSvg}
${axesSvg(data, g, pad, W)}
${barsSvg(data, g, pad, false)}
${legend.svg}
</svg>
`;
}

function renderHtml(data) {
  const W = 900, pad = { l: 44, r: 20, t: 20, b: 30 }, H = 320;
  const g = chartGeometry(data, W, H, pad);
  const payload = JSON.stringify({ perDay: data.perDay }).replace(/</g, '\\u003c');
  const legend = data.repos.map((r) => `<li><span style="background:${r.color}"></span>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.name)}</a>` : esc(r.name)} <b>${r.count}</b></li>`).join('');
  const busiest = data.busiest?.total ? `${fmtDay(data.busiest.day, { day: 'numeric', month: 'short' })} (${data.busiest.total})` : '–';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(data.user)} · Last ${DAYS} days of commits</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#010409;color:#e6edf3;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
main{max-width:960px;margin:0 auto;padding:32px 16px 48px}a{color:#58a6ff;text-decoration:none}a:hover{text-decoration:underline}
.card{background:#0d1117;border:1px solid #30363d;border-radius:14px;padding:22px}
h1{font-size:22px;margin:0}.sub{color:#8b949e;margin:4px 0 18px}
.stats{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:18px}.stats div{background:#161b22;border:1px solid #21262d;border-radius:10px;padding:10px 12px}
.stats b{display:block;font-size:20px;color:#39d353}.stats span{font-size:12px;color:#8b949e}
.chart{position:relative;overflow-x:auto}svg{display:block;width:100%;min-width:640px;height:auto}
.axis{font-size:10px;fill:#8b949e}.hit{cursor:pointer}.bar{pointer-events:none;transition:opacity .15s}svg.hover .bar{opacity:.35}svg.hover .bar.on{opacity:1}
.tip{position:fixed;z-index:2;pointer-events:none;width:320px;max-width:calc(100vw - 32px);background:#161b22;border:1px solid #30363d;border-radius:10px;padding:12px 14px;box-shadow:0 12px 32px rgba(0,0,0,.5);max-height:calc(100vh - 16px);overflow-y:auto;opacity:0;transition:opacity .1s}
.tip.show{opacity:1}.tip.pinned{pointer-events:auto}.tip h3{margin:0 0 2px;font-size:14px}.tip .n{color:#8b949e;font-size:12px;margin-bottom:8px}
.tip .repo{margin-top:8px}.tip .repo strong{display:flex;align-items:center;gap:6px;font-size:13px}.tip .repo i{width:9px;height:9px;border-radius:2px;display:inline-block}
.tip ul{margin:4px 0 0 15px;padding:0;color:#c9d1d9;font-size:12px}.tip li{margin:2px 0}.tip .more{color:#8b949e;list-style:none;margin-left:-15px}
.legend{list-style:none;padding:0;margin:16px 0 0;display:flex;flex-wrap:wrap;gap:8px 18px;font-size:13px}.legend span{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}
.legend b{color:#8b949e;font-weight:400}.foot{color:#8b949e;font-size:12px;margin-top:16px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
@media(max-width:640px){.stats{grid-template-columns:repeat(2,1fr)}}
</style></head><body><main>
<div class="card">
<h1>Last ${DAYS} days of commits</h1>
<p class="sub">${esc(fmtDay(data.days[0], { day: 'numeric', month: 'long' }))} – ${esc(fmtDay(data.days.at(-1), { day: 'numeric', month: 'long', year: 'numeric' }))} · hover over a bar (or tap it) to see the repositories and commits for that day</p>
<div class="stats"><div><b>${data.total}</b><span>commits</span></div><div><b>${data.activeDays}</b><span>active days</span></div><div><b>${data.repos.length}</b><span>repositories</span></div><div><b>${data.bestStreak} days</b><span>best streak</span></div><div><b>${esc(busiest)}</b><span>busiest day</span></div></div>
<div class="chart" id="chart">
<svg id="svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${axesSvg(data, g, pad, W)}${barsSvg(data, g, pad, true)}</svg>
<div class="tip" id="tip" role="tooltip"></div>
</div>
<ul class="legend">${legend}</ul>
<div class="foot"><span>Commits to default branches, by day (Sri Lanka time). Updated ${esc(new Date(data.generatedAt).toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }))}.</span><a href="https://github.com/${esc(data.user)}">← Back to GitHub profile</a></div>
</div></main>
<script>
const DATA=${payload};
const svg=document.getElementById('svg'),tip=document.getElementById('tip'),chart=document.getElementById('chart');
let pinned=null;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=k=>new Date(k+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'long',day:'numeric',month:'long',year:'numeric'});
function html(d){
  if(!d.total)return '<h3>'+fmt(d.day)+'</h3><div class="n">No commits</div>';
  let h='<h3>'+fmt(d.day)+'</h3><div class="n">'+d.total+' commit'+(d.total>1?'s':'')+' in '+d.items.length+' repo'+(d.items.length>1?'s':'')+'</div>';
  for(const it of d.items){
    const name=it.url?'<a href="'+esc(it.url)+'" target="_blank" rel="noopener">'+esc(it.repo)+'</a>':esc(it.repo);
    h+='<div class="repo"><strong><i style="background:'+it.color+'"></i>'+name+' · '+it.messages.length+'</strong><ul>';
    it.messages.slice(0,3).forEach(m=>h+='<li>'+esc(m)+'</li>');
    if(it.messages.length>3)h+='<li class="more">+ '+(it.messages.length-3)+' more</li>';
    h+='</ul></div>';
  }
  return h;
}
function show(i,ev){
  const d=DATA.perDay[i];tip.innerHTML=html(d);tip.classList.add('show');
  svg.classList.add('hover');svg.querySelectorAll('.bar').forEach(b=>b.classList.toggle('on',b.dataset.i==i));
  const vw=document.documentElement.clientWidth,vh=window.innerHeight,c=chart.getBoundingClientRect();
  const hit=svg.querySelector('.hit[data-i="'+i+'"]').getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight,g=12;
  let x,y;
  if(hit.right+g+w<=vw-8){x=hit.right+g;y=c.top+8;}
  else if(hit.left-g-w>=8){x=hit.left-g-w;y=c.top+8;}
  else{x=(vw-w)/2;y=c.bottom+8;if(y+h>vh-8)y=Math.max(8,c.top-h-8);}
  y=Math.max(8,Math.min(y,vh-h-8));
  tip.style.left=x+'px';tip.style.top=y+'px';
}
function hide(){if(pinned!==null)return;tip.classList.remove('show');svg.classList.remove('hover');}
svg.querySelectorAll('.hit').forEach(h=>{
  h.addEventListener('mouseenter',e=>{if(pinned===null)show(+h.dataset.i,e)});
  h.addEventListener('mouseleave',hide);
  h.addEventListener('click',e=>{e.stopPropagation();const i=+h.dataset.i;if(pinned===i){pinned=null;tip.classList.remove('pinned');hide();return;}pinned=i;tip.classList.add('pinned');show(i,e);});
});
window.addEventListener('scroll',()=>{pinned=null;tip.classList.remove('pinned');hide();},{passive:true});
chart.addEventListener('scroll',()=>{pinned=null;tip.classList.remove('pinned');hide();},{passive:true});
document.addEventListener('click',e=>{if(!tip.contains(e.target)){pinned=null;tip.classList.remove('pinned');hide();}});
</script>
</body></html>
`;
}

// ── main ─────────────────────────────────────────────────────────────────────
const raw = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : await collect();
const data = shape(raw);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'activity-90d.svg'), renderSvg(data));
fs.writeFileSync(path.join(OUT, 'index.html'), renderHtml(data));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
console.log(`${data.total} commits, ${data.activeDays} active days, ${data.repos.length} repos -> ${OUT}`);
