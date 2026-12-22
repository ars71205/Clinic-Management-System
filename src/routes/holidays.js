import express from 'express';
import { queryAll, queryOne, runSql } from '../db.js';
import { requireAuth, requireDoctor } from '../auth.js';

const router = express.Router();

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function parseWeeklyOffDays(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && !Number.isNaN(Number(s)))
    .map((s) => Number(s))
    .filter((n) => n >= 0 && n <= 6);
}

/**
 * Check if the clinic is closed on a YYYY-MM-DD date due to a specific holiday or weekly off-day.
 */
export async function checkClinicClosedOnDate(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { is_closed: false, closed_reason: null };
  }

  const holiday = await queryOne('SELECT * FROM clinic_holidays WHERE holiday_date = ?', [
    dateStr,
  ]);
  if (holiday) {
    return {
      is_closed: true,
      closed_reason: holiday.reason ? `Holiday: ${holiday.reason}` : 'Clinic Holiday',
    };
  }

  const settings = await queryOne('SELECT weekly_off_days FROM clinic_settings WHERE id = 1');
  const offDays = parseWeeklyOffDays(settings?.weekly_off_days);
  const [y, m, d] = dateStr.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();

  if (offDays.includes(weekday)) {
    return {
      is_closed: true,
      closed_reason: `Weekly Off (${DAY_NAMES[weekday]})`,
    };
  }

  return { is_closed: false, closed_reason: null };
}

router.get('/', requireAuth, async (_req, res, next) => {
  try {
    const settings = await queryOne('SELECT weekly_off_days FROM clinic_settings WHERE id = 1');
    const holidays = await queryAll(
      'SELECT * FROM clinic_holidays ORDER BY holiday_date ASC'
    );
    res.json({
      weekly_off_days: parseWeeklyOffDays(settings?.weekly_off_days),
      holidays,
    });
  } catch (err) {
    next(err);
  }
});

router.put('/weekly', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const days = Array.isArray(req.body?.weekly_off_days) ? req.body.weekly_off_days : [];
    const clean = [...new Set(days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort();

    await runSql('UPDATE clinic_settings SET weekly_off_days = ? WHERE id = 1', [clean.join(',')]);
    res.json({ weekly_off_days: clean });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const { holiday_date, reason } = req.body || {};
    if (!holiday_date || !/^\d{4}-\d{2}-\d{2}$/.test(String(holiday_date))) {
      return res.status(400).json({ error: 'Valid holiday date (YYYY-MM-DD) is required.' });
    }

    const existing = await queryOne('SELECT id FROM clinic_holidays WHERE holiday_date = ?', [
      holiday_date,
    ]);
    if (existing) {
      return res.status(409).json({ error: 'This date is already marked as a clinic holiday.' });
    }

    const result = await runSql(
      'INSERT INTO clinic_holidays (holiday_date, reason) VALUES (?, ?)',
      [holiday_date, reason ? String(reason).trim() : 'Clinic Off Day']
    );

    const affected = await queryOne(
      "SELECT COUNT(*) AS cnt FROM appointments WHERE appointment_date = ? AND status IN ('Booked', 'Checked-In')",
      [holiday_date]
    );

    const created = await queryOne('SELECT * FROM clinic_holidays WHERE id = ?', [
      result.lastInsertRowid,
    ]);
    res.status(201).json({
      holiday: created,
      affectedAppointments: Number(affected?.cnt || 0),
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    await runSql('DELETE FROM clinic_holidays WHERE id = ?', [Number(req.params.id)]);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

export default router;
