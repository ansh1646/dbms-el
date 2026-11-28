-- =====================================================================
-- MedVault: final relational schema (MySQL 8.0, InnoDB)
-- Derived from the ER diagram and the normalized (BCNF) design.
-- Mongo collections (file_metadata, audit_log) are NOT part of this file.
-- =====================================================================

-- The application creates the database (see src/db/schemaRunner.js).

-- ---------------------------------------------------------------------
-- HOSPITAL: registered by a hospital admin, approved by the system admin
-- Keys: hospital_id (PK), license_no (UNIQUE)
-- ---------------------------------------------------------------------
CREATE TABLE hospital (
    hospital_id  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name         VARCHAR(150) NOT NULL,
    license_no   VARCHAR(50)  NOT NULL UNIQUE,
    city         VARCHAR(80)  NOT NULL,
    status       ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING'
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- USER: login identity for every role
-- Keys: user_id (PK), email (UNIQUE)
-- ---------------------------------------------------------------------
CREATE TABLE user (
    user_id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    email          VARCHAR(255) NOT NULL UNIQUE,
    password_hash  VARCHAR(255) NOT NULL,                         -- bcrypt, never plain text
    role           ENUM('PATIENT','DOCTOR','HOSPITAL_ADMIN','SYSTEM_ADMIN') NOT NULL,
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,
    hospital_id    INT UNSIGNED NULL,                              -- set only for HOSPITAL_ADMIN
    CONSTRAINT fk_user_hospital FOREIGN KEY (hospital_id) REFERENCES hospital(hospital_id)
        ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- PATIENT: 1:1 with USER (user_id UNIQUE enforces the 1:1 relationship)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- DOCTOR: 1:1 with USER, belongs to one hospital (1:N from HOSPITAL)
-- Keys: doctor_id (PK), user_id (UNIQUE), license_no (UNIQUE)
-- ---------------------------------------------------------------------
CREATE TABLE doctor (
    doctor_id       INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id         INT UNSIGNED NOT NULL UNIQUE,
    full_name       VARCHAR(120) NOT NULL,
    hospital_id     INT UNSIGNED NOT NULL,
    specialization  VARCHAR(100) NOT NULL,
    license_no      VARCHAR(50)  NOT NULL UNIQUE,
    is_verified     BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT fk_doctor_user FOREIGN KEY (user_id) REFERENCES user(user_id)
        ON DELETE CASCADE,
    CONSTRAINT fk_doctor_hospital FOREIGN KEY (hospital_id) REFERENCES hospital(hospital_id)
        ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- MEDICAL_FILE: metadata only. The encrypted content lives on Pinata.
-- Keys: file_id (PK), ipfs_cid (UNIQUE), pinata_file_id (UNIQUE)
-- auth_tag is added to the ER design: AES-GCM needs it to verify
-- that the encrypted file was not altered.
-- ---------------------------------------------------------------------
CREATE TABLE medical_file (
    file_id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    patient_id       INT UNSIGNED NOT NULL,
    file_name        VARCHAR(255) NOT NULL,
    category         ENUM('BLOOD_TEST','XRAY','MRI','PRESCRIPTION','REPORT','OTHER') NOT NULL,
    ipfs_cid         VARCHAR(100) NOT NULL UNIQUE,
    pinata_file_id   VARCHAR(100) NOT NULL UNIQUE,
    encryption_iv    BINARY(12)   NOT NULL,
    auth_tag         BINARY(16)   NOT NULL,
    uploaded_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_file_patient FOREIGN KEY (patient_id) REFERENCES patient(patient_id)
        ON DELETE CASCADE,
    INDEX idx_file_patient (patient_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- ACCESS_PERMISSION: a patient grants a doctor access.
-- No file_id here: file-specific grants are in PERMISSION_FILE (3NF/BCNF fix).
-- Keys: permission_id (PK)
-- ---------------------------------------------------------------------
CREATE TABLE access_permission (
    permission_id  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    patient_id     INT UNSIGNED NOT NULL,
    doctor_id      INT UNSIGNED NOT NULL,
    granted_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at     DATETIME NULL,                                  -- NULL = no expiry
    status         ENUM('ACTIVE','REVOKED','EXPIRED') NOT NULL DEFAULT 'ACTIVE',
    CONSTRAINT fk_perm_patient FOREIGN KEY (patient_id) REFERENCES patient(patient_id)
        ON DELETE CASCADE,
    CONSTRAINT fk_perm_doctor FOREIGN KEY (doctor_id) REFERENCES doctor(doctor_id)
        ON DELETE CASCADE,
    CONSTRAINT chk_perm_expiry CHECK (expires_at IS NULL OR expires_at > granted_at),
    INDEX idx_perm_doctor_status (doctor_id, status),
    INDEX idx_perm_patient (patient_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- PERMISSION_FILE: file-specific grants.
-- Rows exist only for "specific file" permissions.
-- No rows for a permission = access to ALL files of the patient.
-- Keys: (permission_id, file_id)
-- ---------------------------------------------------------------------
CREATE TABLE permission_file (
    permission_id  INT UNSIGNED NOT NULL,
    file_id        INT UNSIGNED NOT NULL,
    PRIMARY KEY (permission_id, file_id),
    CONSTRAINT fk_pf_permission FOREIGN KEY (permission_id) REFERENCES access_permission(permission_id)
        ON DELETE CASCADE,
    CONSTRAINT fk_pf_file FOREIGN KEY (file_id) REFERENCES medical_file(file_id)
        ON DELETE CASCADE,
    INDEX idx_pf_file (file_id)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- BLOOD_BANK_STOCK: one row per hospital and blood group
-- Keys: stock_id (PK), (hospital_id, blood_group) (UNIQUE)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- VIEWS
-- ---------------------------------------------------------------------

-- Emergency search: approved hospitals with units in stock (no login needed)
CREATE VIEW v_emergency_blood_search AS
SELECT h.name AS hospital, h.city, b.blood_group, b.units_available, b.last_updated
FROM blood_bank_stock b
JOIN hospital h ON h.hospital_id = b.hospital_id
WHERE h.status = 'APPROVED' AND b.units_available > 0;

-- Files a doctor can open right now.
-- Rule: an ACTIVE, unexpired permission gives access to all of the patient's
-- files when it has no PERMISSION_FILE rows, otherwise only the listed files.
CREATE VIEW v_doctor_accessible_files AS
SELECT ap.doctor_id, mf.file_id, mf.file_name, mf.category, mf.patient_id, ap.permission_id
FROM access_permission ap
JOIN medical_file mf ON mf.patient_id = ap.patient_id
WHERE ap.status = 'ACTIVE'
  AND (ap.expires_at IS NULL OR ap.expires_at > NOW())
  AND (
        NOT EXISTS (SELECT 1 FROM permission_file pf WHERE pf.permission_id = ap.permission_id)
     OR EXISTS (SELECT 1 FROM permission_file pf
                WHERE pf.permission_id = ap.permission_id AND pf.file_id = mf.file_id)
      );

-- ---------------------------------------------------------------------
-- TRIGGERS
-- A file-specific grant must point to a file that belongs to the same
-- patient as the permission. This is the constraint noted in the
-- normalization document (it is not a functional dependency, so FKs
-- cannot express it).
-- ---------------------------------------------------------------------
DELIMITER //
CREATE TRIGGER trg_pf_same_patient
BEFORE INSERT ON permission_file
FOR EACH ROW
BEGIN
    DECLARE perm_patient INT;
    DECLARE file_patient INT;
    SELECT patient_id INTO perm_patient FROM access_permission WHERE permission_id = NEW.permission_id;
    SELECT patient_id INTO file_patient FROM medical_file WHERE file_id = NEW.file_id;
    IF perm_patient <> file_patient THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'File does not belong to the patient in this permission';
    END IF;
END//
DELIMITER ;

-- ---------------------------------------------------------------------
-- SCHEDULED JOB: expire permissions whose end date has passed
-- (requires event_scheduler = ON)
-- ---------------------------------------------------------------------
CREATE EVENT IF NOT EXISTS ev_expire_permissions
ON SCHEDULE EVERY 1 HOUR
DO
    UPDATE access_permission
    SET status = 'EXPIRED'
    WHERE status = 'ACTIVE' AND expires_at IS NOT NULL AND expires_at <= NOW();
