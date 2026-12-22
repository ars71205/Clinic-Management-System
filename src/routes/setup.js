import express from 'express';
import bcrypt from 'bcryptjs';
import { queryOne, runSql, withTransaction } from '../db.js';
import { sanitizeUser, signToken } from '../auth.js';
import { normalizeIndianPhone } from '../utils.js';
import { seedSamplePatients } from '../seed.js';

const router = express.Router();

export async function isClinicInitialized() {
  const doctor = await queryOne("SELECT id FROM users WHERE role = 'doctor'");
  const settings = await queryOne('SELECT id FROM clinic_settings WHERE id = 1');
  return Boolean(doctor && settings);
}

router.get('/status', async (_req, res, next) => {
  try {
    const initialized = await isClinicInitialized();
    const clinic = initialized ? await queryOne('SELECT * FROM clinic_settings WHERE id = 1') : null;
    res.json({ initialized, clinic });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    if (await isClinicInitialized()) {
      return res.status(403).json({
        error: 'Clinic is already configured. Only one doctor account is permitted.',
      });
    }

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
      password,
      address,
      upi_id,
      default_consultation_fee,
      slot_duration_mins,
      morning_start,
      morning_end,
      evening_start,
      evening_end,
      gst_number,
      load_sample_data,
    } = req.body || {};

    if (!doctor_name || !String(doctor_name).trim()) {
      return res.status(400).json({ error: 'Doctor name is required.' });
    }
    if (!clinic_name || !String(clinic_name).trim()) {
      return res.status(400).json({ error: 'Clinic name is required.' });
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        error: 'A valid email address is required for doctor login and password recovery.',
      });
    }

    let cleanPhone = null;
    if (phone && String(phone).trim()) {
      cleanPhone = normalizeIndianPhone(phone);
      if (!cleanPhone) {
        return res.status(400).json({
          error: 'Contact mobile must be a valid 10-digit Indian mobile number.',
        });
      }
    }

    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const passwordHash = bcrypt.hashSync(String(password), 10);
    const cleanClinicName = String(clinic_name).trim();
    const cleanDoctorName = String(doctor_name).trim();
    const isDemo = load_sample_data ? 1 : 0;

    const doctorId = await withTransaction(async () => {
      await runSql(
        `INSERT INTO clinic_settings (
          id, clinic_name, tagline, doctor_name, doctor_qualifications, specialization, doctor_bio,
          registration_no, phone, email, address, upi_id, upi_name,
          default_consultation_fee, slot_duration_mins,
          morning_start, morning_end, evening_start, evening_end, gst_number, is_demo
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          cleanClinicName,
          tagline ? String(tagline).trim() : 'Personalized Care & Consultation',
          cleanDoctorName,
          doctor_qualifications ? String(doctor_qualifications).trim() : '',
          specialization ? String(specialization).trim() : 'General Physician',
          doctor_bio ? String(doctor_bio).trim() : '',
          registration_no ? String(registration_no).trim() : '',
          cleanPhone ? `+91 ${cleanPhone}` : '',
          cleanEmail,
          address ? String(address).trim() : '',
          upi_id ? String(upi_id).trim() : '',
          cleanClinicName,
          default_consultation_fee !== undefined && default_consultation_fee !== ''
            ? Number(default_consultation_fee)
            : 400,
          slot_duration_mins ? Number(slot_duration_mins) : 15,
          morning_start || '09:30',
          morning_end || '13:30',
          evening_start || '17:00',
          evening_end || '20:30',
          gst_number ? String(gst_number).trim() : '',
          isDemo,
        ],
        { skipPersist: true }
      );

      const docRes = await runSql(
        `INSERT INTO users (
          role, uhid, name, phone, email, password_hash, address
        ) VALUES ('doctor', NULL, ?, ?, ?, ?, ?)`,
        [
          cleanDoctorName,
          cleanPhone,
          cleanEmail,
          passwordHash,
          address ? String(address).trim() : null,
        ],
        { skipPersist: true }
      );

      return docRes.lastInsertRowid;
    });

    if (load_sample_data) {
      await seedSamplePatients();
    }

    const doctor = await queryOne('SELECT * FROM users WHERE id = ?', [doctorId]);
    const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
    const token = signToken(doctor);

    res.status(201).json({
      token,
      user: sanitizeUser(doctor),
      clinic,
      initialized: true,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
