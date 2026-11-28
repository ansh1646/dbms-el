/* MedVault web app (vanilla JavaScript, served by the API). No build step. */
(() => {
  'use strict';

  // The token lives in memory only (not localStorage) to reduce exposure to scripts.
  let session = null; // { token, user }
  const state = { tab: null };
  const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const CATEGORIES = ['BLOOD_TEST', 'XRAY', 'MRI', 'PRESCRIPTION', 'REPORT', 'OTHER'];
  const app = document.getElementById('app');
  const nav = document.getElementById('nav');
  const who = document.getElementById('who');

  // ---------- helpers ----------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const toast = (msg) => {
    const t = document.getElementById('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3200);
  };

  async function api(method, path, { body, form, raw } = {}) {
    const headers = {};
    if (session) headers.Authorization = `Bearer ${session.token}`;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(path, { method, headers, body: payload });
    if (raw) {
      if (!res.ok) throw await errorFrom(res);
      return res.blob();
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && session) { logout(); toast('Your session has ended. Please log in again.'); }
      throw new Error((data.error && data.error.message) || 'Request failed');
    }
    return data;
  }
  async function errorFrom(res) {
    const data = await res.json().catch(() => ({}));
    return new Error((data.error && data.error.message) || 'Request failed');
  }

  function setError(el, err) { el.textContent = err.message || String(err); el.hidden = false; }
  function formData(form) { return Object.fromEntries(new FormData(form).entries()); }

  // ---------- chrome (top bar) ----------
  function renderChrome() {
    const items = [];
    if (!session) {
      items.push(['home', 'Blood search'], ['login', 'Log in'], ['register', 'Register']);
      who.textContent = '';
    } else {
      const r = session.user.role;
      if (r === 'PATIENT') items.push(['patient', 'My records']);
      if (r === 'DOCTOR') items.push(['doctor', 'Shared with me']);
      if (r === 'HOSPITAL_ADMIN') items.push(['hospital', 'Our hospital']);
      if (r === 'SYSTEM_ADMIN') items.push(['sysadmin', 'Admin']);
      items.push(['home', 'Blood search']);
      items.push(['logout', 'Log out']);
      who.textContent = `${session.user.name || session.user.email} · ${r.replace('_', ' ').toLowerCase()}`;
    }
    nav.innerHTML = items.map(([id, label]) =>
      `<button data-go="${id}" class="${state.page === id ? 'active' : ''}">${esc(label)}</button>`).join('');
  }
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (!b) return;
    const id = b.dataset.go;
    if (id === 'logout') { logout(); return; }
    go(id);
  });

  function go(page, tab) {
    state.page = page;
    state.tab = tab || null;
    location.hash = page;
    render();
  }

  function logout() {
    session = null;
    go('home');
    toast('You have logged out');
  }

  function render() {
    renderChrome();
    const page = state.page || 'home';
    const views = {
      home: viewHome, login: viewLogin, register: viewRegister,
      patient: viewPatient, doctor: viewDoctor, hospital: viewHospital, sysadmin: viewSysAdmin,
    };
    const needsRole = { patient: 'PATIENT', doctor: 'DOCTOR', hospital: 'HOSPITAL_ADMIN', sysadmin: 'SYSTEM_ADMIN' };
    if (needsRole[page] && (!session || session.user.role !== needsRole[page])) {
      app.innerHTML = `<div class="card"><h2>Please log in</h2><p class="muted">This page is for ${esc(needsRole[page].replace('_', ' ').toLowerCase())} accounts.</p></div>`;
      return;
    }
    (views[page] || viewHome)();
  }

  // ---------- public: home + blood search ----------
  function viewHome() {
    app.innerHTML = `
      <div class="hero"><h1>Your medical files, under your control</h1>
        <p class="muted">Store reports securely, choose which doctor may see them, and see every access in your log.</p></div>
      <div class="card">
        <h2>Emergency blood search</h2>
        <p class="muted">No login needed. Shows approved hospitals with blood in stock.</p>
        <form id="bloodForm" class="grid">
          <div><label>Blood group</label><select name="group"><option value="">Any</option>${BLOOD.map((b) => `<option>${b}</option>`).join('')}</select></div>
          <div><label>City</label><input name="city" placeholder="e.g. Bengaluru"></div>
          <div><button class="primary" type="submit">Search</button></div>
        </form>
        <div id="bloodResults" style="margin-top:14px"></div>
      </div>`;
    document.getElementById('bloodForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = new URLSearchParams(formData(e.target)).toString();
      const out = document.getElementById('bloodResults');
      out.innerHTML = '<p class="muted">Searching…</p>';
      try {
        const { results } = await api('GET', `/api/blood/search?${q}`);
        out.innerHTML = results.length ? `
          <table><thead><tr><th>Hospital</th><th>City</th><th>Group</th><th>Units</th><th>Updated</th></tr></thead>
          <tbody>${results.map((r) => `<tr><td>${esc(r.hospital)}</td><td>${esc(r.city)}</td><td><span class="pill ok">${esc(r.blood_group)}</span></td><td>${r.units_available}</td><td>${fmt(r.last_updated)}</td></tr>`).join('')}</tbody></table>`
          : '<p class="muted">No matching stock right now. Call your nearest hospital or try another group.</p>';
      } catch (err) { out.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
    });
  }

  // ---------- auth ----------
  function viewLogin() {
    app.innerHTML = `
      <div class="card" style="max-width:420px;margin:0 auto">
        <h1>Log in</h1>
        <form id="loginForm">
          <div style="margin-bottom:12px"><label>Email</label><input name="email" type="email" required></div>
          <div style="margin-bottom:12px"><label>Password</label><input name="password" type="password" required></div>
          <button class="primary" type="submit">Log in</button>
          <p class="error" id="loginErr" hidden></p>
        </form>
        <p class="muted" style="margin-top:14px">New here? <a href="#" data-go="register">Create an account</a></p>
      </div>`;
    app.querySelector('[data-go]').addEventListener('click', (e) => { e.preventDefault(); go('register'); });
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await api('POST', '/api/auth/login', { body: formData(e.target) });
        session = { token: data.token, user: data.user };
        const home = { PATIENT: 'patient', DOCTOR: 'doctor', HOSPITAL_ADMIN: 'hospital', SYSTEM_ADMIN: 'sysadmin' }[data.user.role];
        go(home);
        toast(`Welcome, ${data.user.name}`);
      } catch (err) { setError(document.getElementById('loginErr'), err); }
    });
  }

  function viewRegister(kind = 'patient') {
    const hospitals = []; // filled after fetch
    app.innerHTML = `
      <div class="card" style="max-width:560px;margin:0 auto">
        <h1>Create an account</h1>
        <div class="tabs" id="regTabs">
          <button data-kind="patient" class="${kind === 'patient' ? 'active' : ''}">Patient</button>
          <button data-kind="doctor" class="${kind === 'doctor' ? 'active' : ''}">Doctor</button>
          <button data-kind="hospital" class="${kind === 'hospital' ? 'active' : ''}">Hospital</button>
        </div>
        <div id="regForm"></div>
      </div>`;
    document.getElementById('regTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-kind]'); if (b) viewRegister(b.dataset.kind);
    });
    const f = document.getElementById('regForm');
    const common = `
      <div><label>Email</label><input name="email" type="email" required></div>
      <div><label>Password (min 8 characters)</label><input name="password" type="password" minlength="8" required></div>`;
    if (kind === 'patient') {
      f.innerHTML = `<form class="grid" id="form">${common}
        <div><label>Full name</label><input name="name" required></div>
        <div><label>Date of birth</label><input name="dob" type="date" required></div>
        <div><label>Gender</label><select name="gender" required><option>FEMALE</option><option>MALE</option><option>OTHER</option></select></div>
        <div><label>Blood group</label><select name="blood_group"><option value="">Unknown</option>${BLOOD.map((b) => `<option>${b}</option>`).join('')}</select></div>
        <div style="grid-column:1/-1"><label>Address</label><input name="address"></div>
        <div><button class="primary" type="submit">Create account</button></div></form>`;
    } else if (kind === 'doctor') {
      f.innerHTML = `<form class="grid" id="form">${common}
        <div><label>Full name</label><input name="full_name" required></div>
        <div><label>Specialisation</label><input name="specialization" required></div>
        <div><label>Medical licence no.</label><input name="license_no" required></div>
        <div><label>Hospital</label><select name="hospital_id" id="hospSel" required><option value="">Loading…</option></select></div>
        <div style="grid-column:1/-1" class="muted">Your hospital admin must verify you before you can receive files.</div>
        <div><button class="primary" type="submit">Create account</button></div></form>`;
      api('GET', '/api/hospitals/approved').then(({ hospitals: list }) => {
        const sel = document.getElementById('hospSel');
        sel.innerHTML = list.length ? '<option value="">Choose…</option>' + list.map((h) => `<option value="${h.hospital_id}">${esc(h.name)} (${esc(h.city)})</option>`).join('')
          : '<option value="">No approved hospitals yet</option>';
      }).catch(() => {});
    } else {
      f.innerHTML = `<form class="grid" id="form">${common}
        <div><label>Hospital name</label><input name="hospital_name" required></div>
        <div><label>Hospital licence no.</label><input name="license_no" required></div>
        <div><label>City</label><input name="city" required></div>
        <div style="grid-column:1/-1" class="muted">A system admin must approve the hospital before doctors can join.</div>
        <div><button class="primary" type="submit">Register hospital</button></div></form>`;
    }
    const endpoint = { patient: 'patient', doctor: 'doctor', hospital: 'hospital' }[kind];
    document.getElementById('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = formData(e.target);
      if (body.hospital_id) body.hospital_id = Number(body.hospital_id);
      try {
        const data = await api('POST', `/api/auth/register/${endpoint}`, { body });
        toast(data.message);
        go('login');
      } catch (err) { toast(err.message); }
    });
  }

  // ---------- patient ----------
  function viewPatient() {
    const tabs = [['files', 'My files'], ['share', 'Share with doctor'], ['access', 'Who has access'], ['activity', 'My activity']];
    const tab = state.tab || 'files';
    app.innerHTML = `
      <div class="tabs">${tabs.map(([id, l]) => `<button data-tab="${id}" class="${tab === id ? 'active' : ''}">${l}</button>`).join('')}</div>
      <div id="panel"></div>`;
    app.querySelector('.tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]'); if (b) { state.tab = b.dataset.tab; viewPatient(); }
    });
    const panel = document.getElementById('panel');
    if (tab === 'files') patientFiles(panel);
    if (tab === 'share') patientShare(panel);
    if (tab === 'access') patientAccess(panel);
    if (tab === 'activity') activityView(panel);
  }

  async function patientFiles(panel) {
    panel.innerHTML = `
      <div class="card">
        <h2>Upload a report</h2>
        <form id="upForm" class="grid">
          <div><label>File (PDF, JPG or PNG, max 10 MB)</label><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required></div>
          <div><label>Category</label><select name="category">${CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select></div>
          <div><label>Display name (optional)</label><input name="file_name" placeholder="e.g. Blood test March"></div>
          <div><label>Haemoglobin (g/dL, optional)</label><input name="hb" type="number" step="0.1"></div>
          <div><label>Tags (comma separated)</label><input name="tags" placeholder="routine, annual"></div>
          <div><button class="primary" type="submit">Encrypt and upload</button></div>
        </form>
        <p class="muted" style="margin-top:10px">Your file is encrypted before it is stored. Only you can open it, and the doctors you choose.</p>
      </div>
      <div class="card"><h2>My files</h2><div id="fileList" class="muted">Loading…</div></div>`;
    document.getElementById('upForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData();
      const fd = new FormData(e.target);
      const file = fd.get('file');
      if (!file || !file.size) return toast('Choose a file first');
      f.append('file', file);
      f.append('category', fd.get('category'));
      if (fd.get('file_name')) f.append('file_name', fd.get('file_name'));
      if (fd.get('tags')) f.append('tags', fd.get('tags'));
      const details = {};
      if (fd.get('hb')) details.haemoglobin = Number(fd.get('hb'));
      f.append('details', JSON.stringify(details));
      try {
        await api('POST', '/api/files', { form: f });
        toast('File uploaded and encrypted');
        patientFiles(panel);
      } catch (err) { toast(err.message); }
    });
    loadFiles();
  }

  async function loadFiles() {
    const box = document.getElementById('fileList');
    if (!box) return;
    try {
      const { files } = await api('GET', '/api/files');
      box.innerHTML = files.length ? `
        <table><thead><tr><th>Name</th><th>Category</th><th>Uploaded</th><th>Details</th><th></th></tr></thead>
        <tbody>${files.map((f) => `
          <tr>
            <td>${esc(f.file_name)}</td>
            <td><span class="pill">${esc(f.category)}</span></td>
            <td>${fmt(f.uploaded_at)}</td>
            <td class="muted">${esc(Object.entries(f.details || {}).map(([k, v]) => `${k}: ${v}`).join(', '))}${f.tags && f.tags.length ? ' · ' + esc(f.tags.join(', ')) : ''}</td>
            <td><div class="row-actions">
              <button class="ghost" data-view="${f.file_id}">Open</button>
              <button class="danger" data-del="${f.file_id}">Delete</button></div></td>
          </tr>`).join('')}</tbody></table>`
        : '<p class="muted">No files yet. Upload your first report above.</p>';
      box.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => openFile(b.dataset.view)));
      box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Delete this file? Doctors will lose access to it.')) return;
        try { await api('DELETE', `/api/files/${b.dataset.del}`); toast('File deleted'); loadFiles(); }
        catch (err) { toast(err.message); }
      }));
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  async function openFile(id) {
    try {
      const blob = await api('GET', `/api/files/${id}`, { raw: true });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { toast(err.message); }
  }

  async function patientShare(panel) {
    panel.innerHTML = `
      <div class="card">
        <h2>Give a doctor access</h2>
        <form id="shareForm">
          <div class="grid" style="margin-bottom:14px">
            <div><label>Doctor</label><select name="doctor_id" id="docSel" required><option value="">Loading…</option></select></div>
            <div><label>Until (optional)</label><input name="expires_at" type="datetime-local"></div>
          </div>
          <label>Which files?</label>
          <div class="checklist" id="fileChecks" style="margin:6px 0 14px"></div>
          <p class="muted">Tick no files to share <b>all</b> your files (including future uploads).</p>
          <button class="primary" type="submit">Grant access</button>
          <p class="error" id="shareErr" hidden></p>
        </form>
      </div>`;
    try {
      const [{ doctors }, { files }] = await Promise.all([api('GET', '/api/doctors'), api('GET', '/api/files')]);
      document.getElementById('docSel').innerHTML = doctors.length
        ? '<option value="">Choose a doctor…</option>' + doctors.map((d) => `<option value="${d.doctor_id}">${esc(d.name)} – ${esc(d.specialization)} (${esc(d.hospital)})</option>`).join('')
        : '<option value="">No verified doctors yet</option>';
      document.getElementById('fileChecks').innerHTML = files.length
        ? files.map((f) => `<label><input type="checkbox" name="fid" value="${f.file_id}"> ${esc(f.file_name)}</label>`).join('')
        : '<span class="muted">Upload a file first.</span>';
    } catch (err) { toast(err.message); }
    document.getElementById('shareForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = { doctor_id: Number(fd.get('doctor_id')) };
      const ids = fd.getAll('fid').map(Number);
      if (ids.length) body.file_ids = ids;
      if (fd.get('expires_at')) body.expires_at = new Date(fd.get('expires_at')).toISOString();
      try {
        const r = await api('POST', '/api/permissions', { body });
        toast(`Access granted (${r.scope})`);
        state.tab = 'access'; viewPatient();
      } catch (err) { setError(document.getElementById('shareErr'), err); }
    });
  }

  async function patientAccess(panel) {
    panel.innerHTML = '<div class="card"><h2>Who has access</h2><div id="permList" class="muted">Loading…</div></div>';
    const box = document.getElementById('permList');
    try {
      const { permissions } = await api('GET', '/api/permissions');
      box.innerHTML = permissions.length ? `
        <table><thead><tr><th>Doctor</th><th>Scope</th><th>Until</th><th>Status</th><th></th></tr></thead>
        <tbody>${permissions.map((p) => `
          <tr>
            <td>${esc(p.doctor)}<div class="muted">${esc(p.specialization)}</div></td>
            <td>${p.scope === 'all files' ? 'All files' : p.file_ids.length + ' selected file(s)'}</td>
            <td>${p.expires_at ? fmt(p.expires_at) : 'No end date'}</td>
            <td><span class="pill ${p.status === 'ACTIVE' ? 'ok' : p.status === 'REVOKED' ? 'bad' : 'warn'}">${esc(p.status)}</span></td>
            <td>${p.status === 'ACTIVE' ? `<button class="danger" data-rev="${p.permission_id}">Revoke</button>` : ''}</td>
          </tr>`).join('')}</tbody></table>`
        : '<p class="muted">You have not shared any file yet.</p>';
      box.querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Revoke this doctor\'s access now?')) return;
        try { await api('PATCH', `/api/permissions/${b.dataset.rev}/revoke`); toast('Access revoked'); patientAccess(panel); }
        catch (err) { toast(err.message); }
      }));
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  // ---------- doctor ----------
  function viewDoctor() {
    app.innerHTML = `<div class="card"><h2>Files shared with me</h2><div id="shared" class="muted">Loading…</div></div>`;
    const box = document.getElementById('shared');
    if (!session.user.verified) {
      box.innerHTML = '<div class="notice">Your account is waiting for verification by your hospital admin. You will see shared files after that.</div>';
      return;
    }
    api('GET', '/api/permissions/shared-with-me').then(({ files }) => {
      box.innerHTML = files.length ? `
        <table><thead><tr><th>Patient</th><th>File</th><th>Category</th><th></th></tr></thead>
        <tbody>${files.map((f) => `<tr><td>${esc(f.patient)}</td><td>${esc(f.file_name)}</td><td><span class="pill">${esc(f.category)}</span></td>
          <td><button class="ghost" data-view="${f.file_id}">Open</button></td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No patient has shared a file with you yet.</p>';
      box.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => openFile(b.dataset.view)));
    }).catch((err) => { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; });
  }

  // ---------- hospital admin ----------
  function viewHospital() {
    const tab = state.tab || 'doctors';
    app.innerHTML = `
      <div class="tabs"><button data-tab="doctors" class="${tab === 'doctors' ? 'active' : ''}">Doctors</button>
        <button data-tab="stock" class="${tab === 'stock' ? 'active' : ''}">Blood stock</button></div>
      <div id="panel"></div>`;
    app.querySelector('.tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]'); if (b) { state.tab = b.dataset.tab; viewHospital(); }
    });
    const panel = document.getElementById('panel');
    if (tab === 'doctors') hospitalDoctors(panel); else hospitalStock(panel);
  }

  async function hospitalDoctors(panel) {
    panel.innerHTML = '<div class="card"><h2>Doctors at your hospital</h2><div id="docs" class="muted">Loading…</div></div>';
    const box = document.getElementById('docs');
    try {
      const { doctors } = await api('GET', '/api/admin/doctors');
      box.innerHTML = doctors.length ? `
        <table><thead><tr><th>Name</th><th>Specialisation</th><th>Licence</th><th>Status</th><th></th></tr></thead>
        <tbody>${doctors.map((d) => `<tr><td>${esc(d.full_name)}</td><td>${esc(d.specialization)}</td><td>${esc(d.license_no)}</td>
          <td><span class="pill ${d.is_verified ? 'ok' : 'warn'}">${d.is_verified ? 'Verified' : 'Pending'}</span></td>
          <td>${d.is_verified ? '' : `<button class="action" data-ver="${d.doctor_id}">Verify</button>`}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No doctors have registered for your hospital yet.</p>';
      box.querySelectorAll('[data-ver]').forEach((b) => b.addEventListener('click', async () => {
        try { await api('PATCH', `/api/admin/doctors/${b.dataset.ver}/verify`); toast('Doctor verified'); hospitalDoctors(panel); }
        catch (err) { toast(err.message); }
      }));
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  async function hospitalStock(panel) {
    panel.innerHTML = `
      <div class="card"><h2>Update units in stock</h2>
        <form id="stockForm" class="grid">
          <div><label>Blood group</label><select name="blood_group">${BLOOD.map((b) => `<option>${b}</option>`).join('')}</select></div>
          <div><label>Units available</label><input name="units_available" type="number" min="0" step="1" required></div>
          <div><button class="primary" type="submit">Save</button></div>
        </form></div>
      <div class="card"><h2>Current stock</h2><div id="stockList" class="muted">Loading…</div></div>`;
    document.getElementById('stockForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = formData(e.target);
      try {
        await api('PUT', '/api/blood/stock', { body: { blood_group: fd.blood_group, units_available: Number(fd.units_available) } });
        toast('Stock saved'); hospitalStock(panel);
      } catch (err) { toast(err.message); }
    });
    try {
      const { stock } = await api('GET', '/api/blood/stock');
      document.getElementById('stockList').innerHTML = stock.length
        ? `<table><thead><tr><th>Group</th><th>Units</th><th>Last updated</th></tr></thead><tbody>${stock.map((s) =>
          `<tr><td>${esc(s.blood_group)}</td><td>${s.units_available}</td><td>${fmt(s.last_updated)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No stock recorded yet.</p>';
    } catch (err) { document.getElementById('stockList').innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  // ---------- system admin ----------
  function viewSysAdmin() {
    const tab = state.tab || 'hospitals';
    app.innerHTML = `
      <div class="tabs"><button data-tab="hospitals" class="${tab === 'hospitals' ? 'active' : ''}">Hospitals</button>
        <button data-tab="activity" class="${tab === 'activity' ? 'active' : ''}">All activity</button></div>
      <div id="panel"></div>`;
    app.querySelector('.tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]'); if (b) { state.tab = b.dataset.tab; viewSysAdmin(); }
    });
    const panel = document.getElementById('panel');
    if (tab === 'hospitals') sysHospitals(panel); else activityView(panel, true);
  }

  async function sysHospitals(panel) {
    panel.innerHTML = '<div class="card"><h2>Hospital registrations</h2><div id="hosp" class="muted">Loading…</div></div>';
    const box = document.getElementById('hosp');
    try {
      const { hospitals } = await api('GET', '/api/admin/hospitals');
      box.innerHTML = hospitals.length ? `
        <table><thead><tr><th>Name</th><th>Licence</th><th>City</th><th>Status</th><th></th></tr></thead>
        <tbody>${hospitals.map((h) => `<tr><td>${esc(h.name)}</td><td>${esc(h.license_no)}</td><td>${esc(h.city)}</td>
          <td><span class="pill ${h.status === 'APPROVED' ? 'ok' : h.status === 'REJECTED' ? 'bad' : 'warn'}">${esc(h.status)}</span></td>
          <td><div class="row-actions">
            ${h.status !== 'APPROVED' ? `<button class="action" data-st="APPROVED" data-id="${h.hospital_id}">Approve</button>` : ''}
            ${h.status !== 'REJECTED' ? `<button class="danger" data-st="REJECTED" data-id="${h.hospital_id}">Reject</button>` : ''}
          </div></td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No hospitals have registered yet.</p>';
      box.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', async () => {
        try { await api('PATCH', `/api/admin/hospitals/${b.dataset.id}`, { body: { status: b.dataset.st } }); toast(`Hospital ${b.dataset.st.toLowerCase()}`); sysHospitals(panel); }
        catch (err) { toast(err.message); }
      }));
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  // ---------- shared: activity log ----------
  async function activityView(panel, all = false) {
    panel.innerHTML = `<div class="card"><h2>${all ? 'All activity' : 'My activity'}</h2><div id="log" class="muted">Loading…</div></div>`;
    const box = document.getElementById('log');
    try {
      const { entries } = await api('GET', all ? '/api/audit?all=1' : '/api/audit');
      box.innerHTML = entries.length ? `
        <table><thead><tr><th>When</th><th>Action</th>${all ? '<th>User</th>' : ''}<th>File</th></tr></thead>
        <tbody>${entries.map((e) => `<tr><td>${fmt(e.timestamp)}</td>
          <td><span class="pill ${/DENIED|REVOKE|DELETE/.test(e.action) ? 'bad' : /GRANT|UPLOAD|APPROVE/.test(e.action) ? 'ok' : ''}">${esc(e.action.replace(/_/g, ' ').toLowerCase())}</span></td>
          ${all ? `<td>#${e.user_id} · ${esc(e.role)}</td>` : ''}
          <td>${e.file_id ? '#' + e.file_id : '—'}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">Nothing recorded yet.</p>';
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  // ---------- start ----------
  window.addEventListener('hashchange', () => {
    const page = location.hash.replace('#', '');
    if (page && page !== state.page) go(page);
  });
  state.page = location.hash.replace('#', '') || 'home';
  render();
})();
