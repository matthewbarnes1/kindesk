// KinDesk — mission control for taking care of Mom (family caregiving coordination)
const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/kindesk-data' : path.join(__dirname, '..', 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'kindesk.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS families (slug TEXT PRIMARY KEY, care_name TEXT NOT NULL, notes TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS meds (id INTEGER PRIMARY KEY AUTOINCREMENT, fam TEXT NOT NULL, name TEXT NOT NULL, dose TEXT DEFAULT '', schedule TEXT DEFAULT '', refill TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS appts (id INTEGER PRIMARY KEY AUTOINCREMENT, fam TEXT NOT NULL, what TEXT NOT NULL, whenat TEXT NOT NULL, who TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, fam TEXT NOT NULL, title TEXT NOT NULL, assignee TEXT DEFAULT '', status TEXT DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS docs (id INTEGER PRIMARY KEY AUTOINCREMENT, fam TEXT NOT NULL, item INTEGER NOT NULL, status TEXT DEFAULT 'missing', location TEXT DEFAULT '', UNIQUE(fam, item));
CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY AUTOINCREMENT, fam TEXT NOT NULL, author TEXT DEFAULT '', note TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
`);

const DOC_ITEMS = [
  'Power of attorney (financial)',
  'Healthcare proxy / advance directive',
  'Insurance cards (health, Medicare/Medigap, LTC)',
  'Current medication list (shared with all doctors)',
  'Physician & pharmacy contact sheet',
  'Financial accounts & bill-pay overview',
  'House keys / access plan for emergencies',
];
const DOC_STATUSES = ['missing', 'in progress', 'secured'];

const q = {
  fam: db.prepare('SELECT * FROM families WHERE slug=?'),
  newFam: db.prepare('INSERT INTO families (slug, care_name, notes) VALUES (?,?,?)'),
  meds: db.prepare('SELECT * FROM meds WHERE fam=? ORDER BY id'),
  addMed: db.prepare('INSERT INTO meds (fam, name, dose, schedule, refill) VALUES (?,?,?,?,?)'),
  appts: db.prepare('SELECT * FROM appts WHERE fam=? ORDER BY whenat'),
  addAppt: db.prepare('INSERT INTO appts (fam, what, whenat, who) VALUES (?,?,?,?)'),
  tasks: db.prepare('SELECT * FROM tasks WHERE fam=? ORDER BY status DESC, id DESC'),
  addTask: db.prepare('INSERT INTO tasks (fam, title, assignee) VALUES (?,?,?)'),
  taskStatus: db.prepare('UPDATE tasks SET status=?, assignee=CASE WHEN ?<>\'\' THEN ? ELSE assignee END WHERE id=? AND fam=?'),
  docs: db.prepare('SELECT * FROM docs WHERE fam=?'),
  setDoc: db.prepare(`INSERT INTO docs (fam, item, status, location) VALUES (?,?,?,?) ON CONFLICT(fam,item) DO UPDATE SET status=excluded.status, location=excluded.location`),
  updates: db.prepare('SELECT * FROM updates WHERE fam=? ORDER BY id DESC LIMIT 30'),
  addUpdate: db.prepare('INSERT INTO updates (fam, author, note) VALUES (?,?,?)'),
};

function seed() {
  if (q.fam.get('demo')) return;
  q.newFam.run('demo', 'Mom (Eleanor, 81)', 'Lives alone in Riverdale. Mild arthritis, AFib. Prefers morning calls. Neighbor Carol has a spare key.');
  q.addMed.run('demo', 'Eliquis', '5 mg', 'Morning & evening', '2026-07-24');
  q.addMed.run('demo', 'Lisinopril', '10 mg', 'Morning', '2026-08-02');
  q.addMed.run('demo', 'Vitamin D', '2000 IU', 'Morning', '');
  q.addAppt.run('demo', 'Cardiology follow-up (Dr. Osei)', '2026-07-22 10:30', 'Sarah');
  q.addAppt.run('demo', 'Eye exam — new glasses', '2026-07-29 14:00', '');
  q.addTask.run('demo', 'Fix the loose stair rail before winter', 'Mike');
  q.addTask.run('demo', 'Set up pharmacy auto-refill for Eliquis', 'Sarah');
  q.addTask.run('demo', 'Find companion for Tuesday afternoons', '');
  db.prepare(`UPDATE tasks SET status='done' WHERE fam='demo' AND title LIKE 'Set up pharmacy%'`).run();
  q.setDoc.run('demo', 0, 'secured', 'Blue folder, Dad’s desk drawer');
  q.setDoc.run('demo', 1, 'in progress', 'Draft with attorney — signing 7/25');
  q.setDoc.run('demo', 2, 'secured', 'Photos in family album + originals in wallet');
  q.setDoc.run('demo', 3, 'secured', 'Printed on fridge + shared here');
  q.addUpdate.run('demo', 'Sarah', 'Called Mom this morning — sounding great, walked to the market with Carol. BP cuff readings all normal this week.');
  q.addUpdate.run('demo', 'Mike', 'Home visit Sunday: changed furnace filter, checked smoke alarms. Stair rail needs a longer bracket — ordered.');
}
seed();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TODAY = () => new Date().toISOString().slice(0, 10);
const CSS = `
:root{--bg:#fdf8f3;--panel:#fff;--line:#efe2d4;--ink:#33261c;--dim:#8a7362;--coral:#e0582f;--coral-dark:#8f3013;--soft:#fce9e1;--green:#2e7d54;--green-soft:#e5f3ec;--red:#c0392b;--red-soft:#fae7e4;--amber:#b7791f;--amber-soft:#fbf1dc;--font:"Avenir Next","Segoe UI",-apple-system,Helvetica,Arial,sans-serif;--serif:Georgia,"Times New Roman",serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font);line-height:1.6}
a{color:var(--coral);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:980px;margin:0 auto;padding:0 22px}
nav{background:#fffdf9;border-bottom:1px solid var(--line)}nav .wrap{display:flex;align-items:center;gap:22px;height:60px}
.logo{font-weight:700;font-size:1.2rem;color:var(--ink);display:flex;align-items:center;gap:10px;font-family:var(--serif)}.logo:hover{text-decoration:none}
.mark{width:27px;height:27px;border-radius:50%;background:var(--coral);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:.95rem}
nav a.nl{color:var(--dim)}.spacer{flex:1}
.btn{display:inline-block;background:var(--coral);color:#fff;font-weight:700;padding:10px 18px;border-radius:99px;border:none;font-size:.95rem;cursor:pointer;font-family:var(--font)}
.btn:hover{filter:brightness(1.08);text-decoration:none}.btn.ghost{background:transparent;border:1.5px solid var(--line);color:var(--ink)}.btn.small{padding:6px 14px;font-size:.85rem}
.hero{padding:76px 0 60px;text-align:center}
.hero h1{font-family:var(--serif);font-size:2.9rem;line-height:1.12;margin:0 auto 18px;max-width:680px}.hero h1 em{color:var(--coral);font-style:italic}
.hero p{color:var(--dim);font-size:1.14rem;max-width:620px;margin:0 auto 26px}
.statrow{display:flex;gap:44px;flex-wrap:wrap;justify-content:center;margin-top:34px}.statrow b{display:block;font-size:1.5rem;color:var(--coral)}.statrow span{color:var(--dim);font-size:.87rem}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:24px;margin-top:18px}.panel h3{margin-top:0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px;margin-top:24px}
.kicker{text-transform:uppercase;letter-spacing:.13em;font-size:.74rem;font-weight:700;color:var(--coral);margin:38px 0 6px}
h2.t{font-family:var(--serif);font-size:1.85rem;margin:0 0 10px}
input,select,textarea{width:100%;padding:10px 12px;border:1.5px solid var(--line);border-radius:9px;font-size:.95rem;font-family:var(--font);background:#fff;color:var(--ink)}
textarea{min-height:80px;resize:vertical}input:focus,select:focus,textarea:focus{outline:none;border-color:var(--coral)}
label.f{display:block;font-weight:700;font-size:.85rem;margin:12px 0 5px;color:var(--dim)}
table{width:100%;border-collapse:collapse;font-size:.92rem}
th{text-align:left;color:var(--dim);font-size:.74rem;text-transform:uppercase;letter-spacing:.06em;padding:8px 10px;border-bottom:1.5px solid var(--line)}
td{padding:10px;border-bottom:1px solid var(--line);vertical-align:top}
.tag{display:inline-block;padding:2px 11px;border-radius:99px;font-size:.75rem;font-weight:700}
.tag.green{background:var(--green-soft);color:var(--green)}.tag.red{background:var(--red-soft);color:var(--red)}.tag.amber{background:var(--amber-soft);color:var(--amber)}.tag.coral{background:var(--soft);color:var(--coral)}.tag.dim{background:#f5ede4;color:var(--dim)}
.update{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-top:10px}
.update .who{font-weight:700;font-size:.86rem}.update .when{color:var(--dim);font-size:.78rem}
.footer{color:var(--dim);font-size:.85rem;border-top:1px solid var(--line);margin-top:70px;padding:30px 0;text-align:center}
pre.doc{background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:18px;white-space:pre-wrap;font-family:var(--font);font-size:.9rem;line-height:1.6}
@media(max-width:640px){.hero h1{font-size:2.2rem}}`;
const page = (title, body, fam) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<meta name="description" content="KinDesk — mission control for taking care of Mom. Meds, appointments, documents, and family teamwork in one calm place. For the 63 million Americans caring for someone they love.">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='11' fill='%23e0582f'/><path d='M12 18s-5.5-3.4-5.5-7A3.2 3.2 0 0112 8.6 3.2 3.2 0 0117.5 11c0 3.6-5.5 7-5.5 7z' fill='white'/></svg>">
<style>${CSS}</style></head><body>
<nav><div class="wrap"><a class="logo" href="/"><span class="mark">♥</span>KinDesk</a>
${fam ? `<a class="nl" href="/f/${esc(fam)}">Family desk</a><a class="nl" href="/f/${esc(fam)}/brief">Family brief</a>` : ''}
<div class="spacer"></div><a class="nl" href="/whitepaper">Whitepaper</a><a class="btn small" href="/#start">Start your desk</a></div></nav>
${body}
<div class="footer"><div class="wrap"><b style="color:var(--ink)">KinDesk</b> — because "how's Mom doing?" deserves a better answer than a group chat. Demo: use example info, not real medical data; not medical advice; data may reset periodically. <a href="/f/demo">See a live family desk →</a></div></div></body></html>`;

const app = express();
app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => res.send(page('KinDesk — mission control for taking care of Mom', `
<div class="hero"><div class="wrap">
<h1>Taking care of Mom is a team sport.<br><em>Give the team a desk.</em></h1>
<p>63 million Americans are caring for an aging parent or loved one — most while working full-time, coordinating everything through group texts, sticky notes, and memory. KinDesk puts meds, appointments, documents, and who's-doing-what in one calm place the whole family shares.</p>
<a class="btn" href="#start">Start your family desk</a> &nbsp; <a class="btn ghost" href="/f/demo">See a live example</a>
<div class="statrow">
<div><b>63M</b><span>US family caregivers (AARP)</span></div>
<div><b>78%</b><span>juggle caregiving with a job</span></div>
<div><b>#1</b><span>2026 benefit gap employers name: caregiving</span></div>
</div></div></div>
<div class="wrap">
<div class="kicker">How it works</div><h2 class="t">Everything the 2 a.m. worry list contains, organized</h2>
<div class="grid">
<div class="panel"><h3>💊 Meds & appointments</h3><p style="color:var(--dim)">The current med list every doctor asks for, refill dates that don't sneak up, and appointments with a name attached to "who's taking her."</p></div>
<div class="panel"><h3>📁 The document drill</h3><p style="color:var(--dim)">POA, healthcare proxy, insurance cards — the seven documents every family needs, tracked from missing to secured, with where-it-lives notes.</p></div>
<div class="panel"><h3>🤝 Sibling teamwork</h3><p style="color:var(--dim)">A shared task board and a visit-notes feed, so Sarah in Seattle and Mike nearby see the same picture — and one shareable Family Brief for aunts, neighbors, and backup helpers.</p></div>
</div>
<div class="kicker">For employers</div><h2 class="t">The benefit your working caregivers actually need</h2>
<div class="panel"><p style="color:var(--dim);margin:0">Caregiving employees lose hours weekly to coordination chaos — and employers name caregiving support a top benefit gap for 2026. KinDesk ships as a benefit: a family desk for every employee who needs one, private by default, with zero admin overhead. <b style="color:var(--ink)">Pilot pricing: $3/employee/month.</b></p></div>
<div class="kicker" id="start">Start now</div><h2 class="t">Set up your family desk</h2>
<div class="panel" style="max-width:520px">
<form method="post" action="/families">
<label class="f">Who are you caring for? (name shown to family)</label><input name="care_name" required maxlength="60" placeholder="Mom (Eleanor, 81)">
<label class="f">Anything the family should know at a glance</label><textarea name="notes" maxlength="500" placeholder="Lives alone in Riverdale. Prefers morning calls. Neighbor Carol has a spare key."></textarea>
<p style="color:var(--dim);font-size:.85rem">You'll get a private family link to share with siblings. Free for families in beta; $8/mo after; employer plans at $3/employee/mo.</p>
<button class="btn">Create the desk</button></form></div></div>`)));

app.post('/families', (req, res) => {
  const name = (req.body.care_name || '').trim().slice(0, 60);
  if (!name) return res.redirect('/');
  const slug = crypto.randomBytes(5).toString('hex');
  q.newFam.run(slug, name, (req.body.notes || '').slice(0, 500));
  res.redirect(`/f/${slug}`);
});

function loadFam(req, res, next) {
  req.fam = q.fam.get(req.params.slug);
  if (!req.fam) return res.status(404).send(page('Not found', `<div class="wrap" style="padding-top:40px"><div class="panel">Family desk not found. <a href="/">Home</a></div></div>`));
  next();
}

app.get('/f/:slug', loadFam, (req, res) => {
  const f = req.fam;
  const meds = q.meds.all(f.slug), appts = q.appts.all(f.slug), tasks = q.tasks.all(f.slug), updates = q.updates.all(f.slug);
  const docs = Object.fromEntries(q.docs.all(f.slug).map(d => [d.item, d]));
  const today = TODAY();
  const soonRefills = meds.filter(m => m.refill && m.refill <= today.slice(0, 8) + String(Number(today.slice(8)) + 7).padStart(2, '0'));
  const unassigned = appts.filter(a => !a.who && a.whenat.slice(0, 10) >= today);
  res.send(page(`${f.care_name} · KinDesk`, `
<div class="wrap" style="padding-top:36px">
<div class="kicker">Family desk</div><h2 class="t">${esc(f.care_name)}</h2>
${f.notes ? `<p style="color:var(--dim);font-family:var(--serif);font-style:italic">${esc(f.notes)}</p>` : ''}
<p style="color:var(--dim);font-size:.9rem">Share this private link with family: <code>/f/${esc(f.slug)}</code> · Read-only version for the wider circle: <a href="/f/${esc(f.slug)}/brief">Family Brief</a></p>
${unassigned.length ? `<div class="panel" style="border-color:var(--amber)"><b style="color:var(--amber)">⚠ ${unassigned.length} upcoming appointment${unassigned.length > 1 ? 's' : ''} with nobody assigned</b> <span style="color:var(--dim)">— claim one below so it's covered.</span></div>` : ''}
<div class="panel"><h3>💊 Medications</h3>
${meds.length ? `<table><tr><th>Medication</th><th>Dose</th><th>Schedule</th><th>Next refill</th></tr>
${meds.map(m => `<tr><td><b>${esc(m.name)}</b></td><td>${esc(m.dose)}</td><td style="color:var(--dim)">${esc(m.schedule)}</td>
<td>${m.refill ? `${esc(m.refill)} ${soonRefills.includes(m) ? '<span class="tag amber">soon</span>' : ''}` : '<span class="tag dim">auto</span>'}</td></tr>`).join('')}</table>` : '<p style="color:var(--dim)">No medications listed.</p>'}
<form method="post" action="/f/${esc(f.slug)}/meds" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;align-items:flex-end">
<div style="flex:1;min-width:140px"><label class="f">Name</label><input name="name" required></div>
<div style="width:90px"><label class="f">Dose</label><input name="dose"></div>
<div style="min-width:140px"><label class="f">Schedule</label><input name="schedule" placeholder="Morning & evening"></div>
<div style="width:150px"><label class="f">Refill date</label><input name="refill" type="date"></div>
<button class="btn">Add</button></form></div>
<div class="panel"><h3>📅 Appointments</h3>
${appts.length ? `<table><tr><th>What</th><th>When</th><th>Who's taking her</th><th></th></tr>
${appts.map(a => `<tr><td><b>${esc(a.what)}</b></td><td style="color:var(--dim)">${esc(a.whenat)}</td>
<td>${a.who ? `<span class="tag green">${esc(a.who)}</span>` : '<span class="tag red">unassigned</span>'}</td>
<td>${!a.who ? `<form method="post" action="/f/${esc(f.slug)}/appt/${a.id}/claim" style="display:flex;gap:6px"><input name="who" placeholder="Your name" required style="width:110px;padding:5px 8px;font-size:.83rem"><button class="btn small">I'll take it</button></form>` : ''}</td></tr>`).join('')}</table>` : '<p style="color:var(--dim)">No appointments.</p>'}
<form method="post" action="/f/${esc(f.slug)}/appts" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;align-items:flex-end">
<div style="flex:1;min-width:170px"><label class="f">What</label><input name="what" required placeholder="Cardiology follow-up"></div>
<div style="min-width:170px"><label class="f">When</label><input name="whenat" type="datetime-local" required></div>
<div style="width:130px"><label class="f">Who (optional)</label><input name="who"></div>
<button class="btn">Add</button></form></div>
<div class="panel"><h3>📁 The document drill <span style="color:var(--dim);font-weight:400;font-size:.85rem">— ${DOC_ITEMS.filter((_, i) => docs[i]?.status === 'secured').length}/${DOC_ITEMS.length} secured</span></h3>
<table><tr><th>Document</th><th>Status</th><th>Where it lives</th><th>Update</th></tr>
${DOC_ITEMS.map((d, i) => {
  const cur = docs[i] || { status: 'missing', location: '' };
  return `<tr><td><b>${d}</b></td>
<td>${cur.status === 'secured' ? '<span class="tag green">secured</span>' : cur.status === 'in progress' ? '<span class="tag amber">in progress</span>' : '<span class="tag red">missing</span>'}</td>
<td style="color:var(--dim)">${esc(cur.location)}</td>
<td><form method="post" action="/f/${esc(f.slug)}/docs" style="display:flex;gap:6px;flex-wrap:wrap">
<input type="hidden" name="item" value="${i}">
<select name="status" style="width:120px;padding:5px 8px;font-size:.83rem">${DOC_STATUSES.map(s => `<option ${s === cur.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
<input name="location" placeholder="Where?" value="${esc(cur.location)}" style="width:150px;padding:5px 8px;font-size:.83rem">
<button class="btn small ghost">Save</button></form></td></tr>`;
}).join('')}</table></div>
<div class="panel"><h3>🤝 Task board</h3>
${tasks.length ? `<table><tr><th>Task</th><th>Owner</th><th>Status</th><th></th></tr>
${tasks.map(t => `<tr><td style="${t.status === 'done' ? 'color:var(--dim);text-decoration:line-through' : ''}"><b>${esc(t.title)}</b></td>
<td>${t.assignee ? `<span class="tag coral">${esc(t.assignee)}</span>` : '<span class="tag red">unclaimed</span>'}</td>
<td>${t.status === 'done' ? '<span class="tag green">done</span>' : '<span class="tag dim">open</span>'}</td>
<td>${t.status !== 'done' ? `<form method="post" action="/f/${esc(f.slug)}/task/${t.id}" style="display:flex;gap:6px">${!t.assignee ? `<input name="who" placeholder="Your name" style="width:100px;padding:5px 8px;font-size:.83rem">` : '<input type="hidden" name="who" value="">'}<button class="btn small" name="do" value="${t.assignee ? 'done' : 'claim'}">${t.assignee ? 'Mark done' : 'Claim'}</button></form>` : ''}</td></tr>`).join('')}</table>` : ''}
<form method="post" action="/f/${esc(f.slug)}/tasks" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;align-items:flex-end">
<div style="flex:1;min-width:200px"><label class="f">New task</label><input name="title" required placeholder="Fix the loose stair rail"></div>
<div style="width:140px"><label class="f">Owner (optional)</label><input name="assignee"></div>
<button class="btn">Add task</button></form></div>
<div class="panel"><h3>📝 Visit notes & updates</h3>
<form method="post" action="/f/${esc(f.slug)}/updates" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-bottom:6px">
<div style="width:130px"><label class="f">Your name</label><input name="author" required placeholder="Sarah"></div>
<div style="flex:1;min-width:220px"><label class="f">What's new?</label><input name="note" required maxlength="600" placeholder="Called this morning — sounding great…"></div>
<button class="btn">Post</button></form>
${updates.map(u => `<div class="update"><span class="who">${esc(u.author)}</span> <span class="when">· ${esc(u.created_at)} UTC</span><br>${esc(u.note)}</div>`).join('') || '<p style="color:var(--dim)">No updates yet.</p>'}
</div>
</div>`, f.slug));
});

app.get('/f/:slug/brief', loadFam, (req, res) => {
  const f = req.fam;
  const meds = q.meds.all(f.slug), appts = q.appts.all(f.slug), updates = q.updates.all(f.slug).slice(0, 5);
  res.send(page(`Family Brief · ${f.care_name}`, `
<div class="wrap" style="padding-top:44px;max-width:720px">
<div class="kicker">Family brief — read-only</div>
<h2 class="t" style="font-size:2.2rem">${esc(f.care_name)}</h2>
${f.notes ? `<p style="font-family:var(--serif);font-style:italic;font-size:1.05rem">${esc(f.notes)}</p>` : ''}
<div class="panel"><h3>Current medications</h3>${meds.length ? `<table>${meds.map(m => `<tr><td><b>${esc(m.name)}</b> ${esc(m.dose)}</td><td style="color:var(--dim)">${esc(m.schedule)}</td></tr>`).join('')}</table>` : '<p style="color:var(--dim)">None listed.</p>'}
<p style="color:var(--dim);font-size:.85rem;margin-bottom:0">Print this page for doctor visits — it's the med list every intake form asks for.</p></div>
<div class="panel"><h3>Upcoming appointments</h3>${appts.length ? `<table>${appts.map(a => `<tr><td><b>${esc(a.what)}</b></td><td style="color:var(--dim)">${esc(a.whenat)}</td><td>${a.who ? esc(a.who) + ' is taking her' : 'ride needed'}</td></tr>`).join('')}</table>` : '<p style="color:var(--dim)">None scheduled.</p>'}</div>
<div class="panel"><h3>Latest from the family</h3>${updates.map(u => `<div class="update"><span class="who">${esc(u.author)}</span> <span class="when">· ${esc(u.created_at.slice(0, 10))}</span><br>${esc(u.note)}</div>`).join('') || '<p style="color:var(--dim)">No updates.</p>'}</div>
<p style="color:var(--dim);font-size:.85rem">This is a read-only brief for the wider care circle. The full desk (documents, tasks) stays with the family.</p>
</div>`, f.slug));
});

app.post('/f/:slug/meds', loadFam, (req, res) => {
  if ((req.body.name || '').trim()) q.addMed.run(req.fam.slug, req.body.name.trim().slice(0, 60), (req.body.dose || '').slice(0, 30), (req.body.schedule || '').slice(0, 60), (req.body.refill || '').slice(0, 10));
  res.redirect(`/f/${req.fam.slug}`);
});
app.post('/f/:slug/appts', loadFam, (req, res) => {
  if ((req.body.what || '').trim() && req.body.whenat) q.addAppt.run(req.fam.slug, req.body.what.trim().slice(0, 100), req.body.whenat.slice(0, 16).replace('T', ' '), (req.body.who || '').slice(0, 40));
  res.redirect(`/f/${req.fam.slug}`);
});
app.post('/f/:slug/appt/:id/claim', loadFam, (req, res) => {
  if ((req.body.who || '').trim()) db.prepare('UPDATE appts SET who=? WHERE id=? AND fam=?').run(req.body.who.trim().slice(0, 40), Number(req.params.id), req.fam.slug);
  res.redirect(`/f/${req.fam.slug}`);
});
app.post('/f/:slug/tasks', loadFam, (req, res) => {
  if ((req.body.title || '').trim()) q.addTask.run(req.fam.slug, req.body.title.trim().slice(0, 120), (req.body.assignee || '').slice(0, 40));
  res.redirect(`/f/${req.fam.slug}`);
});
app.post('/f/:slug/task/:id', loadFam, (req, res) => {
  const who = (req.body.who || '').trim().slice(0, 40);
  if (req.body.do === 'done') q.taskStatus.run('done', '', '', Number(req.params.id), req.fam.slug);
  else if (who) q.taskStatus.run('open', who, who, Number(req.params.id), req.fam.slug);
  res.redirect(`/f/${req.fam.slug}`);
});
app.post('/f/:slug/docs', loadFam, (req, res) => {
  const i = Number(req.body.item);
  if (i >= 0 && i < DOC_ITEMS.length && DOC_STATUSES.includes(req.body.status)) q.setDoc.run(req.fam.slug, i, req.body.status, (req.body.location || '').slice(0, 120));
  res.redirect(`/f/${req.fam.slug}`);
});
app.post('/f/:slug/updates', loadFam, (req, res) => {
  if ((req.body.note || '').trim() && (req.body.author || '').trim()) q.addUpdate.run(req.fam.slug, req.body.author.trim().slice(0, 40), req.body.note.trim().slice(0, 600));
  res.redirect(`/f/${req.fam.slug}`);
});

const WHITEPAPER = `KINDESK — WHITEPAPER
Mission control for taking care of Mom · July 2026

THE PROBLEM
63 million Americans — nearly 1 in 4 adults — now provide care for an aging parent, spouse, or loved one (AARP, 2025), and the demographic curve guarantees the number only grows. Most caregivers work full-time; the "sandwich generation" cares in both directions at once. The infrastructure for this massive, unpaid workforce is a group text, a fridge med list, a folder "somewhere at Dad's", and one over-functioning sibling who holds the whole system in her head.
The costs are concrete: missed refills and double-booked appointments; the POA that doesn't exist the day it's suddenly needed; the out-of-town sibling who wants to help but can't see what's needed; and at work, hours lost weekly to coordination — which is why employers now rank caregiving support among the top benefit gaps for 2026 (HR Dive; Employee Benefit News).

THE SOLUTION
KinDesk is one calm, shared desk per family: the current medication list (the artifact every doctor visit asks for), refill dates that don't sneak up; appointments with "who's taking her" attached and unassigned ones flagged; the document drill — seven essentials (POA, healthcare proxy, insurance, med list, contacts, finances, emergency access) tracked from missing to secured with where-it-lives notes; a sibling task board with claim buttons; a visit-notes feed so everyone sees the same picture; and one read-only Family Brief link for the wider circle — printable as the med list at intake.
Deliberately not medical: no diagnoses, no monitoring hardware, no HIPAA surface in the core product. KinDesk organizes the family's own information.

WHY NOW
The caregiving population is at an all-time high and rising; employers are actively shopping for caregiving benefits in 2026; and the coordination layer is unclaimed — care marketplaces (Care.com) find helpers, eldercare navigation (Wellthy-style) sells human case managers at enterprise prices, but the family's own daily operating system is a group chat.

MARKET
Direct: tens of millions of caregiving households; $8/mo consumer. Employer channel: caregiving benefits at $3/employee/mo — a 5,000-employee company is $180k ARR; benefits brokers actively source this category. Adjacent expansion: eldercare attorneys and financial advisors gifting desks to clients.

BUSINESS MODEL
Free single-family beta → $8/mo family plan → employer benefit at $3/employee/mo with private-by-default desks. Growth loop: every desk is shared with 2–6 relatives who see the product weekly.

SOURCES
- AARP (2025): Caregiving in the US — aarp.org/pri/topics/ltss/family-caregiving/caregiving-in-the-us-2025/
- HR Dive (2026): caregiving benefits at a fever pitch — hrdive.com/news/sandwich-generation-needs-caregiving-benefits/802864/
- Employee Benefit News (2026): easing strain on sandwich caregivers — benefitnews.com/news/ease-strain-on-sandwich-caregivers-with-these-benefit-categories
KinDesk organizes family-entered information and is not medical advice or a medical record.`;

app.get('/whitepaper', (req, res) => res.send(page('Whitepaper · KinDesk', `<div class="wrap" style="padding-top:36px;max-width:760px"><div class="panel"><pre class="doc">${esc(WHITEPAPER)}</pre></div></div>`)));
app.use((req, res) => res.status(404).send(page('Not found', `<div class="wrap" style="padding-top:60px"><div class="panel">Page not found. <a href="/">Home</a></div></div>`)));

if (require.main === module) app.listen(process.env.PORT || 3023, () => console.log('KinDesk on :' + (process.env.PORT || 3023)));
module.exports = app;
