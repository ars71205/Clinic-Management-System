import express from 'express';
import { queryAll, queryOne, runSql } from '../db.js';
import { requireAuth, requireDoctor } from '../auth.js';
import { generateClinicSlots, getTodayIsoDate } from '../utils.js';
import { checkClinicClosedOnDate } from './holidays.js';
import { sendBookingConfirmationEmails } from '../mailer.js';
import { runAppointmentReminders } from '../reminders.js';

const router = express.Router();

// Get available appointment slots for a given date (connected to holidays & weekly off-days)
router.get('/slots', requireAuth, async (req, res, next) => {
  try {
    const date = req.query.date ? String(req.query.date) : getTodayIsoDate();
    const closedInfo = await checkClinicClosedOnDate(date);
    if (closedInfo.is_closed) {
      return res.json({
        date,
        is_closed: true,
        closed_reason: closedInfo.closed_reason,
        slots: [],
      });
    }

    const settings = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
    const allSlots = generateClinicSlots(settings);

    const booked = await queryAll(
      `SELECT slot_time FROM appointments
       WHERE appointment_date = ? AND status != 'Cancelled'`,
      [date]
    );
    const bookedSet = new Set(booked.map((b) => b.slot_time));

    const slots = allSlots.map((s) => ({
      ...s,
      available: !bookedSet.has(s.value),
    }));

    res.json({
      date,
      is_closed: false,
      closed_reason: null,
      slots,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { date, status, patient_id, search } = req.query;

    let sql = `
      SELECT a.*, u.name AS patient_name, u.uhid AS patient_uhid,
             u.phone AS patient_phone, u.email AS patient_email, u.age AS patient_age, u.gender AS patient_gender,
             u.blood_group AS patient_blood_group, u.allergies AS patient_allergies
      FROM appointments a
      JOIN users u ON u.id = a.patient_id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'patient') {
      sql += ' AND a.patient_id = ?';
      params.push(req.user.id);
    } else if (patient_id) {
      sql += ' AND a.patient_id = ?';
      params.push(Number(patient_id));
    }

    if (date) {
      sql += ' AND a.appointment_date = ?';
      params.push(String(date));
    }

    if (status && status !== 'All') {
      sql += ' AND a.status = ?';
      params.push(String(status));
    }

    sql += ' ORDER BY a.appointment_date DESC, a.token_number ASC, a.id DESC';

    let rows = await queryAll(sql, params);
    if (search) {
      const q = String(search).trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.patient_name && r.patient_name.toLowerCase().includes(q)) ||
          (r.patient_uhid && r.patient_uhid.toLowerCase().includes(q)) ||
          (r.patient_phone && r.patient_phone.includes(q)) ||
          (r.reason && r.reason.toLowerCase().includes(q))
      );
    }

    res.json({ appointments: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { patient_id, appointment_date, slot_time, visit_type, reason } = req.body || {};

    const targetPatientId =
      req.user.role === 'doctor' ? Number(patient_id) : req.user.id;

    if (!targetPatientId) {
      return res.status(400).json({ error: 'Patient selection is required.' });
    }

    const patient = await queryOne(
      "SELECT id, name, uhid, email FROM users WHERE id = ? AND role = 'patient'",
      [targetPatientId]
    );
    if (!patient) {
      return res.status(404).json({ error: 'Patient record not found.' });
    }

    const dateStr = appointment_date || getTodayIsoDate();
    const closedInfo = await checkClinicClosedOnDate(dateStr);
    if (closedInfo.is_closed) {
      return res.status(400).json({
        error: `Clinic is closed on ${dateStr} (${closedInfo.closed_reason}). Please choose an open working day.`,
      });
    }

    const chosenVisitType = visit_type || 'Consultation';
    const chosenSlot = slot_time || (chosenVisitType === 'Walk-in' ? 'Walk-in' : '');

    if (!chosenSlot) {
      return res.status(400).json({ error: 'Please select an appointment time slot.' });
    }

    if (chosenSlot !== 'Walk-in') {
      const conflict = await queryOne(
        `SELECT id FROM appointments
         WHERE appointment_date = ? AND slot_time = ? AND status != 'Cancelled'`,
        [dateStr, chosenSlot]
      );
      if (conflict) {
        return res
          .status(409)
          .json({ error: 'This time slot is already booked. Please choose another slot.' });
      }
    }

    const maxTokenRow = await queryOne(
      'SELECT COALESCE(MAX(token_number), 0) AS max_tok FROM appointments WHERE appointment_date = ?',
      [dateStr]
    );
    const nextToken = Number(maxTokenRow?.max_tok || 0) + 1;
    const initialStatus =
      chosenVisitType === 'Walk-in' && req.user.role === 'doctor' ? 'Checked-In' : 'Booked';

    const result = await runSql(
      `INSERT INTO appointments (
        patient_id, appointment_date, slot_time, token_number, visit_type, reason, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        targetPatientId,
        dateStr,
        chosenSlot,
        nextToken,
        chosenVisitType,
        reason ? String(reason).trim() : null,
        initialStatus,
      ]
    );

    const created = await queryOne(
      `SELECT a.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone, u.email AS patient_email
       FROM appointments a JOIN users u ON u.id = a.patient_id WHERE a.id = ?`,
      [result.lastInsertRowid]
    );

    // Send booking confirmation emails to both patient & doctor (non-blocking)
    const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
    sendBookingConfirmationEmails({ clinic, patient, appointment: created }).catch(() => {});

    res.status(201).json({ appointment: created });
  } catch (err) {
    next(err);
  }
});

router.post('/send-reminders', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const force = Boolean(req.body?.force);
    const summary = await runAppointmentReminders({ force });
    res.json(summary);
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireAuth, async (req, res, next) => {
  try {
    const apptId = Number(req.params.id);
    const existing = await queryOne('SELECT * FROM appointments WHERE id = ?', [apptId]);
    if (!existing) {
      return res.status(404).json({ error: 'Appointment not found.' });
    }

    if (req.user.role === 'patient') {
      if (existing.patient_id !== req.user.id) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      if (req.body?.status !== 'Cancelled') {
        return res.status(403).json({ error: 'Patients can only cancel their booked appointments.' });
      }
      if (!['Booked', 'Checked-In'].includes(existing.status)) {
        return res.status(400).json({ error: 'Only upcoming appointments can be cancelled.' });
      }
      await runSql("UPDATE appointments SET status = 'Cancelled' WHERE id = ?", [apptId]);
      const updated = await queryOne('SELECT * FROM appointments WHERE id = ?', [apptId]);
      return res.json({ appointment: updated });
    }

    const {
      status,
      vitals_bp,
      vitals_pulse,
      vitals_temp,
      vitals_weight,
      vitals_spo2,
      doctor_notes,
    } = req.body || {};

    await runSql(
      `UPDATE appointments SET
        status = ?,
        vitals_bp = ?,
        vitals_pulse = ?,
        vitals_temp = ?,
        vitals_weight = ?,
        vitals_spo2 = ?,
        doctor_notes = ?
      WHERE id = ?`,
      [
        status || existing.status,
        vitals_bp !== undefined ? vitals_bp : existing.vitals_bp,
        vitals_pulse !== undefined ? vitals_pulse : existing.vitals_pulse,
        vitals_temp !== undefined ? vitals_temp : existing.vitals_temp,
        vitals_weight !== undefined ? vitals_weight : existing.vitals_weight,
        vitals_spo2 !== undefined ? vitals_spo2 : existing.vitals_spo2,
        doctor_notes !== undefined ? doctor_notes : existing.doctor_notes,
        apptId,
      ]
    );

    const updated = await queryOne(
      `SELECT a.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone
       FROM appointments a JOIN users u ON u.id = a.patient_id WHERE a.id = ?`,
      [apptId]
    );
    res.json({ appointment: updated });
  } catch (err) {
    next(err);
  }
});

export default router;
