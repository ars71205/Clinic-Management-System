import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { queryOne, runSql } from '../db.js';
import { requireAuth, sanitizeUser, signToken } from '../auth.js';
import { generateNextUhid, normalizeIndianPhone } from '../utils.js';
import { isSmtpConfigured, sendPasswordResetOtpEmail, sendSignupOtpEmail } from '../mailer.js';

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Step 1 of Patient Sign-Up: Send 6-digit verification OTP to email
router.post('/send-signup-otp', async (req, res, next) => {
  try {
    const rawEmail = req.body?.email;
    const name = req.body?.name ? String(req.body.name).trim() : '';

    if (!rawEmail || !EMAIL_REGEX.test(String(rawEmail).trim())) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const cleanEmail = String(rawEmail).trim().toLowerCase();
    const existingEmail = await queryOne('SELECT id FROM users WHERE lower(email) = ?', [cleanEmail]);
    if (existingEmail) {
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = bcrypt.hashSync(otp, 10);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await runSql('DELETE FROM signup_verifications WHERE email = ?', [cleanEmail]);
    await runSql(
      'INSERT INTO signup_verifications (email, otp_hash, expires_at, attempts) VALUES (?, ?, ?, 0)',
      [cleanEmail, otpHash, expiresAt]
    );

    const clinic = await queryOne('SELECT clinic_name FROM clinic_settings WHERE id = 1');
    const delivery = await sendSignupOtpEmail({
      to: cleanEmail,
      name,
      otp,
      clinicName: clinic?.clinic_name,
    });

    res.json({
      message:
        delivery.deliveredVia === 'dev-console'
          ? 'Verification OTP generated (check server console in local dev mode without SMTP).'
          : 'A 6-digit verification OTP has been sent to your email address (valid 10 minutes).',
    });
  } catch (err) {
    next(err);
  }
});

// Patient-only email-based registration with verified email OTP. Mobile number is stored strictly as a contact detail.
router.post('/register', async (req, res, next) => {
  try {
    const {
      name,
      phone,
      email,
      otp,
      password,
      age,
      gender,
      blood_group,
      address,
      allergies,
      chronic_conditions,
      emergency_contact,
      role,
    } = req.body || {};

    if (role && role !== 'patient') {
      return res.status(403).json({
        error: 'Only patient registration is allowed. This clinic supports a single pre-configured doctor.',
      });
    }

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Full name is required.' });
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : null;
    if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    let normalizedPhone = null;
    if (phone && String(phone).trim()) {
      normalizedPhone = normalizeIndianPhone(phone);
      if (!normalizedPhone) {
        return res.status(400).json({
          error: 'Contact mobile must be a valid 10-digit Indian mobile number (starting with 6-9).',
        });
      }
    }

    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const existingEmail = await queryOne('SELECT id FROM users WHERE lower(email) = ?', [cleanEmail]);
    if (existingEmail) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    if (!otp || !/^\d{6}$/.test(String(otp).trim())) {
      return res.status(400).json({
        error: 'Please enter the 6-digit verification OTP sent to your email.',
      });
    }

    const verification = await queryOne('SELECT * FROM signup_verifications WHERE email = ?', [
      cleanEmail,
    ]);
    if (!verification) {
      return res.status(400).json({
        error: 'Please click "Send OTP" to verify your email address first.',
      });
    }
    if (Number(verification.attempts || 0) >= 5) {
      return res.status(429).json({
        error: 'Too many invalid OTP attempts. Please request a new verification OTP.',
      });
    }
    if (new Date(verification.expires_at).getTime() < Date.now()) {
      return res.status(400).json({
        error: 'Your verification OTP has expired. Please request a new one.',
      });
    }
    if (!bcrypt.compareSync(String(otp).trim(), verification.otp_hash)) {
      await runSql(
        'UPDATE signup_verifications SET attempts = COALESCE(attempts, 0) + 1 WHERE email = ?',
        [cleanEmail]
      );
      return res.status(401).json({
        error: 'Incorrect email verification OTP. Please check your inbox and try again.',
      });
    }

    await runSql('DELETE FROM signup_verifications WHERE email = ?', [cleanEmail]);

    const passwordHash = bcrypt.hashSync(String(password), 10);
    const uhid = await generateNextUhid();

    const result = await runSql(
      `INSERT INTO users (
        role, uhid, name, phone, email, password_hash,
        age, gender, blood_group, address, allergies, chronic_conditions, emergency_contact
      ) VALUES ('patient', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uhid,
        String(name).trim(),
        normalizedPhone,
        cleanEmail,
        passwordHash,
        age ? Number(age) : null,
        gender || null,
        blood_group || null,
        address ? String(address).trim() : null,
        allergies ? String(allergies).trim() : null,
        chronic_conditions ? String(chronic_conditions).trim() : null,
        emergency_contact ? String(emergency_contact).trim() : null,
      ]
    );

    const created = await queryOne('SELECT * FROM users WHERE id = ?', [result.lastInsertRowid]);
    const token = signToken(created);
    res.status(201).json({
      token,
      user: sanitizeUser(created),
    });
  } catch (err) {
    next(err);
  }
});

// Email-only sign in
router.post('/login', async (req, res, next) => {
  try {
    const rawEmail = req.body?.email ?? req.body?.identifier;
    const password = req.body?.password;

    if (!rawEmail || !password) {
      return res.status(400).json({ error: 'Email address and password are required.' });
    }

    const cleanEmail = String(rawEmail).trim().toLowerCase();
    if (!EMAIL_REGEX.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please sign in using your registered email address.' });
    }

    const user = await queryOne('SELECT * FROM users WHERE lower(email) = ?', [cleanEmail]);
    if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = signToken(user);
    res.json({
      token,
      user: sanitizeUser(user),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
    res.json({ user: req.user, clinic });
  } catch (err) {
    next(err);
  }
});

router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const {
      name,
      email,
      phone,
      age,
      gender,
      blood_group,
      address,
      allergies,
      chronic_conditions,
      emergency_contact,
      current_password,
      new_password,
    } = req.body || {};

    const current = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!current) return res.status(404).json({ error: 'User not found' });

    let nextEmail = current.email;
    if (email !== undefined && String(email).trim() !== '') {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!EMAIL_REGEX.test(cleanEmail)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      const conflict = await queryOne('SELECT id FROM users WHERE lower(email) = ? AND id != ?', [
        cleanEmail,
        req.user.id,
      ]);
      if (conflict) {
        return res.status(409).json({ error: 'That email is already linked to another account.' });
      }
      nextEmail = cleanEmail;
    }

    let nextPhone = current.phone;
    if (phone !== undefined) {
      if (String(phone).trim() === '') {
        nextPhone = null;
      } else {
        const normalized = normalizeIndianPhone(phone);
        if (!normalized) {
          return res.status(400).json({
            error: 'Contact mobile must be a valid 10-digit Indian mobile number.',
          });
        }
        nextPhone = normalized;
      }
    }

    let nextHash = current.password_hash;
    if (new_password) {
      if (!current_password || !bcrypt.compareSync(String(current_password), current.password_hash)) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
      if (String(new_password).length < 6) {
        return res.status(400).json({ error: 'New password must be at least 6 characters.' });
      }
      nextHash = bcrypt.hashSync(String(new_password), 10);
    }

    await runSql(
      `UPDATE users SET
        name = ?,
        email = ?,
        phone = ?,
        password_hash = ?,
        age = ?,
        gender = ?,
        blood_group = ?,
        address = ?,
        allergies = ?,
        chronic_conditions = ?,
        emergency_contact = ?
      WHERE id = ?`,
      [
        name ? String(name).trim() : current.name,
        nextEmail,
        nextPhone,
        nextHash,
        age !== undefined && age !== '' ? Number(age) : current.age,
        gender !== undefined ? gender : current.gender,
        blood_group !== undefined ? blood_group : current.blood_group,
        address !== undefined ? address : current.address,
        allergies !== undefined ? allergies : current.allergies,
        chronic_conditions !== undefined ? chronic_conditions : current.chronic_conditions,
        emergency_contact !== undefined ? emergency_contact : current.emergency_contact,
        req.user.id,
      ]
    );

    const updated = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
    res.json({ user: sanitizeUser(updated) });
  } catch (err) {
    next(err);
  }
});

// Send 6-digit Email OTP for Forgot Password
router.post('/forgot-password', async (req, res, next) => {
  try {
    const rawEmail = req.body?.email;
    if (!rawEmail || !EMAIL_REGEX.test(String(rawEmail).trim())) {
      return res.status(400).json({ error: 'Please enter a valid registered email address.' });
    }

    const cleanEmail = String(rawEmail).trim().toLowerCase();
    const user = await queryOne('SELECT * FROM users WHERE lower(email) = ?', [cleanEmail]);

    if (!user) {
      // Avoid disclosing whether an email exists; if SMTP isn't configured in prod, surface config error first
      if (process.env.NODE_ENV === 'production' && !isSmtpConfigured()) {
        return res.status(503).json({
          error: 'Email OTP service is not configured on the server yet.',
        });
      }
      return res.json({
        message: 'If an account is registered with this email, a 6-digit OTP has been sent.',
      });
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = bcrypt.hashSync(otp, 10);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await runSql(
      'UPDATE users SET reset_otp_hash = ?, reset_otp_expires_at = ?, reset_otp_attempts = 0 WHERE id = ?',
      [otpHash, expiresAt, user.id]
    );

    const clinic = await queryOne('SELECT clinic_name FROM clinic_settings WHERE id = 1');
    const delivery = await sendPasswordResetOtpEmail({
      to: cleanEmail,
      name: user.name,
      otp,
      clinicName: clinic?.clinic_name,
    });

    res.json({
      message:
        delivery.deliveredVia === 'dev-console'
          ? 'OTP generated (check server console in local dev mode without SMTP).'
          : 'A 6-digit OTP has been sent to your email address (valid for 10 minutes).',
    });
  } catch (err) {
    next(err);
  }
});

// Verify 6-digit Email OTP (or optional ADMIN_RECOVERY_KEY for doctor) and set new password
router.post('/reset-password', async (req, res, next) => {
  try {
    const { email, otp, admin_recovery_key, new_password } = req.body || {};

    if (!email || !EMAIL_REGEX.test(String(email).trim())) {
      return res.status(400).json({ error: 'Valid registered email address is required.' });
    }
    if (!new_password || String(new_password).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const user = await queryOne('SELECT * FROM users WHERE lower(email) = ?', [cleanEmail]);
    if (!user) {
      return res.status(400).json({ error: 'Invalid email or OTP.' });
    }

    // Optional emergency fallback for doctor via server ADMIN_RECOVERY_KEY
    if (
      user.role === 'doctor' &&
      admin_recovery_key &&
      process.env.ADMIN_RECOVERY_KEY &&
      String(admin_recovery_key).trim() === process.env.ADMIN_RECOVERY_KEY
    ) {
      const nextHash = bcrypt.hashSync(String(new_password), 10);
      await runSql(
        'UPDATE users SET password_hash = ?, reset_otp_hash = NULL, reset_otp_expires_at = NULL, reset_otp_attempts = 0 WHERE id = ?',
        [nextHash, user.id]
      );
      return res.json({
        message: 'Password reset successfully. You can now sign in with your new password.',
      });
    }

    if (!otp || !/^\d{6}$/.test(String(otp).trim())) {
      return res.status(400).json({ error: 'Please enter the 6-digit OTP sent to your email.' });
    }

    if (!user.reset_otp_hash || !user.reset_otp_expires_at) {
      return res.status(400).json({ error: 'No active OTP found. Please request a new OTP.' });
    }

    if (Number(user.reset_otp_attempts || 0) >= 5) {
      return res.status(429).json({
        error: 'Too many invalid OTP attempts. Please request a new OTP.',
      });
    }

    if (new Date(user.reset_otp_expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'This OTP has expired. Please request a new one.' });
    }

    const matches = bcrypt.compareSync(String(otp).trim(), user.reset_otp_hash);
    if (!matches) {
      await runSql('UPDATE users SET reset_otp_attempts = COALESCE(reset_otp_attempts, 0) + 1 WHERE id = ?', [
        user.id,
      ]);
      return res.status(401).json({ error: 'Incorrect OTP. Please check your email and try again.' });
    }

    const nextHash = bcrypt.hashSync(String(new_password), 10);
    await runSql(
      'UPDATE users SET password_hash = ?, reset_otp_hash = NULL, reset_otp_expires_at = NULL, reset_otp_attempts = 0 WHERE id = ?',
      [nextHash, user.id]
    );

    res.json({
      message: 'Password reset successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    next(err);
  }
});

export default router;
