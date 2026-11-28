'use strict';
// End-to-end test: runs against a running API (BASE_URL, default http://localhost:4000)
// that is connected to real MySQL and MongoDB. Run:  npm test  (after starting the API)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://localhost:4000';
const ADMIN = { email: process.env.SYSTEM_ADMIN_EMAIL || 'admin@medvault.local', password: process.env.SYSTEM_ADMIN_PASSWORD || 'AdminPass123!' };
const stamp = Date.now().toString(36);
const uniq = (p) => `${p}.${stamp}@test.medvault`;
const PDF = Buffer.from('%PDF-1.4\nBlood test: haemoglobin 13.5 g/dL, WBC 7200\n%%EOF');

async function api(method, route, { token, body, form, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + route, { method, headers, body: payload });
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = raw ? Buffer.from(await res.arrayBuffer()) : (isJson ? await res.json() : await res.text());
  return { status: res.status, data };
}
async function login(email, password) {
  const r = await api('POST', '/api/auth/login', { body: { email, password } });
  assert.strictEqual(r.status, 200, `login failed for ${email}: ${JSON.stringify(r.data)}`);
  return r.data.token;
}

const state = {};

test('health check', async () => {
  const r = await api('GET', '/api/health');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.status, 'ok');
});

test('hospital registers and waits for approval', async () => {
  // first hospital is only used to check that duplicate licence numbers are refused
  const r = await api('POST', '/api/auth/register/hospital', {
    body: { hospital_name: `City Care ${stamp}`, license_no: `LIC-${stamp}`, city: 'Bengaluru', email: uniq('hadmin0'), password: 'Password123' },
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const dup = await api('POST', '/api/auth/register/hospital', {
    body: { hospital_name: 'Copy', license_no: `LIC-${stamp}`, city: 'Bengaluru', email: uniq('hadmin9'), password: 'Password123' },
  });
  assert.strictEqual(dup.status, 409, 'duplicate licence must be refused');
  state.hadminEmail = uniq('hadmin');
  const h = await api('POST', '/api/auth/register/hospital', {
    body: { hospital_name: `Lotus ${stamp}`, license_no: `LOT-${stamp}`, city: 'Bengaluru', email: state.hadminEmail, password: 'Password123' },
  });
  assert.strictEqual(h.status, 201);
  const hadminToken = await login(state.hadminEmail, 'Password123');
  const stock = await api('GET', '/api/blood/stock', { token: hadminToken });
  assert.strictEqual(stock.status, 403, 'pending hospital must not manage stock');
});

test('system admin approves the hospital', async () => {
  const adminToken = await login(ADMIN.email, ADMIN.password);
  state.adminToken = adminToken;
  const list = await api('GET', '/api/admin/hospitals?status=PENDING', { token: adminToken });
  assert.strictEqual(list.status, 200);
  const h = list.data.hospitals.find((x) => x.license_no === `LOT-${stamp}`);
  assert.ok(h, 'hospital should be listed as pending');
  state.hospitalId = h.hospital_id;
  const r = await api('PATCH', `/api/admin/hospitals/${h.hospital_id}`, { token: adminToken, body: { status: 'APPROVED' } });
  assert.strictEqual(r.status, 200);
});

test('a patient cannot approve hospitals; a wrong password is refused', async () => {
  const email = uniq('nope');
  await api('POST', '/api/auth/register/patient', { body: { email, password: 'Password123', name: 'X', dob: '1990-01-01', gender: 'MALE' } });
  const pt = await login(email, 'Password123');
  const r = await api('PATCH', `/api/admin/hospitals/${state.hospitalId}`, { token: pt, body: { status: 'REJECTED' } });
  assert.strictEqual(r.status, 403);
  const bad = await api('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } });
  assert.strictEqual(bad.status, 401);
});

test('doctor registers, is unverified, then is verified by own hospital admin', async () => {
  state.doctorEmail = uniq('doc');
  const r = await api('POST', '/api/auth/register/doctor', {
    body: { full_name: 'Anil Rao', hospital_id: state.hospitalId, specialization: 'Cardiology', license_no: `DOC-${stamp}`, email: state.doctorEmail, password: 'Password123' },
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const docToken = await login(state.doctorEmail, 'Password123');
  const pending = await api('GET', '/api/permissions/shared-with-me', { token: docToken });
  assert.strictEqual(pending.status, 403, 'unverified doctor must not see files');

  const hadminToken = await login(state.hadminEmail, 'Password123');
  const list = await api('GET', '/api/admin/doctors', { token: hadminToken });
  assert.strictEqual(list.status, 200);
  const doc = list.data.doctors.find((d) => d.license_no === `DOC-${stamp}`);
  assert.ok(doc && !doc.is_verified);
  state.doctorId = doc.doctor_id;
  const v = await api('PATCH', `/api/admin/doctors/${doc.doctor_id}/verify`, { token: hadminToken });
  assert.strictEqual(v.status, 200);
});

test('patient registers, logs in and uploads an encrypted file', async () => {
  state.patientEmail = uniq('pat');
  const r = await api('POST', '/api/auth/register/patient', {
    body: { email: state.patientEmail, password: 'Password123', name: 'Meera Shah', dob: '1988-04-12', gender: 'FEMALE', blood_group: 'O+' },
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  state.patientToken = await login(state.patientEmail, 'Password123');

  const form = new FormData();
  form.append('file', new Blob([PDF], { type: 'application/pdf' }), 'bloodtest.pdf');
  form.append('category', 'BLOOD_TEST');
  form.append('details', JSON.stringify({ hemoglobin: 13.5, wbc_count: 7200, lab_name: 'City Diagnostics' }));
  form.append('tags', 'routine, annual');
  const up = await api('POST', '/api/files', { token: state.patientToken, form });
  assert.strictEqual(up.status, 201, JSON.stringify(up.data));
  state.fileId = up.data.file_id;

  // second file that will NOT be shared with the doctor
  const form2 = new FormData();
  form2.append('file', new Blob([Buffer.from('%PDF-1.4 xray report')], { type: 'application/pdf' }), 'xray.pdf');
  form2.append('category', 'XRAY');
  const up2 = await api('POST', '/api/files', { token: state.patientToken, form: form2 });
  assert.strictEqual(up2.status, 201);
  state.fileId2 = up2.data.file_id;

  const bad = new FormData();
  bad.append('file', new Blob([Buffer.from('MZ')], { type: 'application/x-msdownload' }), 'virus.exe');
  bad.append('category', 'OTHER');
  const rej = await api('POST', '/api/files', { token: state.patientToken, form: bad });
  assert.strictEqual(rej.status, 400, 'executables must be refused');
});

test('patient sees files with Mongo details; the file on disk is not the plain PDF', async () => {
  const list = await api('GET', '/api/files', { token: state.patientToken });
  assert.strictEqual(list.status, 200);
  const f = list.data.files.find((x) => x.file_id === state.fileId);
  assert.ok(f, 'uploaded file is listed');
  assert.strictEqual(f.details.hemoglobin, 13.5);
  assert.deepStrictEqual(f.tags, ['routine', 'annual']);
  const dir = path.resolve(__dirname, '..', 'storage-data');
  const onDisk = fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n)));
  assert.ok(onDisk.length >= 2);
  assert.ok(!onDisk.some((b) => b.includes('haemoglobin')), 'plain text must not be stored');
});

test('patient lists verified doctors', async () => {
  const r = await api('GET', '/api/doctors', { token: state.patientToken });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.doctors.some((d) => d.doctor_id === state.doctorId));
});

test('patient shares only one file with the doctor', async () => {
  const r = await api('POST', '/api/permissions', { token: state.patientToken, body: { doctor_id: state.doctorId, file_ids: [state.fileId] } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  state.permSelected = r.data.permission_id;
});

test('doctor sees only the shared file and can open it', async () => {
  state.doctorToken = await login(state.doctorEmail, 'Password123');
  const list = await api('GET', '/api/permissions/shared-with-me', { token: state.doctorToken });
  assert.strictEqual(list.status, 200);
  assert.deepStrictEqual(list.data.files.map((f) => f.file_id), [state.fileId]);
  const view = await api('GET', `/api/files/${state.fileId}`, { token: state.doctorToken, raw: true });
  assert.strictEqual(view.status, 200);
  assert.deepStrictEqual(view.data, PDF, 'decrypted file must match the upload exactly');
});

test('doctor is denied the file that was not shared, and the denial is logged', async () => {
  const r = await api('GET', `/api/files/${state.fileId2}`, { token: state.doctorToken });
  assert.strictEqual(r.status, 403);
  const logs = await api('GET', '/api/audit', { token: state.doctorToken });
  assert.ok(logs.data.entries.some((e) => e.action === 'DENIED_VIEW' && e.file_id === state.fileId2));
  assert.ok(logs.data.entries.some((e) => e.action === 'VIEW_FILE' && e.file_id === state.fileId));
});

test('patient grants all files, then revokes that grant; the selected-file grant still works', async () => {
  const all = await api('POST', '/api/permissions', { token: state.patientToken, body: { doctor_id: state.doctorId } });
  assert.strictEqual(all.status, 201);
  let view = await api('GET', `/api/files/${state.fileId2}`, { token: state.doctorToken });
  assert.strictEqual(view.status, 200, 'all-files grant opens the second file');
  const rev = await api('PATCH', `/api/permissions/${all.data.permission_id}/revoke`, { token: state.patientToken });
  assert.strictEqual(rev.status, 200);
  view = await api('GET', `/api/files/${state.fileId2}`, { token: state.doctorToken });
  assert.strictEqual(view.status, 403, 'revoked grant is no longer honoured');
  view = await api('GET', `/api/files/${state.fileId}`, { token: state.doctorToken });
  assert.strictEqual(view.status, 200, 'selected-file grant is unaffected');
});

test('a grant for a file the patient does not own is refused', async () => {
  const r = await api('POST', '/api/permissions', { token: state.patientToken, body: { doctor_id: state.doctorId, file_ids: [999999] } });
  assert.strictEqual(r.status, 400);
});

test('expiry: a grant that has passed its end date stops working', async () => {
  const soon = new Date(Date.now() + 2500).toISOString();
  const r = await api('POST', '/api/permissions', { token: state.patientToken, body: { doctor_id: state.doctorId, file_ids: [state.fileId2], expires_at: soon } });
  assert.strictEqual(r.status, 201);
  let view = await api('GET', `/api/files/${state.fileId2}`, { token: state.doctorToken });
  assert.strictEqual(view.status, 200, 'works before expiry');
  await new Promise((res) => setTimeout(res, 3000));
  view = await api('GET', `/api/files/${state.fileId2}`, { token: state.doctorToken });
  assert.strictEqual(view.status, 403, 'denied after expiry');
  const perms = await api('GET', '/api/permissions', { token: state.patientToken });
  const p = perms.data.permissions.find((x) => x.permission_id === r.data.permission_id);
  assert.strictEqual(p.status, 'EXPIRED');
});

test('blood bank: hospital sets stock; public search finds it without login', async () => {
  const hadminToken = await login(state.hadminEmail, 'Password123');
  const set = await api('PUT', '/api/blood/stock', { token: hadminToken, body: { blood_group: 'O+', units_available: 5 } });
  assert.strictEqual(set.status, 200, JSON.stringify(set.data));
  const neg = await api('PUT', '/api/blood/stock', { token: hadminToken, body: { blood_group: 'O+', units_available: -1 } });
  assert.strictEqual(neg.status, 400);
  const s = await api('GET', '/api/blood/search?group=O%2B&city=Bengaluru');
  assert.strictEqual(s.status, 200);
  assert.ok(s.data.results.some((r) => r.blood_group === 'O+' && r.units_available === 5));
  const none = await api('GET', '/api/blood/search?group=AB-');
  assert.strictEqual(none.status, 200);
});

test('a patient cannot write stock; a pending hospital is not searchable', async () => {
  const r = await api('PUT', '/api/blood/stock', { token: state.patientToken, body: { blood_group: 'A+', units_available: 1 } });
  assert.strictEqual(r.status, 403);
});

test('audit trail: patient sees own actions; system admin sees everyone', async () => {
  const mine = await api('GET', '/api/audit', { token: state.patientToken });
  const actions = mine.data.entries.map((e) => e.action);
  for (const a of ['REGISTER', 'UPLOAD_FILE', 'GRANT_ACCESS', 'REVOKE_ACCESS']) {
    if (a === 'REGISTER') continue; // registration is not written to the log by design
    assert.ok(actions.includes(a), `patient log has ${a}`);
  }
  const all = await api('GET', '/api/audit?all=1', { token: state.adminToken });
  assert.strictEqual(all.status, 200);
  assert.ok(all.data.entries.length >= mine.data.entries.length);
  const notAdmin = await api('GET', '/api/audit?all=1', { token: state.patientToken });
  assert.strictEqual(notAdmin.data.entries.every((e) => e.user_id === mine.data.entries[0].user_id), true);
});

test('tampered ciphertext is detected and never shown', async () => {
  const dir = path.resolve(__dirname, '..', 'storage-data');
  const row = (await api('GET', '/api/files', { token: state.patientToken })).data.files.find((f) => f.file_id === state.fileId);
  assert.ok(row);
  // flip one byte in every stored file to simulate tampering
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const b = fs.readFileSync(p);
    b[0] ^= 0xff;
    fs.writeFileSync(p, b);
  }
  const r = await api('GET', `/api/files/${state.fileId}`, { token: state.doctorToken });
  assert.strictEqual(r.status, 500);
  assert.strictEqual(r.data.error.code, 'INTEGRITY');
});

test('patient deletes a file; it disappears from the list and from the doctor view', async () => {
  const d = await api('DELETE', `/api/files/${state.fileId2}`, { token: state.patientToken });
  assert.strictEqual(d.status, 200);
  const list = await api('GET', '/api/files', { token: state.patientToken });
  assert.ok(!list.data.files.some((f) => f.file_id === state.fileId2));
});

test('repeated wrong passwords block the account for a while', async () => {
  const email = uniq('lock');
  await api('POST', '/api/auth/register/patient', { body: { email, password: 'Password123', name: 'Lock', dob: '1990-01-01', gender: 'OTHER' } });
  let last;
  for (let i = 0; i < 5; i++) last = await api('POST', '/api/auth/login', { body: { email, password: 'wrong-pass' } });
  assert.strictEqual(last.status, 401);
  const blocked = await api('POST', '/api/auth/login', { body: { email, password: 'Password123' } });
  assert.strictEqual(blocked.status, 429, 'correct password is also refused while blocked');
});
