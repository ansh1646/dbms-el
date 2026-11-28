# MedVault

Secure medical file repository with a centralized blood bank directory.

- **Patients** keep their medical files in one place (encrypted), choose which verified doctor may see which file, can set an end date, can revoke access at any time, and see a full log of every access.
- **Doctors** register under an approved hospital, are verified by that hospital's admin, and open only the files a patient has shared with them.
- **Hospitals** register, are approved by the system admin, verify their doctors, and keep their blood stock up to date.
- **Anyone** can search for blood by group and city without logging in.

Built with Node.js (Express), MySQL 8, MongoDB 7, and AES-256-GCM encryption. Files are stored encrypted in a local folder by default, or in Pinata private IPFS when configured.

---

## 1. What you need

| Option | Needs |
|---|---|
| **A. Docker (recommended)** | Docker Desktop or Docker Engine with Compose v2 |
| **B. Without Docker** | Node.js 20 or newer, MySQL 8.0, MongoDB 6 or 7 |

---

## 2. Quick start with Docker (about 5 minutes)

```bash
# 1. go to the project folder
cd medvault

# 2. create your settings file
cp .env.example .env

# 3. generate the two secrets and paste them into .env
node -e "console.log('MEDVAULT_ENC_KEY=' + require('crypto').randomBytes(32).toString('base64'))"
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('base64'))"
#    edit .env: set MEDVAULT_ENC_KEY, JWT_SECRET, MYSQL_ROOT_PASSWORD, MYSQL_PASSWORD,
#    SYSTEM_ADMIN_PASSWORD (use strong values)

# 4. start everything
docker compose up --build -d

# 5. check it is running
curl http://localhost:4000/api/health
```

Open **http://localhost:4000** in a browser.

The first start creates the database tables, the expiry job, and the system admin account (email and password from `.env`).

To stop: `docker compose down`. To stop and erase all data: `docker compose down -v`.

> **Keep `MEDVAULT_ENC_KEY` safe.** If you lose it, the encrypted files cannot be opened again. Do not change it after files have been uploaded.

---

## 3. Running without Docker

### 3.1 Start the databases

Use any MySQL 8.0 server and MongoDB 6 or 7. Start MySQL with these two settings (both are required):

```
event_scheduler = ON
log_bin_trust_function_creators = 1     # needed if binary logging is on and the app user is not SUPER
```

Create an application user with rights on the `medvault` schema (the app creates the schema itself):

```sql
CREATE USER 'medvault'@'localhost' IDENTIFIED BY 'choose-a-password';
GRANT ALL PRIVILEGES ON medvault.* TO 'medvault'@'localhost';
```

MongoDB needs no setup; the app creates its collections.

### 3.2 Configure and start the API

```bash
cd backend
cp .env.example .env          # then edit the values (see section 5)
npm install                   # installs the packages listed in package.json
npm start
```

Then open **http://localhost:4000**.

### 3.3 Frontend

The web interface is in the `frontend/` folder. The API serves it, so there is nothing else to start. If you want to host the frontend separately, set `CORS_ORIGIN` to its address.

---

## 4. Using the system (first run)

1. **Log in as the system admin** with `SYSTEM_ADMIN_EMAIL` and `SYSTEM_ADMIN_PASSWORD`.
2. **Register a hospital** (Register → Hospital). It stays *pending* until approved.
3. **Approve it** (Admin → Hospitals → Approve).
4. **Register a doctor** (Register → Doctor) and choose the approved hospital.
5. **Verify the doctor** – log in as the hospital admin, then Our hospital → Doctors → Verify.
6. **Register a patient** (Register → Patient), upload a report (My records → My files).
7. **Share** (Share with doctor): choose a verified doctor, tick files (or none for all files), optionally set an end date.
8. **Doctor** logs in → Shared with me → Open.
9. **Revoke** any time from Who has access. Every step appears in My activity (patient) or All activity (system admin).

---

## 5. Settings (`.env`)

| Variable | Required | Meaning |
|---|---|---|
| `MEDVAULT_ENC_KEY` | yes | 32-byte key, base64. Encrypts every file. Keep it secret and backed up. |
| `JWT_SECRET` | yes | Signs login tokens. At least 32 random characters. |
| `SYSTEM_ADMIN_EMAIL` / `SYSTEM_ADMIN_PASSWORD` | yes | Created on first start. Change the password after the first login. |
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` | yes | MySQL connection. |
| `MYSQL_SOCKET` | no | Unix socket path, used instead of host and port. |
| `MONGO_URI` | yes | MongoDB connection string. |
| `STORAGE_MODE` | no | `local` (default) or `pinata`. |
| `LOCAL_STORAGE_DIR` | no | Folder for encrypted files in local mode. Default `./storage-data`. |
| `PINATA_JWT`, `PINATA_GATEWAY`, `PINATA_GATEWAY_TOKEN` | Pinata mode | Pinata access keys (see section 6). |
| `CORS_ORIGIN` | no | Allowed website origin(s), comma separated. Default `*`. |
| `PORT` | no | Default 4000. |

---

## 6. Using Pinata private IPFS (optional)

1. Create an account at pinata.cloud and create an API key with **file upload** and **file read** permissions.
2. Put the JWT in `PINATA_JWT`, your gateway domain in `PINATA_GATEWAY`, and a gateway access token in `PINATA_GATEWAY_TOKEN`.
3. Set `STORAGE_MODE=pinata` and restart.

Files are still encrypted by MedVault **before** they leave your server. Pinata only ever stores ciphertext.

> The Pinata adapter is covered by tests against a local stand-in server (`npm test`), which checks the request format and response handling. It has not been run against a live Pinata account, so test one upload and one view before your presentation. If Pinata is unavailable, switch back to `STORAGE_MODE=local`.

---

## 7. Running the tests

Unit tests (encryption, schema statement parser, Pinata adapter against a local stand-in) need nothing running:

```bash
cd backend
npm test
```

Browser-logic tests for the admin and doctor screens (need the API running, see below):

```bash
npm run test:ui
```

Run everything in one go with the API running: `npm run test:all`.

End-to-end tests call the running API and check the whole workflow against the real databases: registration, approval, verification, upload, sharing, denial, revocation, expiry, blood search, the audit log, and tamper detection.

```bash
# terminal 1
cd backend && npm start
# terminal 2
cd backend && npm run test:e2e
```

Set `BASE_URL` if the API is not on `http://localhost:4000`, and `SYSTEM_ADMIN_EMAIL` / `SYSTEM_ADMIN_PASSWORD` if they differ from the defaults.

### Seed demo accounts and data

With the API and databases running, create a complete set of sample accounts and linked data:

```bash
cd backend
npm run seed:demo
```

The script uses the configured system admin to approve two demo hospitals, registers and verifies three doctors, creates two patients, uploads sample records for all six file categories, adds stock for every blood group, and creates both selected-file and all-file sharing grants. It prints the login emails and shared password (`DemoPass123!` by default) when finished. The system admin password remains the one in `backend/.env`.

All seeded hospital, doctor, and patient accounts use the password `DemoPass123!` unless `DEMO_PASSWORD` is set. Each run uses a unique suffix in account emails and licence numbers and adds a fresh dataset; it does not remove existing data. Set `BASE_URL` if the API is not at `http://localhost:4000`. This is sample data for local/demo testing only; do not use the default password in a deployed environment.

---

## 8. Deploying online

The project runs anywhere that runs Docker containers. Two common routes:

**A. A cloud container service** (for example Render, Railway, or Google Cloud Run):
- Deploy this repository using the `Dockerfile`.
- Use managed MySQL 8 and managed MongoDB (MongoDB Atlas works well) and put their connection values in the service's environment settings.
- Set the variables from section 5. Keep `MEDVAULT_ENC_KEY` in the platform's secret store.
- Make sure MySQL has binary logging set to trust function creators, or that the database user is allowed to create triggers.
- Give the service a public HTTPS address.

**B. A Linux server (VPS)** with Docker:
- Copy the project, create `.env`, run `docker compose up -d`.
- Put a reverse proxy with HTTPS in front of port 4000 (for example Caddy, which obtains certificates automatically).
- Back up the `mysql-data`, `mongo-data`, and `storage-data` volumes, together with your `.env` file.

**Before going live:** change every default password, serve only over HTTPS, set `CORS_ORIGIN` to your own domain, and test one full run of section 4 on the live address.

---

## 9. Project layout

```
medvault/
├── README.md                 this file
├── Dockerfile                builds the API image (also serves the frontend)
├── docker-compose.yml        MySQL + MongoDB + API
├── .env.example              settings template
├── database/
│   └── schema.sql            MySQL schema: tables, views, trigger, expiry event
├── backend/
│   ├── package.json
│   ├── src/
│   │   ├── index.js          start-up: database, admin account, server
│   │   ├── app.js            routes and error handling
│   │   ├── config.js         settings from .env
│   │   ├── db/               MySQL pool, schema runner, MongoDB connection
│   │   ├── models/           MongoDB models (file details, audit log)
│   │   ├── lib/              encryption, login checks, audit writer, helpers
│   │   ├── storage/          local folder and Pinata adapters
│   │   └── routes/           auth, files, permissions, blood, admin, audit, public
│   ├── tests/                unit and end-to-end tests
│   └── scripts/gen-key.js    prints fresh secrets
└── frontend/
    ├── index.html
    ├── app.js                the whole web interface (one screen per role)
    └── styles.css
```

---

## 10. API overview

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/api/auth/register/patient` | public | Patient sign-up |
| POST | `/api/auth/register/doctor` | public | Doctor sign-up (needs verification) |
| POST | `/api/auth/register/hospital` | public | Hospital and its admin (needs approval) |
| POST | `/api/auth/login` | public | Returns a token |
| GET | `/api/hospitals/approved` | public | Hospitals for the doctor form |
| GET | `/api/blood/search?group=&city=` | public | Emergency blood search (rate limited) |
| POST | `/api/files` | patient | Upload and encrypt a file |
| GET | `/api/files` | patient | List own files with details |
| GET | `/api/files/:id` | patient, verified doctor | View the decrypted file |
| DELETE | `/api/files/:id` | patient | Delete own file |
| GET | `/api/doctors` | patient | Verified doctors to share with |
| POST | `/api/permissions` | patient | Grant access (all files or selected) |
| GET | `/api/permissions` | patient | Own grants and their status |
| PATCH | `/api/permissions/:id/revoke` | patient | Revoke a grant |
| GET | `/api/permissions/shared-with-me` | verified doctor | Files shared with the doctor |
| GET | `/api/admin/hospitals` | system admin | All hospitals |
| PATCH | `/api/admin/hospitals/:id` | system admin | Approve or reject |
| GET | `/api/admin/doctors` | hospital admin | Doctors of own hospital |
| PATCH | `/api/admin/doctors/:id/verify` | hospital admin | Verify a doctor |
| GET | `/api/blood/stock` | hospital admin | Own stock |
| PUT | `/api/blood/stock` | hospital admin | Set units for a blood group |
| GET | `/api/audit` | any logged-in user | Own activity (`?all=1` for system admin) |
| GET | `/api/health` | public | Status check |

Errors always return `{ "error": { "code", "message" } }`. Internal details are never shown to the browser.

---

## SQL query guide

For explanations of the relational schema, views, trigger, scheduled event, and API queries, see [`database/SQL_QUERY_GUIDE.md`](database/SQL_QUERY_GUIDE.md).

---

## 11. Security summary

- Passwords are hashed with bcrypt (cost 12).
- Every file is encrypted with AES-256-GCM before storage. The auth tag detects any change; a changed file is refused with an integrity error.
- After 5 failed logins for an email address, that address is blocked for 15 minutes.
- Access is checked on every request: role first, then ownership or an active, unexpired permission.
- A database trigger refuses a file-specific grant for a file that belongs to another patient, even if the application check were bypassed.
- SQL uses parameterized queries throughout.
- Every upload, view, denied view, grant, revoke, deletion, approval, and stock change is written to the audit log, which the app never edits.
- The public blood search is read-only, rate limited, and exposes no patient data.

**Known limits (for the report's "future work" section):** no two-factor login, no password reset by email, no automated backups, and the frontend keeps the login token in memory, so a page refresh asks the user to log in again.

---

## 12. Troubleshooting

| Problem | Fix |
|---|---|
| `MEDVAULT_ENC_KEY must decode to 32 bytes` | Generate the key with the command in section 2. Do not type it by hand. |
| `You do not have the SUPER privilege and binary logging is enabled` | Start MySQL with `--log-bin-trust-function-creators=1` (already in `docker-compose.yml`). |
| `Partial schema found` | The database was half-created by an earlier failed start. Run `DROP DATABASE medvault;` and start again (this deletes data, so only do it on a fresh install). |
| `connect ECONNREFUSED 127.0.0.1:27017` | MongoDB is not running. Start it or check `MONGO_URI`. |
| Expired grants still show as active | The expiry job needs `event_scheduler = ON`. The views already hide expired grants, so access is still blocked. |
| Upload fails with a storage error | In Pinata mode, check the keys and the gateway. Switch to `STORAGE_MODE=local` to continue. |
| "Your session has ended" | Tokens last one hour. Log in again. |
