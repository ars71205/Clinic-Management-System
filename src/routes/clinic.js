import express from 'express';
import bcrypt from 'bcryptjs';
import { queryOne, runSql } from '../db.js';
import { requireAuth, requireDoctor } from '../auth.js';
import { isClinicInitialized } from './setup.js';
import { normalizeIndianPhone } from '../utils.js';

const router = express.Router();

router.get('/', async (_req, res, next) => {
  try {
    const initialized = await isClinicInitialized();
    const clinic = initialized ? await queryOne('SELECT * FROM clinic_settings WHERE id = 1') : null;
    res.json({ initialized, clinic });
  } catch (err) {
    next(err);
  }
});

router.put('/', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const current = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
    if (!current) return res.status(404).json({ error: 'Clinic settings not found' });

    const {
      clinic_name,
      tagline,
      doctor_name,
      doctor_qualifications,
      specialization,
      doctor_bio,
      registration_no,
      phone,
      email,
      address,
      upi_id,
      upi_name,
      default_consultation_fee,
      slot_duration_mins,
      morning_start,
      morning_end,
      evening_start,
      evening_end,
      gst_number,
      login_email,
      new_password,
    } = req.body || {};

    const docUser = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (docUser) {
      let nextEmail = docUser.email;
      if (login_email !== undefined && String(login_email).trim() !== '') {
        const clean = String(login_email).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
          return res.status(400).json({ error: 'Please enter a valid login email address.' });
        }
        const conflict = await queryOne('SELECT id FROM users WHERE lower(email) = ? AND id != ?', [
          clean,
          docUser.id,
        ]);
        if (conflict) {
          return res.status(409).json({ error: 'That email is already used by another account.' });
        }
        nextEmail = clean;
      }

      let nextPhone = docUser.phone;
      if (phone !== undefined) {
        const normalized = normalizeIndianPhone(phone);
        if (normalized) nextPhone = normalized;
      }

      let nextHash = docUser.password_hash;
      if (new_password && String(new_password).trim()) {
        if (String(new_password).length < 6) {
          return res.status(400).json({ error: 'New password must be at least 6 characters.' });
        }
        nextHash = bcrypt.hashSync(String(new_password), 10);
      }

      await runSql(
        'UPDATE users SET name = ?, phone = ?, email = ?, password_hash = ? WHERE id = ?',
        [
          doctor_name ? String(doctor_name).trim() : docUser.name,
          nextPhone,
          nextEmail,
          nextHash,
          docUser.id,
        ]
      );
    }

    await runSql(
      `UPDATE clinic_settings SET
        clinic_name = ?,
        tagline = ?,
        doctor_name = ?,
        doctor_qualifications = ?,
        specialization = ?,
        doctor_bio = ?,
        registration_no = ?,
        phone = ?,
        email = ?,
        address = ?,
        upi_id = ?,
        upi_name = ?,
        default_consultation_fee = ?,
        slot_duration_mins = ?,
        morning_start = ?,
        morning_end = ?,
        evening_start = ?,
        evening_end = ?,
        gst_number = ?,
        updated_at = datetime('now', 'localtime')
      WHERE id = 1`,
      [
        clinic_name || current.clinic_name,
        tagline ?? current.tagline,
        doctor_name || current.doctor_name,
        doctor_qualifications ?? current.doctor_qualifications,
        specialization ?? current.specialization,
        doctor_bio ?? current.doctor_bio,
        registration_no ?? current.registration_no,
        phone ?? current.phone,
        (login_email && String(login_email).trim().toLowerCase()) || email || current.email,
        address ?? current.address,
        upi_id ?? current.upi_id,
        upi_name ?? (clinic_name || current.upi_name),
        default_consultation_fee !== undefined
          ? Number(default_consultation_fee)
          : current.default_consultation_fee,
        slot_duration_mins !== undefined
          ? Number(slot_duration_mins)
          : current.slot_duration_mins,
        morning_start ?? current.morning_start,
        morning_end ?? current.morning_end,
        evening_start ?? current.evening_start,
        evening_end ?? current.evening_end,
        gst_number ?? current.gst_number,
      ]
    );

    const updated = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
    res.json({ clinic: updated });
  } catch (err) {
    next(err);
  }
});

export default router;
