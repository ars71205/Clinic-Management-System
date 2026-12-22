import express from 'express';
import { queryAll, queryOne, runSql, withTransaction } from '../db.js';
import { requireAuth, requireDoctor } from '../auth.js';
import { generateNextCode } from '../utils.js';

const router = express.Router();

async function attachItems(prescriptions) {
  const result = [];
  for (const rx of prescriptions) {
    const items = await queryAll(
      'SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY id ASC',
      [rx.id]
    );
    result.push({ ...rx, items });
  }
  return result;
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { patient_id, search } = req.query;

    let sql = `
      SELECT p.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
             u.age AS patient_age, u.gender AS patient_gender, u.blood_group AS patient_blood_group,
             u.allergies AS patient_allergies
      FROM prescriptions p
      JOIN users u ON u.id = p.patient_id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'patient') {
      sql += ' AND p.patient_id = ?';
      params.push(req.user.id);
    } else if (patient_id) {
      sql += ' AND p.patient_id = ?';
      params.push(Number(patient_id));
    }

    sql += ' ORDER BY p.created_at DESC, p.id DESC';
    let rows = await queryAll(sql, params);

    if (search) {
      const q = String(search).trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.rx_number && r.rx_number.toLowerCase().includes(q)) ||
          (r.patient_name && r.patient_name.toLowerCase().includes(q)) ||
          (r.patient_uhid && r.patient_uhid.toLowerCase().includes(q)) ||
          (r.diagnosis && r.diagnosis.toLowerCase().includes(q))
      );
    }

    res.json({ prescriptions: await attachItems(rows) });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const rx = await queryOne(
      `SELECT p.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
              u.age AS patient_age, u.gender AS patient_gender, u.blood_group AS patient_blood_group,
              u.allergies AS patient_allergies
       FROM prescriptions p JOIN users u ON u.id = p.patient_id WHERE p.id = ?`,
      [Number(req.params.id)]
    );
    if (!rx) return res.status(404).json({ error: 'Prescription not found.' });
    if (req.user.role === 'patient' && rx.patient_id !== req.user.id) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    rx.items = await queryAll(
      'SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY id ASC',
      [rx.id]
    );
    res.json({ prescription: rx });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const {
      patient_id,
      appointment_id,
      diagnosis,
      symptoms,
      clinical_notes,
      advice,
      follow_up_date,
      items,
      mark_appointment_completed,
    } = req.body || {};

    if (!patient_id) return res.status(400).json({ error: 'Patient is required.' });
    if (!diagnosis || !String(diagnosis).trim()) {
      return res.status(400).json({ error: 'Diagnosis is required.' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Add at least one medicine to the prescription.' });
    }

    const patient = await queryOne("SELECT id FROM users WHERE id = ? AND role = 'patient'", [
      Number(patient_id),
    ]);
    if (!patient) return res.status(404).json({ error: 'Patient not found.' });

    const rxNumber = await generateNextCode('prescriptions', 'rx_number', 'RX');

    const rxId = await withTransaction(async () => {
      const result = await runSql(
        `INSERT INTO prescriptions (
          rx_number, patient_id, appointment_id, diagnosis, symptoms, clinical_notes, advice, follow_up_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          rxNumber,
          Number(patient_id),
          appointment_id ? Number(appointment_id) : null,
          String(diagnosis).trim(),
          symptoms ? String(symptoms).trim() : null,
          clinical_notes ? String(clinical_notes).trim() : null,
          advice ? String(advice).trim() : null,
          follow_up_date || null,
        ],
        { skipPersist: true }
      );

      for (const item of items) {
        if (!item.medicine_name || !String(item.medicine_name).trim()) continue;
        await runSql(
          `INSERT INTO prescription_items (
            prescription_id, medicine_name, dosage, frequency, timing, duration_days, instructions
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            result.lastInsertRowid,
            String(item.medicine_name).trim(),
            item.dosage ? String(item.dosage).trim() : '',
            item.frequency ? String(item.frequency).trim() : '1-0-1',
            item.timing ? String(item.timing).trim() : 'After Food',
            item.duration_days ? String(item.duration_days).trim() : '5 days',
            item.instructions ? String(item.instructions).trim() : '',
          ],
          { skipPersist: true }
        );
      }

      if (appointment_id && mark_appointment_completed) {
        await runSql(
          "UPDATE appointments SET status = 'Completed' WHERE id = ? AND status != 'Cancelled'",
          [Number(appointment_id)],
          { skipPersist: true }
        );
      }

      return result.lastInsertRowid;
    });

    const created = await queryOne(
      `SELECT p.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
              u.age AS patient_age, u.gender AS patient_gender
       FROM prescriptions p JOIN users u ON u.id = p.patient_id WHERE p.id = ?`,
      [rxId]
    );
    created.items = await queryAll(
      'SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY id ASC',
      [rxId]
    );
    res.status(201).json({ prescription: created });
  } catch (err) {
    next(err);
  }
});

export default router;
