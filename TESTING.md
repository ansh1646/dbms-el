# Test report

Verified on a clean install with MySQL 8.0.33, MongoDB 8.3, Node.js 22, using the restricted
application user (privileges on the `medvault` schema only) and `--log-bin-trust-function-creators=1`
(the same settings docker-compose.yml uses).

| Suite | Command | Result | What it covers |
|---|---|---|---|
| Unit: crypto, schema parser | `npm test` | 6 / 6 | AES-256-GCM round trip, tamper detection, wrong key, key length, fresh IV, DELIMITER handling |
| Pinata adapter (stand-in server) | `npm test` | 2 / 2 | Upload with private-network flag and auth header, download, delete, error on missing key |
| End-to-end: API + MySQL + MongoDB | `npm run test:e2e` | 20 / 20 | Hospital approval, doctor verification, upload (encrypted on disk), sharing one file, denial of unshared file (logged), all-files grant and revoke, expiry, invalid grant refused, public blood search, stock rules, audit visibility by role, tampered file refused, file deletion, login lockout after repeated failures |
| UI logic (jsdom) | `npm run test:ui` | 2 / 2 | Hospital admin: sees pending doctors, verifies one, saves stock. Doctor: waiting notice when unverified, shared-files screen when verified. No JavaScript errors |
| Database: cross-patient trigger | manual SQL | pass | A file-specific grant for another patient's file is refused by MySQL (SQLSTATE 45000) |
| Frontend in emulated browser | manual | pass | Public blood search, admin login, patient registration and all four patient tabs |
| Packaged zip, unpacked to empty folder | e2e + unit | 19 / 19 e2e and 6 / 6 unit at packaging time | Confirms the zip runs with `npm ci` and the README steps |

**Not verified in this environment**
- Docker and docker-compose (Docker is not available here). The Dockerfile and compose file were checked by reading only.
- Pinata live service (no account and no access to Pinata from the build environment). The adapter is tested against a stand-in only.
- Real browsers and real devices. UI logic was tested in jsdom, not in a browser.
- Hosting online. Not done; the README describes the options.
