'use strict';

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });

const baseUrl = (process.env.BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
const password = process.env.DEMO_PASSWORD || 'DemoPass123!';
const runId = process.env.DEMO_RUN_ID || new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const bloodGroups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

if (!/^[a-zA-Z0-9-]{1,32}$/.test(runId)) {
  throw new Error('DEMO_RUN_ID must contain 1-32 letters, numbers, or hyphens');
}
if (password.length < 8) {
  throw new Error('DEMO_PASSWORD must be at least 8 characters');
}

function emailFor(role, name) {
  return `demo.${role}.${name}.${runId}@medvault.test`;
}

async function api(method, route, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) {
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const response = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const isJson = (response.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await response.json() : await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${route} failed (${response.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function login(email, loginPassword = password) {
  const result = await api('POST', '/api/auth/login', { body: { email, password: loginPassword } });
  return result;
}

function createPdf(label) {
  const stream = `BT\n/F1 18 Tf\n72 720 Td\n(MedVault demo: ${label}) Tj\nET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}endstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

async function registerAndApproveHospital(adminToken, hospital, index) {
  const email = emailFor('hospital', `admin${index}`);
  await api('POST', '/api/auth/register/hospital', {
    body: {
      hospital_name: hospital.name,
      license_no: `DEMO-${runId}-H${index}`,
      city: hospital.city,
      email,
      password,
    },
  });
  const admin = await login(email);
  const pending = await api('GET', '/api/admin/hospitals?status=PENDING', { token: adminToken });
  const record = pending.hospitals.find((item) => item.license_no === `DEMO-${runId}-H${index}`);
  if (!record) throw new Error(`Could not find the newly registered hospital ${hospital.name}`);

  await api('PATCH', `/api/admin/hospitals/${record.hospital_id}`, {
    token: adminToken,
    body: { status: 'APPROVED' },
  });
  return { ...admin, email, hospitalId: record.hospital_id, name: hospital.name };
}

async function registerAndVerifyDoctor(hospitalAdmin, doctor) {
  const email = emailFor('doctor', doctor.slug);
  const license = `DEMO-${runId}-D-${doctor.slug}`;
  await api('POST', '/api/auth/register/doctor', {
    body: {
      full_name: doctor.name,
      hospital_id: hospitalAdmin.hospitalId,
      specialization: doctor.specialization,
      license_no: license,
      email,
      password,
    },
  });
  const account = await login(email);
  const doctors = await api('GET', '/api/admin/doctors', { token: hospitalAdmin.token });
  const record = doctors.doctors.find((item) => item.license_no === license);
  if (!record) throw new Error(`Could not find the newly registered doctor ${doctor.name}`);

  await api('PATCH', `/api/admin/doctors/${record.doctor_id}/verify`, { token: hospitalAdmin.token });
  return { ...account, email, doctorId: record.doctor_id, name: doctor.name };
}

async function registerPatient(patient) {
  const email = emailFor('patient', patient.slug);
  await api('POST', '/api/auth/register/patient', {
    body: {
      email,
      password,
      name: patient.name,
      dob: patient.dob,
      gender: patient.gender,
      blood_group: patient.bloodGroup,
      address: patient.address,
    },
  });
  return { ...(await login(email)), email, name: patient.name };
}

async function uploadDemoFile(patient, file) {
  const form = new FormData();
  form.append('file', new Blob([createPdf(file.category)], { type: 'application/pdf' }), `${file.category.toLowerCase()}.pdf`);
  form.append('category', file.category);
  form.append('details', JSON.stringify({ demo: true, summary: 'Fictional sample record for testing only' }));
  form.append('tags', 'demo, sample');
  const uploaded = await api('POST', '/api/files', { token: patient.token, form });
  return uploaded.file_id;
}

async function main() {
  const health = await api('GET', '/api/health');
  if (health.status !== 'ok') throw new Error(`Unexpected API health response: ${JSON.stringify(health)}`);

  const adminEmail = process.env.SYSTEM_ADMIN_EMAIL || 'admin@medvault.local';
  const systemAdmin = await login(adminEmail, process.env.SYSTEM_ADMIN_PASSWORD || 'ChangeMe123!');

  const hospitals = [];
  const hospitalDetails = [
    { name: `MedVault Demo City Hospital ${runId}`, city: 'Bengaluru' },
    { name: `MedVault Demo Lakeside Hospital ${runId}`, city: 'Mysuru' },
  ];
  for (let i = 0; i < hospitalDetails.length; i += 1) {
    const hospital = await registerAndApproveHospital(systemAdmin.token, hospitalDetails[i], i + 1);
    hospitals.push(hospital);
    for (let j = 0; j < bloodGroups.length; j += 1) {
      await api('PUT', '/api/blood/stock', {
        token: hospital.token,
        body: { blood_group: bloodGroups[j], units_available: (i + 1) * 3 + j },
      });
    }
  }

  const doctors = [];
  const doctorDetails = [
    { slug: 'cardio', name: 'Avery Demo', specialization: 'Cardiology', hospital: hospitals[0] },
    { slug: 'general', name: 'Jordan Sample', specialization: 'General Medicine', hospital: hospitals[0] },
    { slug: 'neuro', name: 'Morgan Test', specialization: 'Neurology', hospital: hospitals[1] },
  ];
  for (const doctor of doctorDetails) {
    doctors.push(await registerAndVerifyDoctor(doctor.hospital, doctor));
  }

  const patients = [];
  const patientDetails = [
    {
      slug: 'one',
      name: 'Taylor Example',
      dob: '1990-04-12',
      gender: 'OTHER',
      bloodGroup: 'O+',
      address: '100 Demo Street, Bengaluru',
    },
    {
      slug: 'two',
      name: 'Casey Example',
      dob: '1985-09-23',
      gender: 'FEMALE',
      bloodGroup: 'A+',
      address: '200 Sample Road, Mysuru',
    },
  ];
  for (const patient of patientDetails) patients.push(await registerPatient(patient));

  const categories = ['BLOOD_TEST', 'XRAY', 'MRI', 'PRESCRIPTION', 'REPORT', 'OTHER'];
  const patientOneFiles = [];
  for (const category of categories) {
    patientOneFiles.push(await uploadDemoFile(patients[0], { category }));
  }
  await uploadDemoFile(patients[1], { category: 'PRESCRIPTION' });
  await uploadDemoFile(patients[1], { category: 'REPORT' });

  await api('POST', '/api/permissions', {
    token: patients[0].token,
    body: { doctor_id: doctors[0].doctorId, file_ids: [patientOneFiles[0], patientOneFiles[2]] },
  });
  await api('POST', '/api/permissions', {
    token: patients[0].token,
    body: { doctor_id: doctors[2].doctorId },
  });
  await api('POST', '/api/permissions', {
    token: patients[1].token,
    body: { doctor_id: doctors[1].doctorId },
  });

  console.log(`Demo data created successfully (run ID: ${runId})`);
  console.log(`App: ${baseUrl}`);
  console.log(`Demo password for all seeded accounts: ${password}`);
  console.log('Logins:');
  for (const hospital of hospitals) console.log(`  Hospital admin (${hospital.name}): ${hospital.email}`);
  for (const doctor of doctors) console.log(`  Doctor (${doctor.name}): ${doctor.email}`);
  for (const patient of patients) console.log(`  Patient (${patient.name}): ${patient.email}`);
  console.log(`System admin: ${adminEmail} (password is the one configured in backend/.env)`);
  console.log('Demo data includes all six medical-file categories, two approved hospitals, all blood groups, verified doctors, and patient-doctor file grants.');
}

main().catch((error) => {
  console.error('Demo data seeding failed:', error.message);
  process.exitCode = 1;
});
