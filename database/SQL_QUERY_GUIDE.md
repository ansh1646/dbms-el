# MedVault SQL Query Guide

This guide collects the MySQL schema commands and the SQL queries used by the
MedVault API. Each section explains what the statements do and which feature
uses them. SQL comments are explanatory; they are not required when running a
query.

The application sends parameterized queries through `mysql2`. A `?` is a
placeholder for a value supplied separately by the application; do not
concatenate user input into SQL. Some statements below are reference snippets,
not a script to run from top to bottom. In particular, the `CREATE TABLE`
statements are already applied at startup from `schema.sql`.

## 1. Create the database

Used by `backend/src/db/schemaRunner.js` before the tables and other schema
objects are created. `dbName` comes from the `MYSQL_DATABASE` configuration.

```sql
CREATE DATABASE IF NOT EXISTS `medvault`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

## 2. Relational schema

These are the eight tables in `database/schema.sql`. Primary keys uniquely
identify rows; foreign keys connect related records and help prevent orphaned
data.

### 2.1 `hospital`

Stores hospitals and their approval state. A hospital must be approved before
its doctors can register and its blood stock can be managed.

```sql
CREATE TABLE hospital (
    hospital_id  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name         VARCHAR(150) NOT NULL,
    license_no   VARCHAR(50)  NOT NULL UNIQUE,
    city         VARCHAR(80)  NOT NULL,
    status       ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING'
) ENGINE=InnoDB;
```

### 2.2 `user`

Stores login identities for all roles. Passwords are stored as bcrypt hashes,
not as plain text. A hospital admin's `hospital_id` links that login to its
hospital.

```sql
CREATE TABLE user (
    user_id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    email          VARCHAR(255) NOT NULL UNIQUE,
    password_hash  VARCHAR(255) NOT NULL,
    role           ENUM('PATIENT','DOCTOR','HOSPITAL_ADMIN','SYSTEM_ADMIN') NOT NULL,
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,
    hospital_id    INT UNSIGNED NULL,
    CONSTRAINT fk_user_hospital FOREIGN KEY (hospital_id) REFERENCES hospital(hospital_id)
        ON DELETE SET NULL
) ENGINE=InnoDB;
```

### 2.3 `patient`

Stores patient profile details. `user_id` is unique so one login can have only
one patient profile.

```sql
CREATE TABLE patient (
    patient_id   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id      INT UNSIGNED NOT NULL UNIQUE,
    name         VARCHAR(120) NOT NULL,
    dob          DATE NOT NULL,
    gender       ENUM('MALE','FEMALE','OTHER') NOT NULL,
    blood_group  ENUM('A+','A-','B+','B-','AB+','AB-','O+','O-') NULL,
    address      TEXT NULL,
    CONSTRAINT fk_patient_user FOREIGN KEY (user_id) REFERENCES user(user_id)
        ON DELETE CASCADE
) ENGINE=InnoDB;
```

### 2.4 `doctor`

Stores a doctor's professional profile and hospital affiliation.
`is_verified` starts false; a hospital admin verifies the doctor.

```sql
CREATE TABLE doctor (
    doctor_id       INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id         INT UNSIGNED NOT NULL UNIQUE,
    full_name       VARCHAR(120) NOT NULL,
    hospital_id     INT UNSIGNED NOT NULL,
    specialization  VARCHAR(100) NOT NULL,
    license_no      VARCHAR(50) NOT NULL UNIQUE,
    is_verified     BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT fk_doctor_user FOREIGN KEY (user_id) REFERENCES user(user_id)
        ON DELETE CASCADE,
    CONSTRAINT fk_doctor_hospital FOREIGN KEY (hospital_id) REFERENCES hospital(hospital_id)
        ON DELETE RESTRICT
) ENGINE=InnoDB;
```

### 2.5 `medical_file`

Stores searchable file metadata and encryption information. The encrypted
file bytes live in the configured file-storage adapter (local storage or
Pinata); they are not stored in this MySQL table.

```sql
CREATE TABLE medical_file (
    file_id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    patient_id       INT UNSIGNED NOT NULL,
    file_name        VARCHAR(255) NOT NULL,
    category         ENUM('BLOOD_TEST','XRAY','MRI','PRESCRIPTION','REPORT','OTHER') NOT NULL,
    ipfs_cid         VARCHAR(100) NOT NULL UNIQUE,
    pinata_file_id   VARCHAR(100) NOT NULL UNIQUE,
    encryption_iv    BINARY(12) NOT NULL,
    auth_tag         BINARY(16) NOT NULL,
    uploaded_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_file_patient FOREIGN KEY (patient_id) REFERENCES patient(patient_id)
        ON DELETE CASCADE,
    INDEX idx_file_patient (patient_id)
) ENGINE=InnoDB;
```

### 2.6 `access_permission`

Represents a patient's grant of access to a doctor. A permission with no
matching rows in `permission_file` grants access to all of that patient's
files; a permission with matching rows is limited to those files.

```sql
CREATE TABLE access_permission (
    permission_id  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    patient_id     INT UNSIGNED NOT NULL,
    doctor_id      INT UNSIGNED NOT NULL,
    granted_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at     DATETIME NULL,
    status         ENUM('ACTIVE','REVOKED','EXPIRED') NOT NULL DEFAULT 'ACTIVE',
    CONSTRAINT fk_perm_patient FOREIGN KEY (patient_id) REFERENCES patient(patient_id)
        ON DELETE CASCADE,
    CONSTRAINT fk_perm_doctor FOREIGN KEY (doctor_id) REFERENCES doctor(doctor_id)
        ON DELETE CASCADE,
    CONSTRAINT chk_perm_expiry CHECK (expires_at IS NULL OR expires_at > granted_at),
    INDEX idx_perm_doctor_status (doctor_id, status),
    INDEX idx_perm_patient (patient_id)
) ENGINE=InnoDB;
```

### 2.7 `permission_file`

Links a file-specific permission to one or more files. The composite primary
key prevents the same file being added twice to one permission.

```sql
CREATE TABLE permission_file (
    permission_id  INT UNSIGNED NOT NULL,
    file_id        INT UNSIGNED NOT NULL,
    PRIMARY KEY (permission_id, file_id),
    CONSTRAINT fk_pf_permission FOREIGN KEY (permission_id)
        REFERENCES access_permission(permission_id) ON DELETE CASCADE,
    CONSTRAINT fk_pf_file FOREIGN KEY (file_id)
        REFERENCES medical_file(file_id) ON DELETE CASCADE,
    INDEX idx_pf_file (file_id)
) ENGINE=InnoDB;
```

### 2.8 `blood_bank_stock`

Stores a hospital's current unit count for each blood group. The unique
hospital/group pair lets the API update existing stock with an upsert.

```sql
CREATE TABLE blood_bank_stock (
    stock_id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    hospital_id     INT UNSIGNED NOT NULL,
    blood_group     ENUM('A+','A-','B+','B-','AB+','AB-','O+','O-') NOT NULL,
    units_available INT NOT NULL DEFAULT 0,
    last_updated    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT uq_stock_hospital_group UNIQUE (hospital_id, blood_group),
    CONSTRAINT chk_units_nonneg CHECK (units_available >= 0),
    CONSTRAINT fk_stock_hospital FOREIGN KEY (hospital_id) REFERENCES hospital(hospital_id)
        ON DELETE CASCADE,
    INDEX idx_stock_group (blood_group)
) ENGINE=InnoDB;
```

## 3. Views, trigger, and scheduled event

### 3.1 Public emergency blood-search view

Only exposes stock from approved hospitals, and only when there are units
available. The public search endpoint reads from this view.

```sql
CREATE VIEW v_emergency_blood_search AS
SELECT h.name AS hospital, h.city, b.blood_group, b.units_available, b.last_updated
FROM blood_bank_stock b
JOIN hospital h ON h.hospital_id = b.hospital_id
WHERE h.status = 'APPROVED' AND b.units_available > 0;
```

### 3.2 Doctor-accessible-files view

Centralizes the file-access rule. A doctor can see a file when the permission
is active and unexpired, and either no file-specific rows exist (all files) or
the requested file has a matching `permission_file` row.

```sql
CREATE VIEW v_doctor_accessible_files AS
SELECT ap.doctor_id, mf.file_id, mf.file_name, mf.category, mf.patient_id, ap.permission_id
FROM access_permission ap
JOIN medical_file mf ON mf.patient_id = ap.patient_id
WHERE ap.status = 'ACTIVE'
  AND (ap.expires_at IS NULL OR ap.expires_at > NOW())
  AND (
        NOT EXISTS (
            SELECT 1 FROM permission_file pf
            WHERE pf.permission_id = ap.permission_id
        )
     OR EXISTS (
            SELECT 1 FROM permission_file pf
            WHERE pf.permission_id = ap.permission_id
              AND pf.file_id = mf.file_id
        )
      );
```

### 3.3 File-grant ownership trigger

Runs before each file-specific grant is inserted. It rejects a grant if its
file belongs to a different patient than the permission.

```sql
DELIMITER //
CREATE TRIGGER trg_pf_same_patient
BEFORE INSERT ON permission_file
FOR EACH ROW
BEGIN
    DECLARE perm_patient INT;
    DECLARE file_patient INT;
    SELECT patient_id INTO perm_patient
      FROM access_permission
      WHERE permission_id = NEW.permission_id;
    SELECT patient_id INTO file_patient
      FROM medical_file
      WHERE file_id = NEW.file_id;
    IF perm_patient <> file_patient THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'File does not belong to the patient in this permission';
    END IF;
END//
DELIMITER ;
```

### 3.4 Expire old permissions

Runs hourly when MySQL's event scheduler is enabled. It marks active grants
expired once their end time has passed. Access is also checked against
`expires_at` by the view, so an overdue grant is not usable while waiting for
the next event run.

```sql
CREATE EVENT IF NOT EXISTS ev_expire_permissions
ON SCHEDULE EVERY 1 HOUR
DO
    UPDATE access_permission
    SET status = 'EXPIRED'
    WHERE status = 'ACTIVE'
      AND expires_at IS NOT NULL
      AND expires_at <= NOW();
```

## 4. Startup and system-admin queries

### Check whether the schema is already installed

Used during startup to inspect the current database's tables, views, triggers,
and events. `UNION ALL` combines those object lists so the app can detect a
missing or partial schema.

```sql
SELECT table_name AS name, table_type AS kind
FROM information_schema.tables
WHERE table_schema = DATABASE()
UNION ALL
SELECT trigger_name, 'TRIGGER'
FROM information_schema.triggers
WHERE trigger_schema = DATABASE()
UNION ALL
SELECT event_name, 'EVENT'
FROM information_schema.events
WHERE event_schema = DATABASE();
```

### Find the system admin

Used at startup to avoid creating another system-admin account if one already
exists.

```sql
SELECT user_id
FROM user
WHERE role = 'SYSTEM_ADMIN'
LIMIT 1;
```

### Create the first system admin

Runs only if the previous query returns no row. The application hashes the
password with bcrypt before binding it as `password_hash`.

```sql
INSERT INTO user (email, password_hash, role)
VALUES (?, ?, 'SYSTEM_ADMIN');
```

## 5. Registration and login queries

### Insert a login identity

Shared by patient, doctor, and hospital-admin registration. `role` determines
which profile table is populated. A hospital admin's `hospital_id` links that
user to a hospital; other roles use `NULL`.

```sql
INSERT INTO user (email, password_hash, role, hospital_id)
VALUES (?, ?, ?, ?);
```

### Register a patient profile

Executed after inserting the user's login, in the same transaction. The new
`user_id` is passed as the first parameter.

```sql
INSERT INTO patient (user_id, name, dob, gender, blood_group, address)
VALUES (?, ?, ?, ?, ?, ?);
```

### Register a hospital and its admin

The hospital is initially `PENDING`. The app then inserts a hospital-admin
login using the new `hospital_id`; both inserts run in one transaction.

```sql
INSERT INTO hospital (name, license_no, city, status)
VALUES (?, ?, ?, 'PENDING');
```

### Confirm hospital eligibility for doctor registration

Prevents doctor registration against a missing or unapproved hospital.

```sql
SELECT status
FROM hospital
WHERE hospital_id = ?;
```

### Register a doctor profile

Runs after the doctor login is inserted. New doctors are deliberately
unverified until their hospital admin approves them.

```sql
INSERT INTO doctor
    (user_id, full_name, hospital_id, specialization, license_no, is_verified)
VALUES (?, ?, ?, ?, ?, FALSE);
```

### Look up a login during authentication

Fetches the user's stored password hash and role. The app compares the
submitted password to the hash in application code; SQL never compares
plaintext passwords.

```sql
SELECT user_id, email, password_hash, role, is_active, hospital_id
FROM user
WHERE email = ?;
```

### Load a patient profile after login

Gets the patient profile ID and display name from the login's user ID.

```sql
SELECT patient_id, name
FROM patient
WHERE user_id = ?;
```

### Load a doctor profile after login

Gets the doctor profile ID, display name, and verification status.

```sql
SELECT doctor_id, full_name, is_verified
FROM doctor
WHERE user_id = ?;
```

## 6. Hospital and doctor discovery / administration

### List approved hospitals

Used on the public doctor-registration form. Pending and rejected hospitals
are excluded.

```sql
SELECT hospital_id, name, city
FROM hospital
WHERE status = 'APPROVED'
ORDER BY name;
```

### List doctors available to patients

Joins doctors to their hospitals so the patient can see the hospital name.
Both doctor verification and hospital approval are required.

```sql
SELECT d.doctor_id,
       CONCAT('Dr. ', d.full_name) AS name,
       d.specialization,
       h.name AS hospital
FROM doctor d
JOIN hospital h ON h.hospital_id = d.hospital_id
WHERE d.is_verified = TRUE
  AND h.status = 'APPROVED'
ORDER BY d.full_name;
```

### List hospitals for the system admin

The filtered version is used when the admin selects a status. `?` is bound to
one of `PENDING`, `APPROVED`, or `REJECTED`.

```sql
SELECT hospital_id, name, license_no, city, status
FROM hospital
WHERE status = ?
ORDER BY hospital_id DESC;
```

The unfiltered version is used when no valid status filter is selected.

```sql
SELECT hospital_id, name, license_no, city, status
FROM hospital
ORDER BY hospital_id DESC;
```

### Approve or reject a hospital

Updates the selected hospital's status. The API validates that the new status
is `APPROVED` or `REJECTED`.

```sql
UPDATE hospital
SET status = ?
WHERE hospital_id = ?;
```

### Find the hospital owned by a hospital admin

Used by stock-management and doctor-verification operations. Joining the
admin's `user` row to its hospital prevents the admin from managing another
hospital's records.

```sql
SELECT h.hospital_id, h.status
FROM hospital h
JOIN user u ON u.hospital_id = h.hospital_id
WHERE u.user_id = ?;
```

### List doctors for a hospital admin

Restricts the result to the admin's own hospital. Unverified doctors appear
first so they can be reviewed.

```sql
SELECT d.doctor_id, d.full_name, d.specialization, d.license_no, d.is_verified
FROM doctor d
WHERE d.hospital_id = ?
ORDER BY d.is_verified, d.full_name;
```

### Verify a doctor

The hospital ID is included in the `WHERE` clause so an admin cannot verify a
doctor from another hospital.

```sql
UPDATE doctor
SET is_verified = TRUE
WHERE doctor_id = ?
  AND hospital_id = ?;
```

### Check whether a doctor is eligible for access

Used before granting permissions and before doctors view patient files. A
doctor must be verified and belong to an approved hospital.

```sql
SELECT d.doctor_id
FROM doctor d
JOIN hospital h ON h.hospital_id = d.hospital_id
WHERE d.doctor_id = ?
  AND d.is_verified = TRUE
  AND h.status = 'APPROVED';
```

## 7. Medical-file queries

### Insert uploaded-file metadata

After encrypting and storing a file, the API stores its owner, display name,
category, storage identifiers, and AES-GCM IV and authentication tag.

```sql
INSERT INTO medical_file
    (patient_id, file_name, category, ipfs_cid, pinata_file_id, encryption_iv, auth_tag)
VALUES (?, ?, ?, ?, ?, ?, ?);
```

### List a patient's files

Returns only files owned by the logged-in patient, newest first. Additional
file details and tags come from MongoDB, not this SQL query.

```sql
SELECT file_id, file_name, category, uploaded_at
FROM medical_file
WHERE patient_id = ?
ORDER BY uploaded_at DESC;
```

### Load file metadata before viewing

Fetches the storage IDs and encryption information needed to retrieve,
decrypt, and integrity-check the file.

```sql
SELECT file_id, patient_id, file_name, ipfs_cid, pinata_file_id,
       encryption_iv, auth_tag
FROM medical_file
WHERE file_id = ?;
```

### Check a doctor's permission to view a file

The view applies active/expiry and all-files/selected-files rules. This query
checks whether the requested file is among the files the doctor can currently
access.

```sql
SELECT 1
FROM v_doctor_accessible_files
WHERE doctor_id = ?
  AND file_id = ?
LIMIT 1;
```

### Check a file belongs to the patient before deleting it

Retrieves storage IDs only when the file is owned by the requesting patient.
The API uses those IDs to remove the encrypted object after deleting the
metadata row.

```sql
SELECT ipfs_cid, pinata_file_id
FROM medical_file
WHERE file_id = ?
  AND patient_id = ?;
```

### Delete a patient's file

Deletes the SQL metadata row after ownership is confirmed. Related
`permission_file` rows are removed by foreign-key cascade. The API separately
removes the encrypted object and MongoDB metadata.

```sql
DELETE FROM medical_file
WHERE file_id = ?;
```

### Remove a failed upload's SQL metadata

Compensation query: if SQL/Mongo metadata creation fails after storage, the
API removes the SQL row so a partial upload is not left in the database.

```sql
DELETE FROM medical_file
WHERE file_id = ?;
```

## 8. Patient-doctor permissions

### Confirm selected files belong to the patient

Used when the patient selects particular files for a grant. The application
binds the patient ID and the selected file ID list; it rejects the request if
any selected file is not owned by that patient.

```sql
SELECT file_id
FROM medical_file
WHERE patient_id = ?
  AND file_id IN (?);
```

### Create a permission

Creates an active grant. `expires_at` can be `NULL` for no expiry. For an
all-files grant, no rows are inserted into `permission_file`.

```sql
INSERT INTO access_permission (patient_id, doctor_id, expires_at, status)
VALUES (?, ?, ?, ?);
```

### Add files to a selected-file permission

Inserted once for each selected file, using the new `permission_id`. The
database trigger independently checks that the file belongs to the same
patient as the permission.

```sql
INSERT INTO permission_file (permission_id, file_id)
VALUES (?, ?);
```

### List a patient's grants

Joins each permission to its doctor, computes an effective `EXPIRED` status
if its end time has passed, and uses a correlated subquery to collect selected
file IDs. An empty `file_ids` value means the grant covers all files.

```sql
SELECT ap.permission_id,
       ap.doctor_id,
       CONCAT('Dr. ', d.full_name) AS doctor,
       d.specialization,
       ap.granted_at,
       ap.expires_at,
       CASE
           WHEN ap.status = 'ACTIVE'
             AND ap.expires_at IS NOT NULL
             AND ap.expires_at <= NOW()
           THEN 'EXPIRED'
           ELSE ap.status
       END AS status,
       (
           SELECT GROUP_CONCAT(pf.file_id)
           FROM permission_file pf
           WHERE pf.permission_id = ap.permission_id
       ) AS file_ids
FROM access_permission ap
JOIN doctor d ON d.doctor_id = ap.doctor_id
WHERE ap.patient_id = ?
ORDER BY ap.permission_id DESC;
```

### Revoke a grant

Changes only an active grant owned by the requesting patient. Including both
the patient ID and active status prevents revoking another patient's grant or
changing a grant that is already inactive.

```sql
UPDATE access_permission
SET status = 'REVOKED'
WHERE permission_id = ?
  AND patient_id = ?
  AND status = 'ACTIVE';
```

### List files shared with a doctor

Reads the central access view, joins patient names for display, and removes
duplicates where multiple valid grants could lead to the same file.

```sql
SELECT DISTINCT v.file_id, v.file_name, v.category, v.patient_id,
       p.name AS patient
FROM v_doctor_accessible_files v
JOIN patient p ON p.patient_id = v.patient_id
WHERE v.doctor_id = ?
ORDER BY v.file_id DESC;
```

## 9. Blood-bank stock queries

### Search public blood stock

The API builds optional filters only for supplied `group` and `city`
parameters. The values remain bound parameters; the final sort and row limit
are fixed. This query reads the public view so pending hospitals and zero
stock are not exposed.

No filters:

```sql
SELECT hospital, city, blood_group, units_available, last_updated
FROM v_emergency_blood_search
ORDER BY units_available DESC
LIMIT 100;
```

With blood group and/or city filters:

```sql
SELECT hospital, city, blood_group, units_available, last_updated
FROM v_emergency_blood_search
WHERE blood_group = ?
  AND city LIKE ?
ORDER BY units_available DESC
LIMIT 100;
```

The API omits either `WHERE` condition when its filter is absent. The city
parameter is bound as a substring search such as `%Bengaluru%`.

### List a hospital's stock

Returns only stock records for the approved hospital linked to the logged-in
hospital admin.

```sql
SELECT blood_group, units_available, last_updated
FROM blood_bank_stock
WHERE hospital_id = ?
ORDER BY blood_group;
```

### Insert or update stock

The unique `(hospital_id, blood_group)` constraint makes this an upsert: a
new row is inserted if missing, otherwise its unit count is updated.

```sql
INSERT INTO blood_bank_stock (hospital_id, blood_group, units_available)
VALUES (?, ?, ?)
ON DUPLICATE KEY UPDATE units_available = VALUES(units_available);
```

## 10. Transaction commands

Registration and permission creation use a transaction so related rows are
committed together or rolled back together. The application calls these
through its transaction helper in `backend/src/db/mysql.js`.

```sql
START TRANSACTION;

-- Insert the related rows for one operation here.

COMMIT;
```

If any statement in the operation fails, the application runs:

```sql
ROLLBACK;
```

## 11. Event-scheduler setting

The schema runner attempts this after creating the schema. MySQL may require
an administrative privilege to change the global setting; Docker Compose
also starts MySQL with the event scheduler enabled.

```sql
SET GLOBAL event_scheduler = ON;
```

## 12. Useful SQL for explaining and checking the data

These are read-only examples for a demonstration or database client. Replace
the example values with IDs from the database.

### Show all patients and their login emails

```sql
SELECT p.patient_id, p.name, u.email, p.blood_group
FROM patient p
JOIN user u ON u.user_id = p.user_id
ORDER BY p.patient_id;
```

### Show doctors with their hospital and verification state

```sql
SELECT d.doctor_id, d.full_name, d.specialization, d.is_verified,
       h.name AS hospital, h.status AS hospital_status
FROM doctor d
JOIN hospital h ON h.hospital_id = d.hospital_id
ORDER BY h.name, d.full_name;
```

### Show each patient's uploaded files

```sql
SELECT p.name AS patient, mf.file_id, mf.file_name, mf.category, mf.uploaded_at
FROM medical_file mf
JOIN patient p ON p.patient_id = mf.patient_id
ORDER BY p.name, mf.uploaded_at DESC;
```

### Show grants and their selected files

```sql
SELECT ap.permission_id, p.name AS patient, d.full_name AS doctor,
       ap.status, ap.expires_at, pf.file_id
FROM access_permission ap
JOIN patient p ON p.patient_id = ap.patient_id
JOIN doctor d ON d.doctor_id = ap.doctor_id
LEFT JOIN permission_file pf ON pf.permission_id = ap.permission_id
ORDER BY ap.permission_id;
```

### Show blood stock visible in public search

```sql
SELECT hospital, city, blood_group, units_available, last_updated
FROM v_emergency_blood_search
ORDER BY city, hospital, blood_group;
```

## 13. Where the queries are used

| Feature | Main SQL area |
|---|---|
| Database creation, schema check, expiry scheduler | `backend/src/db/schemaRunner.js` |
| First system-admin account | `backend/src/index.js` |
| Registration and login | `backend/src/routes/auth.js` |
| Approved hospital / verified doctor lists | `backend/src/routes/public.js` |
| Hospital ownership and doctor verification checks | `backend/src/lib/hospital.js` |
| Hospital approval and doctor verification | `backend/src/routes/admin.js` |
| File metadata, listing, access check, deletion | `backend/src/routes/files.js` |
| Patient grants, revocation, doctor shared-file list | `backend/src/routes/permissions.js` |
| Public blood search and hospital stock | `backend/src/routes/blood.js` |
| Table, view, trigger, and event definitions | `database/schema.sql` |

Audit entries and extra file details/tags are stored in MongoDB collections;
those MongoDB operations are not SQL and are therefore not included here.
