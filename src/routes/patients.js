import express from 'express';
import bcrypt from 'bcryptjs';
import { queryAll, queryOne, runSql } from '../db.js';
import { requireAuth, requireDoctor, sanitizeUser } from '../auth.js';
import { generateNextUhid, normalizeIndianPhone } from '../utils.js';

const router = express.Router();

router.get('/', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const search = req.query.search ? String(req.query.search).trim().toLowerCase() : '';

    let patients = await queryAll(`
      SELECT
        u.id, u.uhid, u.name, u.phone, u.email, u.age, u.gender, u.blood_group,
        u.address, u.allergies, u.chronic_conditions, u.emergency_contact, u.created_at,
        (SELECT COUNT(*) FROM appointments a WHERE a.patient_id = u.id) AS total_visits,
        (SELECT MAX(a.appointment_date) FROM appointments a WHERE a.patient_id = u.id AND a.status != 'Cancelled') AS last_visit_date,
        (SELECT COALESCE(SUM(i.total_amount), 0) FROM invoices i WHERE i.patient_id = u.id AND i.payment_status IN ('Pending', 'Under Verification', 'Partial')) AS pending_dues
      FROM users u
      WHERE u.role = 'patient'
      ORDER BY u.created_at DESC, u.id DESC
    `);

    if (search) {
      patients = patients.filter(
        (p) =>
          (p.name && p.name.toLowerCase().includes(search)) ||
          (p.phone && p.phone.includes(search)) ||
          (p.uhid && p.uhid.toLowerCase().includes(search)) ||
          (p.email && p.email.toLowerCase().includes(search))
      );
    }

    res.json({ patients });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const {
      name,
      phone,
      email,
      password,
      age,
      gender,
      blood_group,
      address,
      allergies,
      chronic_conditions,
      emergency_contact,
    } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Patient name is required.' });
    }

    let normalizedPhone = null;
    if (phone && String(phone).trim()) {
      normalizedPhone = normalizeIndianPhone(phone);
      if (!normalizedPhone) {
        return res.status(400).json({
          error: 'Contact mobile must be a valid 10-digit Indian mobile number.',
        });
      }
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (cleanEmail) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      const existingEmail = await queryOne('SELECT id FROM users WHERE lower(email) = ?', [cleanEmail]);
      if (existingEmail) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
    }

    const defaultPass = password && String(password).length >= 6 ? String(password) : 'Patient@123';
    const hash = bcrypt.hashSync(defaultPass, 10);
    const uhid = await generateNextUhid();

    const result = await runSql(
      `INSERT INTO users (
        role, uhid, name, phone, email, password_hash, age, gender, blood_group,
        address, allergies, chronic_conditions, emergency_contact
      ) VALUES ('patient', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uhid,
        String(name).trim(),
        normalizedPhone,
        cleanEmail,
        hash,
        age ? Number(age) : null,
        gender || null,
        blood_group || null,
        address || null,
        allergies || null,
        chronic_conditions || null,
        emergency_contact || null,
      ]
    );

    const created = await queryOne('SELECT * FROM users WHERE id = ?', [result.lastInsertRowid]);
    res.status(201).json({
      patient: sanitizeUser(created),
      defaultPassword: password ? undefined : defaultPass,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const patientId = Number(req.params.id);
    if (req.user.role === 'patient' && req.user.id !== patientId) {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const patient = await queryOne("SELECT * FROM users WHERE id = ? AND role = 'patient'", [patientId]);
    if (!patient) {
      return res.status(404).json({ error: 'Patient not found.' });
    }

    const appointments = await queryAll(
      'SELECT * FROM appointments WHERE patient_id = ? ORDER BY appointment_date DESC, token_number DESC',
      [patientId]
    );

    const prescriptions = await queryAll(
      'SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY created_at DESC, id DESC',
      [patientId]
    );
    for (const rx of prescriptions) {
      rx.items = await queryAll(
        'SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY id ASC',
        [rx.id]
      );
    }

    const reports = await queryAll(
      `SELECT id, patient_id, appointment_id, title, category, report_date, lab_name, summary,
              file_name, file_path, mime_type, file_size, uploaded_by, created_at
       FROM reports WHERE patient_id = ? ORDER BY report_date DESC, id DESC`,
      [patientId]
    );

    const invoices = await queryAll(
      'SELECT * FROM invoices WHERE patient_id = ? ORDER BY created_at DESC, id DESC',
      [patientId]
    );
    for (const inv of invoices) {
      inv.items = await queryAll('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC', [
        inv.id,
      ]);
    }

    res.json({
      patient: sanitizeUser(patient),
      appointments,
      prescriptions,
      reports,
      invoices,
    });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const patientId = Number(req.params.id);
    const existing = await queryOne("SELECT * FROM users WHERE id = ? AND role = 'patient'", [patientId]);
    if (!existing) {
      return res.status(404).json({ error: 'Patient not found.' });
    }

    const {
      name,
      age,
      gender,
      blood_group,
      address,
      allergies,
      chronic_conditions,
      emergency_contact,
    } = req.body || {};

    await runSql(
      `UPDATE users SET
        name = ?, age = ?, gender = ?, blood_group = ?, address = ?,
        allergies = ?, chronic_conditions = ?, emergency_contact = ?
      WHERE id = ?`,
      [
        name ? String(name).trim() : existing.name,
        age !== undefined && age !== '' ? Number(age) : existing.age,
        gender !== undefined ? gender : existing.gender,
        blood_group !== undefined ? blood_group : existing.blood_group,
        address !== undefined ? address : existing.address,
        allergies !== undefined ? allergies : existing.allergies,
        chronic_conditions !== undefined ? chronic_conditions : existing.chronic_conditions,
        emergency_contact !== undefined ? emergency_contact : existing.emergency_contact,
        patientId,
      ]
    );

    const updated = await queryOne('SELECT * FROM users WHERE id = ?', [patientId]);
    res.json({ patient: sanitizeUser(updated) });
  } catch (err) {
    next(err);
  }
});

// Doctor: Reset a patient's password from the clinic desk / EMR
router.post('/:id/reset-password', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const patientId = Number(req.params.id);
    const patient = await queryOne("SELECT id, name FROM users WHERE id = ? AND role = 'patient'", [
      patientId,
    ]);
    if (!patient) {
      return res.status(404).json({ error: 'Patient not found.' });
    }

    const rawPass = req.body?.new_password ? String(req.body.new_password).trim() : 'Patient@123';
    if (rawPass.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const hash = bcrypt.hashSync(rawPass, 10);
    await runSql('UPDATE users SET password_hash = ? WHERE id = ?', [hash, patientId]);

    res.json({
      message: `Password reset for ${patient.name}.`,
      temporaryPassword: rawPass,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
