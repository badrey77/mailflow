// MailFlow — single page app (no build step). Hash routes: #/inbox, #/task/1, #/intake, #/storage, #/doc/1, #/processes, #/instance/<id>, #/admin
const $app = document.getElementById('app');
let me = null;
let groupsInfo = { roles: [], departments: [] };

// ---------------- helpers ----------------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const has = (...g) => me && g.some((x) => me.groups.includes(x));
const fmtDate = (s) => (s ? new Date(s.replace(' ', 'T') + (s.includes('Z') || s.length <= 10 ? '' : 'Z')).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtDay = (s) => (s ? new Date(s.slice(0, 10) + 'T12:00:00').toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
const ago = (s) => {
  const ms = Date.now() - new Date(s.replace(' ', 'T') + 'Z').getTime();
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};
const size = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const deptName = (id) => groupsInfo.departments.find((d) => d.id === id)?.name || id || '';
const statusPill = (s) => ({ intake: '<span class="pill warn">New</span>', in_progress: '<span class="pill brand">In progress</span>', archived: '<span class="pill ok">Archived</span>', cancelled: '<span class="pill bad">Cancelled</span>', running: '<span class="pill brand">Running</span>', completed: '<span class="pill ok">Completed</span>', failed: '<span class="pill bad">Failed</span>', open: '<span class="pill warn">Open</span>' }[s] || `<span class="pill">${esc(s)}</span>`);
const prioPill = (p) => (p === 'high' ? ' <span class="pill bad">High</span>' : p === 'low' ? ' <span class="pill">Low</span>' : '');
const DOC_TYPES = { invoice: 'Invoice', contract: 'Contract', letter: 'Letter', official: 'Official / authority', hr: 'HR / personnel', advertising: 'Advertising', other: 'Other' };
const typeName = (t) => DOC_TYPES[t] || t || '—';

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 4200);
}

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', ...opts };
  if (opts.body && !(opts.body instanceof FormData)) {
    init.headers = { 'content-type': 'application/json', ...(opts.headers || {}) };
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(`/api${path}`, init);
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (res.status === 401 && path !== '/login') { me = null; renderLogin(); throw new Error('Signed out'); }
  if (!res.ok) throw Object.assign(new Error(data?.error || res.statusText), { data, status: res.status });
  return data;
}

function modal(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener('mousedown', (e) => e.target === bg && bg.remove());
  document.body.append(bg);
  onMount?.(bg.querySelector('.modal'), () => bg.remove());
}

// ---------------- auth ----------------
function renderLogin() {
  $app.innerHTML = `
  <div class="login"><form class="card" id="loginForm">
    <div class="logo">${logoSvg('#234e52')} MailFlow</div>
    <div class="field"><label class="l">Username</label><input type="text" name="username" autocomplete="username" autofocus required></div>
    <div class="field"><label class="l">Password</label><input type="password" name="password" autocomplete="current-password" required></div>
    <button class="btn primary" style="width:100%;justify-content:center">Sign in</button>
    <div class="err small" id="loginErr" style="color:var(--bad);margin-top:10px"></div>
    <div class="hint">Demo accounts (password <b>password</b>): scan, clerk, finance, hr, legal. Admin: admin / the ADMIN_PASSWORD you configured.</div>
  </form></div>`;
  document.getElementById('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    try {
      me = await api('/login', { method: 'POST', body: fd });
      await boot();
    } catch (err) { document.getElementById('loginErr').textContent = err.message; }
  };
}

const logoSvg = (bg = 'rgba(255,255,255,.14)') => `<svg width="28" height="28" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${bg}"/><path d="M7 11h18v11H7z" fill="none" stroke="#fff" stroke-width="2"/><path d="M7 11l9 7 9-7" fill="none" stroke="#fff" stroke-width="2"/></svg>`;

// ---------------- shell ----------------
async function renderShell(active, inner) {
  let stats = { myTasks: 0, groupTasks: 0 };
  try { stats = await api('/stats'); } catch {}
  const nav = [
    ['inbox', 'My work', stats.myTasks + stats.groupTasks],
    has('scanner', 'admin') && ['intake', 'Scan & upload'],
    ['storage', 'Storage'],
    has('admin', 'clerk') && ['processes', 'Processes'],
    has('admin') && ['admin', 'Users & departments'],
  ].filter(Boolean);
  const roleNames = me.groups.map((g) => (groupsInfo.roles.includes(g) ? g : deptName(g))).join(' · ');
  $app.innerHTML = `
  <div class="shell">
    <aside class="side">
      <div class="logo">${logoSvg()} MailFlow</div>
      <nav class="nav">${nav.map(([k, l, n]) => `<a href="#/${k}" class="${active === k ? 'active' : ''}">${l}${n ? `<span class="badge">${n}</span>` : ''}</a>`).join('')}</nav>
      <div class="me"><div class="name">${esc(me.name)}</div><div class="groups">${esc(roleNames)}</div>
        <button id="pwBtn">Password</button><button id="logoutBtn">Sign out</button></div>
    </aside>
    <main class="main" id="main">${inner}</main>
  </div>`;
  document.getElementById('logoutBtn').onclick = async () => { await api('/logout', { method: 'POST' }); me = null; location.hash = ''; renderLogin(); };
  document.getElementById('pwBtn').onclick = changePassword;
  return { stats, main: document.getElementById('main') };
}

function changePassword() {
  modal(`<h2>Change password</h2><form id="pw">
    <div class="field"><label class="l">Current password</label><input type="password" name="current" required></div>
    <div class="field"><label class="l">New password</label><input type="password" name="next" minlength="6" required></div>
    <div class="btns"><button class="btn primary">Save</button></div></form>`, (m, close) => {
    m.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/me/password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Password changed', 'ok'); close(); } catch (err) { toast(err.message, 'bad'); }
    };
  });
}

// ---------------- inbox ----------------
async function viewInbox(params) {
  const tab = params.get('tab') || 'mine';
  const { stats, main } = await renderShell('inbox', '');
  const tabs = [['mine', 'Assigned to me', stats.myTasks], ['group', 'Available to claim', stats.groupTasks], ['done', 'Completed by me']];
  if (has('admin')) tabs.push(['all', 'All open tasks']);
  const query = { mine: 'scope=mine', group: 'scope=group', done: 'scope=mine&status=completed', all: 'scope=all' }[tab];
  const tasks = await api(`/tasks?${query}`);
  main.innerHTML = `
    <div class="page-head"><div><h1>Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${esc(me.name.split(' ')[0])}</h1>
      <div class="sub">Tasks waiting for you and your groups.</div></div></div>
    <div class="stats">
      <div class="stat"><div class="n">${stats.myTasks}</div><div class="l">Assigned to me</div></div>
      <div class="stat"><div class="n">${stats.groupTasks}</div><div class="l">Open for my groups</div></div>
      <div class="stat"><div class="n">${stats.inProgress}</div><div class="l">Documents in progress</div></div>
      <div class="stat"><div class="n">${stats.archivedThisMonth}</div><div class="l">Archived this month</div></div>
    </div>
    <div class="card">
      <div class="tabs">${tabs.map(([k, l, n]) => `<a href="#/inbox?tab=${k}" class="${tab === k ? 'active' : ''}">${l}${n !== undefined ? `<span class="count">${n}</span>` : ''}</a>`).join('')}</div>
      ${tasks.length ? `<table class="list"><thead><tr><th>Task</th><th>Document</th><th>Sender</th><th>Group</th><th>${tab === 'done' ? 'Completed' : 'Waiting since'}</th>${tab !== 'done' ? '<th></th>' : ''}</tr></thead><tbody>
      ${tasks.map((t) => `<tr class="click" data-href="#/task/${t.id}">
        <td><b>${esc(t.name)}</b>${prioPill(t.doc?.priority)}</td>
        <td><span class="mono">${esc(t.doc?.ref)}</span><div class="small muted">${esc(t.doc?.title)}</div></td>
        <td>${esc(t.doc?.sender || '—')}</td>
        <td>${esc(groupsInfo.roles.includes(t.group) ? t.group : deptName(t.group))}${t.assignee && tab === 'all' ? `<div class="small muted">→ ${esc(t.assignee)}</div>` : ''}</td>
        <td class="small">${tab === 'done' ? fmtDate(t.completedAt) : ago(t.createdAt)}</td>
        ${tab === 'group' ? `<td><button class="btn small" data-claim="${t.id}">Claim</button></td>` : tab !== 'done' ? '<td></td>' : ''}
      </tr>`).join('')}</tbody></table>`
      : `<div class="empty">${tab === 'mine' ? 'Nothing assigned to you. Have a look at <a href="#/inbox?tab=group">tasks available to claim</a>.' : 'No tasks here.'}</div>`}
    </div>`;
  main.querySelectorAll('[data-claim]').forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    try { await api(`/tasks/${b.dataset.claim}/claim`, { method: 'POST' }); location.hash = `#/task/${b.dataset.claim}`; } catch (err) { toast(err.message, 'bad'); }
  });
  bindRowLinks(main);
}

function bindRowLinks(root) {
  root.querySelectorAll('tr[data-href]').forEach((tr) => tr.onclick = () => (location.hash = tr.dataset.href));
}

// ---------------- document preview ----------------
function previewHtml(doc) {
  const url = `/api/documents/${doc.id}/file?v=${encodeURIComponent(doc.sha256 || doc.size)}`;
  if (doc.mime === 'application/pdf') return `<iframe src="${url}#view=FitH" title="Document preview"></iframe>`;
  if (/^image\/(png|jpeg|gif|webp)$/.test(doc.mime)) return `<img src="${url}" alt="Scanned document">`;
  if (doc.mime === 'text/plain') return `<iframe src="${url}" title="Document preview"></iframe>`;
  return `<div class="nopreview">No browser preview for this file type (${esc(doc.mime)}).<br><br><a class="btn" href="${url}&download=1">Download</a></div>`;
}

function historyHtml(history) {
  const label = {
    'document.ingested': (h) => `Scanned in${h.detail?.note ? ` — “${esc(h.detail.note)}”` : ''}`,
    'instance.started': () => 'Workflow started',
    'task.created': (h) => `Waiting for <b>${esc(h.detail)}</b>`,
    'task.claimed': (h) => `Claimed <b>${esc(h.detail)}</b>`,
    'task.released': (h) => `Released <b>${esc(h.detail)}</b>`,
    'task.assigned': (h) => `Assigned to ${esc(h.detail?.to || 'nobody')}`,
    'task.completed': (h) => `Completed <b>${esc(h.detail)}</b>`,
    'document.rescanned': () => 'Uploaded a new scan',
    'document.updated': () => 'Edited the index data',
    'document.archived': (h) => `Filed in storage <span class="mono small">${esc(h.detail?.path)}</span>`,
    'instance.cancelled': () => 'Workflow cancelled',
    comment: (h) => `Comment<div class="quote">${esc(h.detail)}</div>`,
  };
  return `<ul class="timeline">${history.map((h) => `<li class="${h.action === 'comment' ? 'comment' : h.action.endsWith('archived') || h.action === 'task.completed' ? 'done' : ''}">
    <div class="when">${fmtDate(h.at)}${h.actor ? ` · ${esc(h.actor_name || h.actor)}` : ''}</div>
    <div>${(label[h.action] || (() => esc(h.action)))(h)}</div></li>`).join('')}</ul>`;
}

function metaHtml(d) {
  const md = d.metadata || {};
  const rows = [
    ['Reference', `<span class="mono">${esc(d.ref)}</span>`],
    ['Type', esc(typeName(md.docType))],
    ['Sender', esc(md.sender)],
    ['Subject', esc(md.subject)],
    ['Received', esc(fmtDay(md.receivedDate))],
    ['Sender ref.', esc(md.reference)],
    ['Department', esc(deptName(md.department))],
    ['Tags', esc(md.tags)],
    ['Action taken', esc(md.actionTaken)],
    ['Retention', md.retentionYears ? (md.retentionYears === 'permanent' ? 'Permanent' : `${esc(md.retentionYears)} years`) : ''],
    ['File', `${esc(d.filename)} · ${size(d.size)}`],
    ['Scanned by', `${esc(d.uploadedBy)} · ${fmtDate(d.createdAt)}`],
  ].filter(([, v]) => v);
  return `<dl class="meta">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

// ---------------- dynamic forms ----------------
const visible = (cond, values) => !cond || Object.entries(cond).every(([k, v]) => (Array.isArray(v) ? v.includes(values[k]) : values[k] === v));

function fieldHtml(f, value, readonly) {
  const req = f.required ? '<span class="req">*</span>' : '';
  const id = `f_${f.name}`;
  if (readonly) {
    const shown = f.options ? (f.options.find((o) => String(o.value) === String(value))?.label ?? value) : value;
    return `<label class="l">${esc(f.label)}</label><div class="readonly-value">${esc(shown ?? '—')}</div>`;
  }
  const v = value ?? (f.default === 'today' ? new Date().toISOString().slice(0, 10) : f.default ?? '');
  switch (f.type) {
    case 'textarea': return `<label class="l" for="${id}">${esc(f.label)}${req}</label><textarea id="${id}" name="${f.name}" placeholder="${esc(f.placeholder)}">${esc(v)}</textarea>`;
    case 'select': return `<label class="l" for="${id}">${esc(f.label)}${req}</label><select id="${id}" name="${f.name}"><option value="">— choose —</option>${f.options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(v) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    case 'radio': return `<label class="l">${esc(f.label)}${req}</label>${f.options.map((o) => `<label class="radio ${String(o.value) === String(v) ? 'checked' : ''}"><input type="radio" name="${f.name}" value="${esc(o.value)}" ${String(o.value) === String(v) ? 'checked' : ''}> <span>${esc(o.label)}</span></label>`).join('')}`;
    case 'checkbox': return `<label class="radio"><input type="checkbox" name="${f.name}" ${v === true || v === 'true' ? 'checked' : ''}> <span>${esc(f.label)}</span></label>`;
    case 'date': return `<label class="l" for="${id}">${esc(f.label)}${req}</label><input type="date" id="${id}" name="${f.name}" value="${esc(v)}">`;
    case 'file': return `<label class="l" for="${id}">${esc(f.label)}${req}</label><input type="file" id="${id}" name="${f.name}" accept=".pdf,.png,.jpg,.jpeg,.tif,.tiff,.gif,.webp">`;
    default: return `<label class="l" for="${id}">${esc(f.label)}${req}</label><input type="text" id="${id}" name="${f.name}" value="${esc(v)}" placeholder="${esc(f.placeholder)}">`;
  }
}

function renderForm(container, form, values, readonly) {
  container.innerHTML = form.fields.filter((f) => !(readonly && (f.type === 'file' || f.comment)))
    .map((f) => `<div class="field" data-field="${f.name}">${fieldHtml(f, values[f.name], readonly)}<div class="err"></div></div>`).join('');
  const read = () => {
    const out = {};
    for (const el of container.querySelectorAll('input,select,textarea')) {
      if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; } else if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type !== 'file') out[el.name] = el.value;
    }
    return out;
  };
  const refresh = () => {
    const vals = readonly ? values : read();
    for (const f of form.fields) {
      const box = container.querySelector(`[data-field="${f.name}"]`);
      if (!box) continue;
      box.style.display = visible(f.showIf, vals) ? '' : 'none';
      const lbl = box.querySelector('label.l');
      if (lbl && f.requiredIf && !readonly) {
        lbl.querySelector('.req')?.remove();
        if (visible(f.requiredIf, vals)) lbl.insertAdjacentHTML('beforeend', '<span class="req">*</span>');
      }
    }
    container.querySelectorAll('.radio').forEach((r) => r.classList.toggle('checked', !!r.querySelector('input:checked')));
  };
  container.addEventListener('input', (e) => { const b = e.target.closest('.field'); if (b) { b.classList.remove('invalid'); b.querySelector('.err').textContent = ''; } refresh(); });
  container.addEventListener('change', refresh);
  refresh();
  return {
    values: read,
    showErrors(errs = {}) {
      container.querySelectorAll('.field').forEach((b) => { b.classList.remove('invalid'); b.querySelector('.err').textContent = ''; });
      for (const [k, msg] of Object.entries(errs)) {
        const b = container.querySelector(`[data-field="${k}"]`);
        if (b) { b.classList.add('invalid'); b.querySelector('.err').textContent = msg; }
      }
      container.querySelector('.invalid')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    file: () => container.querySelector('input[type=file]')?.files?.[0],
  };
}

// ---------------- task screen ----------------
async function viewTask(id) {
  const { main } = await renderShell('inbox', '<div class="muted">Loading…</div>');
  const t = await api(`/tasks/${id}`);
  const doc = t.doc ? await api(`/documents/${t.doc.id}`) : null;
  const mine = t.assignee === me.username;
  const claimable = t.status === 'open' && !t.assignee && t.canWork;
  main.innerHTML = `
    <div class="crumb"><a href="#/inbox">My work</a> › ${esc(t.name)}</div>
    <div class="page-head"><div><h1>${esc(t.name)} ${statusPill(t.status)}</h1>
      <div class="sub">${doc ? `<a href="#/doc/${doc.id}" class="mono">${esc(doc.ref)}</a> · ${esc(doc.title)}` : ''}</div></div>
      <div class="btns">
        ${claimable ? '<button class="btn" id="claim">Claim</button>' : ''}
        ${t.status === 'open' && mine ? '<button class="btn" id="unclaim">Release</button>' : ''}
        ${t.status === 'open' && has('admin') ? '<button class="btn" id="assign">Assign…</button>' : ''}
      </div></div>
    <div class="work">
      <div class="preview">${doc ? previewHtml(doc) : ''}</div>
      <div>
        <div class="card">
          <div class="small muted" style="margin-bottom:12px">Group <b>${esc(groupsInfo.roles.includes(t.group) ? t.group : deptName(t.group))}</b> ·
            ${t.assignee ? `assigned to <b>${esc(t.assignee)}</b>` : 'not claimed'} · created ${ago(t.createdAt)}</div>
          ${t.shown.length ? `<div class="shown">${t.shown.map((s) => `<div class="k">${esc(s.label)}</div><div>${esc(String(s.value).charAt(0).toUpperCase() + String(s.value).slice(1))}</div>`).join('<div style="height:6px"></div>')}</div>` : ''}
          ${t.form?.description && t.status === 'open' ? `<p class="form-desc">${esc(t.form.description)}</p>` : ''}
          <form id="taskForm" novalidate><div id="fields"></div>
            ${t.canWork ? `<div class="btns"><button class="btn primary" id="submitBtn">Complete task</button><span class="small muted">${t.assignee ? '' : 'Completing will assign the task to you.'}</span></div>`
              : t.status === 'open' ? `<div class="small muted">${t.assignee ? `This task is being handled by ${esc(t.assignee)}.` : 'This task belongs to another group.'}</div>` : `<div class="small muted">Completed by ${esc(t.completedBy)} · ${fmtDate(t.completedAt)}</div>`}
          </form>
        </div>
        ${doc ? `<div class="card"><h2>Document</h2>${metaHtml(doc)}</div><div class="card"><h2>History</h2>${historyHtml(doc.history)}</div>` : ''}
      </div>
    </div>`;
  const ctl = t.form ? renderForm(main.querySelector('#fields'), t.form, t.prefill, !t.canWork) : null;
  main.querySelector('#claim')?.addEventListener('click', async () => { await api(`/tasks/${id}/claim`, { method: 'POST' }).catch((e) => toast(e.message, 'bad')); route(); });
  main.querySelector('#unclaim')?.addEventListener('click', async () => { await api(`/tasks/${id}/unclaim`, { method: 'POST' }); toast('Task released'); location.hash = '#/inbox'; });
  main.querySelector('#assign')?.addEventListener('click', () => assignDialog(id));
  main.querySelector('#taskForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!ctl) return;
    const btn = main.querySelector('#submitBtn');
    btn.disabled = true;
    const fd = new FormData();
    for (const [k, v] of Object.entries(ctl.values())) fd.append(k, v);
    if (ctl.file()) fd.append('file', ctl.file());
    try {
      const r = await api(`/tasks/${id}/complete`, { method: 'POST', body: fd });
      toast(`${t.name} completed`, 'ok');
      location.hash = r.nextTaskId ? `#/task/${r.nextTaskId}` : '#/inbox';
    } catch (err) {
      btn.disabled = false;
      if (err.data?.fields) ctl.showErrors(err.data.fields);
      toast(err.message, 'bad');
    }
  };
}

async function assignDialog(taskId) {
  const users = await api('/users');
  modal(`<h2>Assign task</h2><div class="field"><select id="who"><option value="">— unassigned —</option>${users.filter((u) => u.active).map((u) => `<option value="${esc(u.username)}">${esc(u.name)} (${esc(u.username)})</option>`).join('')}</select></div>
    <div class="btns"><button class="btn primary" id="ok">Assign</button></div>`, (m, close) => {
    m.querySelector('#ok').onclick = async () => {
      await api(`/tasks/${taskId}/assign`, { method: 'POST', body: { username: m.querySelector('#who').value || null } });
      close(); toast('Assigned', 'ok'); route();
    };
  });
}

// ---------------- intake ----------------
async function viewIntake() {
  const { main } = await renderShell('intake', '');
  let files = [];
  main.innerHTML = `
    <div class="page-head"><div><h1>Scan & upload</h1><div class="sub">Each file becomes one document and starts the incoming-mail workflow. Scanners can also drop files into the hot folder.</div></div></div>
    <div class="card">
      <label class="drop" id="drop"><input type="file" id="pick" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.tif,.tiff,.gif,.webp,.txt">
        <div class="big">Drop scanned files here</div><div class="muted">or click to choose · PDF, PNG, JPG, TIFF</div></label>
      <div class="files" id="files"></div>
      <div class="field"><label class="l">Note for the clerk (optional)</label><input type="text" id="note" placeholder="e.g. arrived by registered mail"></div>
      <div class="btns"><button class="btn primary" id="send" disabled>Upload & start</button></div>
    </div>
    <div class="card"><h2>My recent uploads</h2><div id="recent" class="muted">Loading…</div></div>`;
  const $files = main.querySelector('#files');
  const $send = main.querySelector('#send');
  const show = () => {
    $files.innerHTML = files.map((f, i) => `<div class="f"><span>${esc(f.name)} <span class="muted small">${size(f.size)}</span></span><button class="btn small" data-rm="${i}">Remove</button></div>`).join('');
    $files.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { files.splice(Number(b.dataset.rm), 1); show(); });
    $send.disabled = !files.length;
    $send.textContent = files.length > 1 ? `Upload ${files.length} documents` : 'Upload & start';
  };
  const add = (list) => { files.push(...list); show(); };
  const drop = main.querySelector('#drop');
  main.querySelector('#pick').onchange = (e) => add(e.target.files);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); add(e.dataTransfer.files); };
  $send.onclick = async () => {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    fd.append('note', main.querySelector('#note').value);
    $send.disabled = true;
    $send.textContent = 'Uploading…';
    try {
      const docs = await api('/documents', { method: 'POST', body: fd });
      toast(`${docs.length} document(s) registered: ${docs.map((d) => d.ref).join(', ')}`, 'ok');
      files = []; main.querySelector('#note').value = ''; show(); loadRecent();
    } catch (err) { toast(err.message, 'bad'); show(); }
  };
  const loadRecent = async () => {
    const { items } = await api(`/documents?uploadedBy=${encodeURIComponent(me.username)}&limit=15`);
    main.querySelector('#recent').outerHTML = `<div id="recent">${docTable(items)}</div>`;
    bindRowLinks(main);
  };
  loadRecent();
}

function docTable(items) {
  if (!items.length) return '<div class="empty">No documents.</div>';
  return `<table class="list"><thead><tr><th>Reference</th><th>Subject</th><th>Type</th><th>Sender</th><th>Department</th><th>Received</th><th>Status</th></tr></thead><tbody>
    ${items.map((d) => `<tr class="click" data-href="#/doc/${d.id}"><td class="mono">${esc(d.ref)}</td><td>${esc(d.subject || d.title)}</td><td>${esc(d.docType ? typeName(d.docType) : '—')}</td>
      <td>${esc(d.sender || '—')}</td><td>${esc(deptName(d.department) || '—')}</td><td class="small">${esc(fmtDay(d.receivedDate) || fmtDate(d.createdAt))}</td>
      <td>${statusPill(d.status)}${d.steps.length ? `<div class="small muted">${esc(d.steps.join(', '))}</div>` : ''}</td></tr>`).join('')}</tbody></table>`;
}

// ---------------- storage ----------------
async function viewStorage(params) {
  const { main } = await renderShell('storage', '');
  const status = params.get('status') ?? 'archived';
  const year = params.get('year') || '';
  const docType = params.get('type') || '';
  const q = params.get('q') || '';
  const department = params.get('dept') || '';
  const page = Number(params.get('page') || 0);
  const qs = new URLSearchParams({ limit: 50, offset: page * 50 });
  if (status) qs.set('status', status);
  if (year) qs.set('year', year);
  if (docType) qs.set('docType', docType);
  if (q) qs.set('q', q);
  if (department) qs.set('department', department);
  const [tree, list] = await Promise.all([api('/storage/tree'), api(`/documents?${qs}`)]);
  const link = (over) => {
    const p = new URLSearchParams({ status, year, type: docType, q, dept: department, ...over });
    for (const [k, v] of [...p]) if (!v && k !== 'status') p.delete(k);
    return `#/storage?${p}`;
  };
  main.innerHTML = `
    <div class="page-head"><div><h1>Storage</h1><div class="sub">Every scanned document, filed by year and type.</div></div></div>
    <div class="storage">
      <div class="card tree">
        <a href="${link({ year: '', type: '', status: 'archived' })}" class="${!year && status === 'archived' ? 'active' : ''}"><span>All archived</span><span class="n">${tree.reduce((s, y) => s + y.count, 0)}</span></a>
        ${tree.map((y) => `<a href="${link({ year: y.year, type: '', status: 'archived' })}" class="${year === y.year && !docType ? 'active' : ''}"><span>📁 ${y.year}</span><span class="n">${y.count}</span></a>
          <div class="types">${year === y.year ? y.types.map((t) => `<a href="${link({ year: y.year, type: t.docType, status: 'archived' })}" class="${docType === t.docType ? 'active' : ''}"><span>${esc(typeName(t.docType))}</span><span class="n">${t.count}</span></a>`).join('') : ''}</div>`).join('')}
        <div style="border-top:1px solid var(--line);margin:8px 0"></div>
        <a href="${link({ status: 'active', year: '', type: '' })}" class="${status === 'active' ? 'active' : ''}"><span>In progress</span></a>
        <a href="${link({ status: '', year: '', type: '' })}" class="${status === '' ? 'active' : ''}"><span>Everything</span></a>
      </div>
      <div class="card">
        <form class="filters" id="f">
          <input type="search" name="q" value="${esc(q)}" placeholder="Search reference, sender, subject, tags…">
          <select name="dept"><option value="">All departments</option>${groupsInfo.departments.map((d) => `<option value="${d.id}" ${d.id === department ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
          <button class="btn">Search</button>
        </form>
        <div class="small muted" style="margin-bottom:8px">${list.total} document${list.total === 1 ? '' : 's'}</div>
        ${docTable(list.items)}
        ${list.total > 50 ? `<div class="btns" style="margin-top:12px">${page > 0 ? `<a class="btn small" href="${link({ page: page - 1 })}">← Previous</a>` : ''}${(page + 1) * 50 < list.total ? `<a class="btn small" href="${link({ page: page + 1 })}">Next →</a>` : ''}</div>` : ''}
      </div>
    </div>`;
  main.querySelector('#f').onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    location.hash = link({ q: fd.get('q'), dept: fd.get('dept'), page: '' });
  };
  bindRowLinks(main);
}

// ---------------- document screen ----------------
async function viewDoc(id) {
  const { main } = await renderShell('storage', '<div class="muted">Loading…</div>');
  const d = await api(`/documents/${id}`);
  const openTasks = d.tasks.filter((t) => t.status === 'open');
  main.innerHTML = `
    <div class="crumb"><a href="#/storage">Storage</a> › ${esc(d.ref)}</div>
    <div class="page-head"><div><h1>${esc(d.subject || d.title)} ${statusPill(d.status)}</h1><div class="sub mono">${esc(d.ref)}${d.status === 'archived' ? ` · ${esc(d.path)}` : ''}</div></div>
      <div class="btns">
        ${openTasks.map((t) => `<a class="btn primary" href="#/task/${t.id}">Open “${esc(t.name)}”</a>`).join('')}
        <a class="btn" href="/api/documents/${d.id}/file?download=1">Download</a>
        ${has('admin', 'clerk') ? '<button class="btn" id="edit">Edit index data</button>' : ''}
        ${d.instance && has('admin', 'clerk') ? `<a class="btn" href="#/instance/${d.instance.id}">Workflow</a>` : ''}
      </div></div>
    <div class="work">
      <div class="preview">${previewHtml(d)}</div>
      <div>
        <div class="card"><h2>Index data</h2>${metaHtml(d)}<div class="small muted" style="margin-top:12px">SHA-256 <span class="mono">${esc(d.sha256.slice(0, 16))}…</span></div></div>
        <div class="card"><h2>Workflow steps</h2>${d.tasks.length ? `<table class="list"><tbody>${d.tasks.map((t) => `<tr class="click" data-href="#/task/${t.id}"><td>${esc(t.name)}</td><td>${statusPill(t.status)}</td><td class="small">${esc(t.completedBy || t.assignee || '')}</td><td class="small muted">${fmtDate(t.completedAt || t.createdAt)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">—</div>'}</div>
        <div class="card"><h2>History</h2>${historyHtml(d.history)}</div>
      </div>
    </div>`;
  bindRowLinks(main);
  main.querySelector('#edit')?.addEventListener('click', () => editDoc(d));
}

function editDoc(d) {
  const md = d.metadata;
  const f = (name, label, type = 'text') => `<div class="field"><label class="l">${label}</label><input type="${type}" name="${name}" value="${esc(md[name])}"></div>`;
  modal(`<h2>Edit index data</h2><form id="ed">
    <div class="field"><label class="l">Document type</label><select name="docType">${Object.entries(DOC_TYPES).map(([k, v]) => `<option value="${k}" ${md.docType === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="grid2">${f('sender', 'Sender')}${f('receivedDate', 'Received on', 'date')}</div>
    ${f('subject', 'Subject')}
    <div class="grid2">${f('reference', 'Sender reference')}${f('tags', 'Tags')}</div>
    <div class="field"><label class="l">Department</label><select name="department"><option value="">—</option>${groupsInfo.departments.map((x) => `<option value="${x.id}" ${md.department === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    <p class="small muted">Changing type or date does not move an archived file; it only changes how it is indexed.</p>
    <div class="btns"><button class="btn primary">Save</button></div></form>`, (m, close) => {
    m.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const metadata = Object.fromEntries(new FormData(e.target));
      try { await api(`/documents/${d.id}`, { method: 'PATCH', body: { metadata, title: metadata.subject } }); close(); toast('Saved', 'ok'); route(); } catch (err) { toast(err.message, 'bad'); }
    };
  });
}

// ---------------- processes ----------------
async function viewProcesses(params) {
  const status = params.get('status') || 'running';
  const { main } = await renderShell('processes', '');
  const [defs, instances] = await Promise.all([api('/processes'), api(`/instances?status=${status}`)]);
  main.innerHTML = `
    <div class="page-head"><div><h1>Processes</h1><div class="sub">Deployed BPMN models and their running instances.</div></div></div>
    ${defs.map((d) => `<div class="card"><div class="page-head" style="margin-bottom:10px"><div><h2 style="margin:0">${esc(d.name)}</h2><div class="small muted mono">${esc(d.id)} · ${esc(d.file)}</div></div>
      <div class="btns">${['running', 'completed', 'cancelled', 'failed'].map((s) => `<span class="small">${statusPill(s)} ${d.counts[s] || 0}</span>`).join('')}<a class="btn small" href="/api/processes/${d.id}/xml" download="${esc(d.file)}">Download .bpmn</a></div></div>
      <div class="diagram small" data-def="${esc(d.id)}"></div></div>`).join('')}
    <div class="card">
      <div class="tabs">${['running', 'completed', 'cancelled', 'failed', 'all'].map((s) => `<a href="#/processes?status=${s}" class="${s === status ? 'active' : ''}">${s[0].toUpperCase() + s.slice(1)}</a>`).join('')}</div>
      ${instances.length ? `<table class="list"><thead><tr><th>Document</th><th>Current step</th><th>Started</th><th>Status</th></tr></thead><tbody>
      ${instances.map((i) => `<tr class="click" data-href="#/instance/${i.id}"><td><span class="mono">${esc(i.ref)}</span><div class="small muted">${esc(i.title)}</div></td>
        <td>${i.steps.map((s) => `${esc(s.name)} <span class="small muted">${esc(s.assignee || s.candidate_group)}</span>`).join('<br>') || '—'}</td>
        <td class="small">${fmtDate(i.started_at)}<div class="muted">${esc(i.started_by)}</div></td><td>${statusPill(i.status)}${i.error ? `<div class="small" style="color:var(--bad)">${esc(i.error)}</div>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">No instances.</div>'}
    </div>`;
  bindRowLinks(main);
  for (const el of main.querySelectorAll('[data-def]')) {
    const xml = await (await fetch(`/api/processes/${el.dataset.def}/xml`)).text();
    await showDiagram(el, xml);
  }
}

async function showDiagram(el, xml, { active = [], completed = {} } = {}) {
  if (!window.BpmnJS) { el.innerHTML = '<div class="empty">Diagram viewer not loaded</div>'; return; }
  const viewer = new window.BpmnJS({ container: el });
  await viewer.importXML(xml);
  const canvas = viewer.get('canvas');
  const overlays = viewer.get('overlays');
  const registry = viewer.get('elementRegistry');
  canvas.zoom('fit-viewport', 'auto');
  for (const [id, n] of Object.entries(completed)) {
    try {
      canvas.addMarker(id, 'mf-done');
      const pos = registry.get(id)?.type?.endsWith('Gateway') ? { top: -12, left: -6 } : { top: -10, right: 10 };
      if (!active.includes(id)) overlays.add(id, { position: pos, html: `<span class="mf-count">${n}</span>` });
    } catch {}
  }
  for (const id of active) {
    try { canvas.removeMarker(id, 'mf-done'); canvas.addMarker(id, 'mf-active'); overlays.add(id, { position: { top: -10, right: 10 }, html: '<span class="mf-count active">now</span>' }); } catch {}
  }
}

async function viewInstance(id) {
  const { main } = await renderShell('processes', '<div class="muted">Loading…</div>');
  const i = await api(`/instances/${id}`);
  main.innerHTML = `
    <div class="crumb"><a href="#/processes">Processes</a> › ${esc(i.ref || i.id)}</div>
    <div class="page-head"><div><h1>${esc(i.title || i.process_id)} ${statusPill(i.status)}</h1><div class="sub mono small">${esc(i.id)}</div></div>
      <div class="btns">${i.doc_id ? `<a class="btn" href="#/doc/${i.doc_id}">Document</a>` : ''}${i.status === 'running' && has('admin') ? '<button class="btn danger" id="cancel">Cancel workflow</button>' : ''}</div></div>
    ${i.error ? `<div class="card" style="border-color:var(--bad);color:var(--bad)">${esc(i.error)}</div>` : ''}
    <div class="card"><div class="diagram" id="diag"></div><div class="small muted" style="margin-top:8px">Orange = waiting now, green = passed (badge shows how often).</div></div>
    <div class="grid2" style="gap:16px;margin-top:16px;align-items:start">
      <div class="card"><h2>Tasks</h2><table class="list"><tbody>${i.tasks.map((t) => `<tr class="click" data-href="#/task/${t.id}"><td>${esc(t.name)}</td><td>${statusPill(t.status)}</td><td class="small">${esc(t.completedBy || t.assignee || t.group)}</td><td class="small muted">${fmtDate(t.completedAt || t.createdAt)}</td></tr>`).join('')}</tbody></table></div>
      <div class="card"><h2>Variables</h2><pre class="vars">${esc(JSON.stringify(i.variables, null, 2))}</pre></div>
    </div>`;
  bindRowLinks(main);
  const xml = await (await fetch(`/api/processes/${i.process_id}/xml`)).text();
  await showDiagram(main.querySelector('#diag'), xml, { active: i.active, completed: i.completed });
  main.querySelector('#cancel')?.addEventListener('click', () => modal(`<h2>Cancel this workflow?</h2><p>Open tasks are closed and the document is marked cancelled. The file stays in the inbox folder.</p><div class="btns"><button class="btn danger" id="yes">Cancel workflow</button></div>`, (m, close) => {
    m.querySelector('#yes').onclick = async () => { await api(`/instances/${id}/cancel`, { method: 'POST' }); close(); toast('Workflow cancelled'); route(); };
  }));
}

// ---------------- admin ----------------
async function viewAdmin() {
  const { main } = await renderShell('admin', '');
  const users = await api('/users');
  groupsInfo = await api('/groups');
  const gName = (g) => (groupsInfo.roles.includes(g) ? g : deptName(g));
  main.innerHTML = `
    <div class="page-head"><div><h1>Users & departments</h1><div class="sub">Roles decide which screens a user sees; departments decide which mail they handle.</div></div>
      <button class="btn primary" id="newUser">New user</button></div>
    <div class="card"><table class="list"><thead><tr><th>User</th><th>Groups</th><th>Status</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="small muted">${esc(u.username)}${u.email ? ` · ${esc(u.email)}` : ''}</div></td>
        <td>${u.groups.map((g) => `<span class="pill ${groupsInfo.roles.includes(g) ? 'brand' : ''}">${esc(gName(g))}</span>`).join(' ')}</td>
        <td>${u.active ? '<span class="pill ok">Active</span>' : '<span class="pill">Disabled</span>'}</td>
        <td><button class="btn small" data-edit="${u.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>
    <div class="card"><h2>Departments</h2>
      <table class="list"><tbody>${groupsInfo.departments.map((d) => `<tr><td><b>${esc(d.name)}</b></td><td class="mono small">${esc(d.id)}</td><td class="small muted">${users.filter((u) => u.groups.includes(d.id)).length} member(s)</td><td><button class="btn small danger" data-del="${esc(d.id)}">Remove</button></td></tr>`).join('')}</tbody></table>
      <form id="dept" class="filters" style="margin-top:14px"><input type="text" name="name" placeholder="Department name, e.g. Purchasing" required><input type="text" name="id" placeholder="id, e.g. purchasing" style="max-width:180px" required><button class="btn">Add</button></form>
    </div>`;
  main.querySelector('#newUser').onclick = () => userDialog(null);
  main.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => userDialog(users.find((u) => u.id === Number(b.dataset.edit))));
  main.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { await api(`/departments/${b.dataset.del}`, { method: 'DELETE' }); groupsInfo = await api('/groups'); viewAdmin(); });
  main.querySelector('#dept').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/departments', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); groupsInfo = await api('/groups'); viewAdmin(); } catch (err) { toast(err.message, 'bad'); }
  };
}

function userDialog(u) {
  const roleDesc = { admin: 'admin — everything incl. users', scanner: 'scanner — upload & rescan', clerk: 'clerk — classify & route' };
  const box = (g, label) => `<label><input type="checkbox" name="groups" value="${esc(g)}" ${u?.groups.includes(g) ? 'checked' : ''}> ${esc(label)}</label>`;
  modal(`<h2>${u ? 'Edit user' : 'New user'}</h2><form id="uf">
    <div class="grid2"><div class="field"><label class="l">Username</label><input type="text" name="username" value="${esc(u?.username)}" ${u ? 'disabled' : 'required'}></div>
    <div class="field"><label class="l">Full name</label><input type="text" name="name" value="${esc(u?.name)}" required></div></div>
    <div class="field"><label class="l">E-mail</label><input type="email" name="email" value="${esc(u?.email)}"></div>
    <div class="field"><label class="l">${u ? 'New password (leave empty to keep)' : 'Password'}</label><input type="password" name="password" ${u ? '' : 'required'} minlength="6"></div>
    <div class="field"><label class="l">Roles</label><div class="checks">${groupsInfo.roles.map((r) => box(r, roleDesc[r] || r)).join('')}</div></div>
    <div class="field"><label class="l">Departments</label><div class="checks">${groupsInfo.departments.map((d) => box(d.id, d.name)).join('')}</div></div>
    ${u ? `<div class="field"><label class="radio"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> <span>Account active</span></label></div>` : ''}
    <div class="btns"><button class="btn primary">Save</button></div></form>`, (m, close) => {
    m.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = { name: fd.get('name'), email: fd.get('email') || null, groups: fd.getAll('groups') };
      if (fd.get('password')) body.password = fd.get('password');
      try {
        if (u) await api(`/users/${u.id}`, { method: 'PATCH', body: { ...body, active: fd.get('active') === 'on' } });
        else await api('/users', { method: 'POST', body: { ...body, username: fd.get('username') } });
        close(); toast('User saved', 'ok'); viewAdmin();
      } catch (err) { toast(err.message, 'bad'); }
    };
  });
}

// ---------------- router ----------------
async function route() {
  if (!me) return renderLogin();
  const [path, qs] = (location.hash.slice(1) || '/inbox').split('?');
  const params = new URLSearchParams(qs || '');
  const [, page, id] = path.split('/');
  try {
    switch (page) {
      case 'task': return await viewTask(id);
      case 'intake': return await viewIntake();
      case 'storage': return await viewStorage(params);
      case 'doc': return await viewDoc(id);
      case 'processes': return await viewProcesses(params);
      case 'instance': return await viewInstance(id);
      case 'admin': return await viewAdmin();
      default: return await viewInbox(params);
    }
  } catch (err) {
    if (err.message === 'Signed out') return;
    console.error(err);
    const main = document.getElementById('main');
    if (main) main.innerHTML = `<div class="card"><h2>Something went wrong</h2><p>${esc(err.message)}</p><a class="btn" href="#/inbox">Back to my work</a></div>`;
    else toast(err.message, 'bad');
  }
}

async function boot() {
  groupsInfo = await api('/groups');
  if (!location.hash || location.hash === '#/') location.hash = '#/inbox';
  route();
}

window.addEventListener('hashchange', route);
(async () => {
  try { me = await api('/me'); await boot(); } catch { renderLogin(); }
})();
