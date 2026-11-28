'use strict';
// Drives the real frontend script inside an emulated DOM (jsdom) against the running API.
// Covers the hospital-admin and doctor screens, which the API tests do not touch.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const BASE = process.env.BASE_URL || 'http://localhost:4000';
const ADMIN = { email: process.env.SYSTEM_ADMIN_EMAIL || 'admin@medvault.local', password: process.env.SYSTEM_ADMIN_PASSWORD || 'AdminPass123!' };
const FRONT = path.join(__dirname, '..', '..', 'frontend');
const stamp = Date.now().toString(36);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, route, tokenOrOpts, maybeBody) {
  // accepts api(m, r, token, body) or api(m, r, { body })
  const token = typeof tokenOrOpts === 'string' ? tokenOrOpts : undefined;
  const body = typeof tokenOrOpts === 'object' && tokenOrOpts !== null ? tokenOrOpts.body : maybeBody;
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + route, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function openApp() {
  const html = fs.readFileSync(path.join(FRONT, 'index.html'), 'utf8').replace('<script src="app.js"></script>', '');
  const js = fs.readFileSync(path.join(FRONT, 'app.js'), 'utf8');
  const errors = [];
  const dom = new JSDOM(html, { url: BASE + '/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = (url, opts) => fetch(url.startsWith('http') ? url : BASE + url, opts);
  w.confirm = () => true;
  w.addEventListener('error', (e) => errors.push(e.message));
  w.eval(js);
  const btn = (text) => [...w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
  const submit = (form) => form.dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  const set = (form, name, value) => { form.querySelector(`[name=${name}]`).value = value; };
  return { w, errors, btn, submit, set };
}

async function uiLogin(ui, email, password) {
  ui.btn('Log in').click(); await wait(120);
  const lf = ui.w.document.getElementById('loginForm');
  ui.set(lf, 'email', email); ui.set(lf, 'password', password);
  ui.submit(lf); await wait(700);
}

test('hospital admin: sees pending doctors, verifies one, saves blood stock', async () => {
  // set up: approved hospital with an admin, and a doctor waiting for verification
  const hadmin = `hadmin.${stamp}@test.medvault`;
  const doc = `docui.${stamp}@test.medvault`;
  const reg = await api('POST', '/api/auth/register/hospital', { body: { hospital_name: `UI Hospital ${stamp}`, license_no: `UIH-${stamp}`, city: 'Pune', email: hadmin, password: 'Password123' } });
  assert.strictEqual(reg.status, 201);
  const adminTok = (await api('POST', '/api/auth/login', { body: ADMIN })).data.token;
  const list = await api('GET', '/api/admin/hospitals?status=PENDING', adminTok);
  const h = list.data.hospitals.find((x) => x.license_no === `UIH-${stamp}`);
  await api('PATCH', `/api/admin/hospitals/${h.hospital_id}`, adminTok, { status: 'APPROVED' });
  const dreg = await api('POST', '/api/auth/register/doctor', { body: { full_name: 'Sita Verma', hospital_id: h.hospital_id, specialization: 'Neurology', license_no: `UID-${stamp}`, email: doc, password: 'Password123' } });
  assert.strictEqual(dreg.status, 201);

  const ui = openApp();
  await uiLogin(ui, hadmin, 'Password123');
  assert.match(ui.w.document.getElementById('who').textContent, /hospital admin/);
  ui.btn('Our hospital').click(); await wait(600);
  let panel = ui.w.document.getElementById('panel').textContent;
  assert.match(panel, /Sita Verma/);
  assert.match(panel, /Pending/);

  // click Verify on Sita's row
  const verify = [...ui.w.document.querySelectorAll('[data-ver]')].find((b) => b.closest('tr').textContent.includes('Sita Verma'));
  assert.ok(verify, 'verify button exists for the pending doctor');
  verify.click(); await wait(700);
  assert.match(ui.w.document.getElementById('panel').textContent, /Verified/);

  // blood stock tab
  ui.w.document.querySelector('[data-tab=stock]').click(); await wait(600);
  const sf = ui.w.document.getElementById('stockForm');
  ui.set(sf, 'blood_group', 'B-'); ui.set(sf, 'units_available', '4');
  ui.submit(sf); await wait(700);
  assert.match(ui.w.document.getElementById('stockList').textContent, /B-/);
  assert.strictEqual(ui.errors.length, 0, 'no JavaScript errors: ' + ui.errors.join('; '));
  ui.w.close();
});

test('doctor: verified doctor sees the shared-files screen; unverified sees the waiting notice', async () => {
  const adminTok = (await api('POST', '/api/auth/login', { body: ADMIN })).data.token;
  const hs = (await api('GET', '/api/admin/hospitals?status=APPROVED', adminTok)).data.hospitals;
  assert.ok(hs.length > 0);
  // unverified doctor (new) -> waiting notice
  const waiting = `docwait.${stamp}@test.medvault`;
  await api('POST', '/api/auth/register/doctor', { body: { full_name: 'Ravi Kumar', hospital_id: hs[0].hospital_id, specialization: 'ENT', license_no: `DW-${stamp}`, email: waiting, password: 'Password123' } });
  const ui = openApp();
  await uiLogin(ui, waiting, 'Password123');
  ui.btn('Shared with me').click(); await wait(400);
  assert.match(ui.w.document.getElementById('app').textContent, /waiting for verification/);
  ui.btn('Log out').click(); await wait(100);

  // verified doctor from the previous test -> shared-files screen loads
  await uiLogin(ui, `docui.${stamp}@test.medvault`, 'Password123');
  ui.btn('Shared with me').click(); await wait(500);
  assert.match(ui.w.document.getElementById('app').textContent, /Files shared with me/);
  assert.match(ui.w.document.getElementById('app').textContent, /No patient has shared a file/);
  assert.strictEqual(ui.errors.length, 0, 'no JavaScript errors: ' + ui.errors.join('; '));
  ui.w.close();
});
