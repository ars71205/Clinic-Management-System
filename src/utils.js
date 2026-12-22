import { queryOne } from './db.js';

/**
 * Normalize a 10-digit Indian mobile number (+91 optional).
 * Returns clean 10-digit string or null if invalid.
 */
export function normalizeIndianPhone(input) {
  if (!input) return null;
  let digits = String(input).replace(/[\s\-()]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
  else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
  if (/^[6-9]\d{9}$/.test(digits)) {
    return digits;
  }
  return null;
}

export function normalizeRecoveryPin(input) {
  if (input === undefined || input === null || String(input).trim() === '') return null;
  const trimmed = String(input).trim();
  if (/^\d{4,6}$/.test(trimmed)) return trimmed;
  return false;
}

export function formatTime12h(hhmm) {
  const [hStr, mStr] = hhmm.split(':');
  let h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  if (h === 0) h = 12;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
}

function parseMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map((x) => parseInt(x, 10));
  return h * 60 + m;
}

function minutesToHhmm(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function generateClinicSlots(settings) {
  const duration = Math.max(5, Number(settings.slot_duration_mins) || 15);
  const slots = [];

  const addRange = (startStr, endStr, session) => {
    if (!startStr || !endStr) return;
    const start = parseMinutes(startStr);
    const end = parseMinutes(endStr);
    for (let t = start; t + duration <= end; t += duration) {
      const hhmm = minutesToHhmm(t);
      slots.push({
        value: formatTime12h(hhmm),
        hhmm,
        session,
      });
    }
  };

  addRange(settings.morning_start, settings.morning_end, 'Morning');
  addRange(settings.evening_start, settings.evening_end, 'Evening');
  return slots;
}

export async function generateNextUhid() {
  const year = new Date().getFullYear();
  const row = await queryOne("SELECT COUNT(*) AS cnt FROM users WHERE role = 'patient'");
  let seq = Number(row?.cnt || 0) + 1;
  while (true) {
    const candidate = `CLN-${year}-${String(seq).padStart(4, '0')}`;
    const exists = await queryOne('SELECT id FROM users WHERE uhid = ?', [candidate]);
    if (!exists) return candidate;
    seq += 1;
  }
}

export async function generateNextCode(table, column, prefix) {
  const year = new Date().getFullYear();
  const row = await queryOne(`SELECT COUNT(*) AS cnt FROM ${table}`);
  let seq = Number(row?.cnt || 0) + 1;
  while (true) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    const exists = await queryOne(`SELECT id FROM ${table} WHERE ${column} = ?`, [candidate]);
    if (!exists) return candidate;
    seq += 1;
  }
}

export function getTodayIsoDate() {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}
