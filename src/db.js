import initSqlJs from 'sql.js';
import { createClient } from '@libsql/client';
import fs from 'fs';
import path from 'path';
import { AsyncLocalStorage } from 'async_hooks';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'clinic.sqlite');

let sqlDb = null;
let tursoClient = null;
const txStorage = new AsyncLocalStorage();

export function isTursoMode() {
  return Boolean(process.env.TURSO_DATABASE_URL);
}

function normalizeArgs(params = []) {
  return params.map((v) => (v === undefined ? null : v));
}

function persistLocal() {
  if (!sqlDb) return;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const data = sqlDb.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL CHECK(role IN ('doctor', 'patient')),
    uhid TEXT UNIQUE,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT UNIQUE,
    password_hash TEXT NOT NULL,
    recovery_pin_hash TEXT,
    reset_otp_hash TEXT,
    reset_otp_expires_at TEXT,
    reset_otp_attempts INTEGER NOT NULL DEFAULT 0,
    age INTEGER,
    gender TEXT,
    blood_group TEXT,
    address TEXT,
    allergies TEXT,
    chronic_conditions TEXT,
    emergency_contact TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS clinic_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    clinic_name TEXT NOT NULL,
    tagline TEXT,
    doctor_name TEXT NOT NULL,
    doctor_qualifications TEXT,
    specialization TEXT,
    doctor_bio TEXT,
    registration_no TEXT,
    phone TEXT,
    email TEXT,
    address TEXT,
    upi_id TEXT,
    upi_name TEXT,
    default_consultation_fee REAL NOT NULL DEFAULT 300,
    slot_duration_mins INTEGER NOT NULL DEFAULT 15,
    morning_start TEXT NOT NULL DEFAULT '09:30',
    morning_end TEXT NOT NULL DEFAULT '13:30',
    evening_start TEXT NOT NULL DEFAULT '17:00',
    evening_end TEXT NOT NULL DEFAULT '20:30',
    gst_number TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    weekly_off_days TEXT NOT NULL DEFAULT '0',
    doctor_reminder_sent_date TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    appointment_date TEXT NOT NULL,
    slot_time TEXT NOT NULL,
    token_number INTEGER NOT NULL,
    visit_type TEXT NOT NULL DEFAULT 'Consultation',
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'Booked' CHECK(status IN ('Booked', 'Checked-In', 'In-Consultation', 'Completed', 'Cancelled')),
    vitals_bp TEXT,
    vitals_pulse TEXT,
    vitals_temp TEXT,
    vitals_weight TEXT,
    vitals_spo2 TEXT,
    doctor_notes TEXT,
    reminder_sent_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS prescriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rx_number TEXT UNIQUE NOT NULL,
    patient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
    diagnosis TEXT NOT NULL,
    symptoms TEXT,
    clinical_notes TEXT,
    advice TEXT,
    follow_up_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS prescription_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prescription_id INTEGER NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
    medicine_name TEXT NOT NULL,
    dosage TEXT,
    frequency TEXT NOT NULL,
    timing TEXT NOT NULL DEFAULT 'After Food',
    duration_days TEXT,
    instructions TEXT
  );

  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Lab Test',
    report_date TEXT NOT NULL,
    lab_name TEXT,
    summary TEXT,
    file_name TEXT,
    file_path TEXT,
    file_data TEXT,
    mime_type TEXT,
    file_size INTEGER,
    uploaded_by TEXT NOT NULL DEFAULT 'doctor',
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no TEXT UNIQUE NOT NULL,
    patient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
    subtotal REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0,
    tax_percent REAL NOT NULL DEFAULT 0,
    tax_amount REAL NOT NULL DEFAULT 0,
    total_amount REAL NOT NULL DEFAULT 0,
    payment_status TEXT NOT NULL DEFAULT 'Pending' CHECK(payment_status IN ('Paid', 'Pending', 'Under Verification', 'Partial')),
    payment_method TEXT,
    upi_ref TEXT,
    notes TEXT,
    paid_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    amount REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS clinic_holidays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    holiday_date TEXT UNIQUE NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS signup_verifications (
    email TEXT PRIMARY KEY,
    otp_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
`;

async function ensureColumns() {
  const clinicCols = (await queryAll('PRAGMA table_info(clinic_settings)')).map((c) => c.name);
  if (!clinicCols.includes('specialization')) {
    await runSql('ALTER TABLE clinic_settings ADD COLUMN specialization TEXT');
  }
  if (!clinicCols.includes('doctor_bio')) {
    await runSql('ALTER TABLE clinic_settings ADD COLUMN doctor_bio TEXT');
  }
  if (!clinicCols.includes('is_demo')) {
    await runSql('ALTER TABLE clinic_settings ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0');
  }
  if (!clinicCols.includes('weekly_off_days')) {
    await runSql("ALTER TABLE clinic_settings ADD COLUMN weekly_off_days TEXT NOT NULL DEFAULT '0'");
  }
  if (!clinicCols.includes('doctor_reminder_sent_date')) {
    await runSql('ALTER TABLE clinic_settings ADD COLUMN doctor_reminder_sent_date TEXT');
  }

  const apptCols = (await queryAll('PRAGMA table_info(appointments)')).map((c) => c.name);
  if (!apptCols.includes('reminder_sent_at')) {
    await runSql('ALTER TABLE appointments ADD COLUMN reminder_sent_at TEXT');
  }

  const reportCols = (await queryAll('PRAGMA table_info(reports)')).map((c) => c.name);
  if (!reportCols.includes('file_data')) {
    await runSql('ALTER TABLE reports ADD COLUMN file_data TEXT');
  }

  const userCols = (await queryAll('PRAGMA table_info(users)')).map((c) => c.name);
  if (!userCols.includes('recovery_pin_hash')) {
    await runSql('ALTER TABLE users ADD COLUMN recovery_pin_hash TEXT');
  }
  if (!userCols.includes('reset_otp_hash')) {
    await runSql('ALTER TABLE users ADD COLUMN reset_otp_hash TEXT');
  }
  if (!userCols.includes('reset_otp_expires_at')) {
    await runSql('ALTER TABLE users ADD COLUMN reset_otp_expires_at TEXT');
  }
  if (!userCols.includes('reset_otp_attempts')) {
    await runSql('ALTER TABLE users ADD COLUMN reset_otp_attempts INTEGER NOT NULL DEFAULT 0');
  }

  // Ensure invoices CHECK constraint supports 'Under Verification'
  const invTableMeta = await queryOne(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoices'"
  );
  if (invTableMeta?.sql && !invTableMeta.sql.includes('Under Verification')) {
    await runSql('PRAGMA foreign_keys = OFF');
    await withTransaction(async () => {
      await runSql(
        `CREATE TABLE invoices_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_no TEXT UNIQUE NOT NULL,
          patient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
          subtotal REAL NOT NULL DEFAULT 0,
          discount REAL NOT NULL DEFAULT 0,
          tax_percent REAL NOT NULL DEFAULT 0,
          tax_amount REAL NOT NULL DEFAULT 0,
          total_amount REAL NOT NULL DEFAULT 0,
          payment_status TEXT NOT NULL DEFAULT 'Pending' CHECK(payment_status IN ('Paid', 'Pending', 'Under Verification', 'Partial')),
          payment_method TEXT,
          upi_ref TEXT,
          notes TEXT,
          paid_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        )`,
        [],
        { skipPersist: true }
      );
      await runSql('INSERT INTO invoices_new SELECT * FROM invoices', [], { skipPersist: true });
      await runSql('DROP TABLE invoices', [], { skipPersist: true });
      await runSql('ALTER TABLE invoices_new RENAME TO invoices', [], { skipPersist: true });
    });
    await runSql('PRAGMA foreign_keys = ON');
  }
}

export async function initDb() {
  if (isTursoMode()) {
    tursoClient = createClient({
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN,
    });
    await tursoClient.execute('PRAGMA foreign_keys = ON;');
    await tursoClient.executeMultiple(SCHEMA_SQL);
    await ensureColumns();
    console.log('Connected to Turso cloud SQLite database.');
    return tursoClient;
  }

  const SQL = await initSqlJs();
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    sqlDb = new SQL.Database(fileBuffer);
  } else {
    sqlDb = new SQL.Database();
  }

  sqlDb.run('PRAGMA foreign_keys = ON;');
  sqlDb.run(SCHEMA_SQL);
  await ensureColumns();
  persistLocal();
  console.log('Using local SQLite database (server/data/clinic.sqlite).');
  return sqlDb;
}

export async function queryAll(sql, params = []) {
  const args = normalizeArgs(params);
  if (tursoClient) {
    const executor = txStorage.getStore() || tursoClient;
    const res = await executor.execute({ sql, args });
    return res.rows.map((row) => ({ ...row }));
  }

  const stmt = sqlDb.prepare(sql);
  stmt.bind(args);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

export async function queryOne(sql, params = []) {
  const rows = await queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export async function runSql(sql, params = [], { skipPersist = false } = {}) {
  const args = normalizeArgs(params);
  if (tursoClient) {
    const executor = txStorage.getStore() || tursoClient;
    const res = await executor.execute({ sql, args });
    return {
      lastInsertRowid: res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : null,
    };
  }

  sqlDb.run(sql, args);
  const lastIdRow = await queryOne('SELECT last_insert_rowid() AS id');
  if (!skipPersist) {
    persistLocal();
  }
  return {
    lastInsertRowid: lastIdRow ? Number(lastIdRow.id) : null,
  };
}

export async function withTransaction(fn) {
  if (tursoClient) {
    const tx = await tursoClient.transaction('write');
    try {
      const result = await txStorage.run(tx, fn);
      await tx.commit();
      return result;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  }

  sqlDb.run('BEGIN TRANSACTION;');
  try {
    const result = await fn();
    sqlDb.run('COMMIT;');
    persistLocal();
    return result;
  } catch (err) {
    sqlDb.run('ROLLBACK;');
    throw err;
  }
}
