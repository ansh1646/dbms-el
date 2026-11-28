'use strict';
const mongoose = require('mongoose');
const { Schema } = mongoose;

// Details of a file that depend on its category (flexible fields). Keyed by the SQL file_id.
const fileMetadataSchema = new Schema({
  file_id: { type: Number, required: true, unique: true, index: true },
  patient_id: { type: Number, required: true, index: true },
  category: { type: String, required: true },
  details: { type: Schema.Types.Mixed, default: {} },
  tags: { type: [String], default: [] },
  created_at: { type: Date, default: Date.now },
}, { collection: 'file_metadata', versionKey: false });

// Append-only log of every sensitive action. Never updated or deleted by the app.
const ACTIONS = [
  'LOGIN', 'REGISTER', 'UPLOAD_FILE', 'DELETE_FILE', 'VIEW_FILE', 'DENIED_VIEW',
  'GRANT_ACCESS', 'REVOKE_ACCESS', 'APPROVE_HOSPITAL', 'REJECT_HOSPITAL',
  'VERIFY_DOCTOR', 'UPDATE_STOCK',
];
const auditLogSchema = new Schema({
  user_id: { type: Number, required: true, index: true },
  role: { type: String, required: true },
  action: { type: String, required: true, enum: ACTIONS },
  file_id: { type: Number, default: null, index: true },
  permission_id: { type: Number, default: null },
  ip_address: { type: String, default: null },
  timestamp: { type: Date, default: Date.now, index: true },
}, { collection: 'audit_log', versionKey: false });

const FileMetadata = mongoose.models.FileMetadata || mongoose.model('FileMetadata', fileMetadataSchema);
const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);

module.exports = { FileMetadata, AuditLog, ACTIONS };
