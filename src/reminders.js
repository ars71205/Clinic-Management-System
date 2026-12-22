import { queryAll, queryOne, runSql } from './db.js';
import { getTodayIsoDate } from './utils.js';
import {
  sendDoctorScheduleReminderEmail,
  sendPatientAppointmentReminderEmail,
} from './mailer.js';

function getTomorrowIsoDate() {
  const now = new Date(Date.now() + 86400000);
  const offsetMs = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}

/**
 * Send appointment reminder emails to patients (today & tomorrow upcoming visits)
 * and daily OPD schedule digest to the doctor.
 */
export async function runAppointmentReminders({ force = false } = {}) {
  const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
  const doctor = await queryOne("SELECT email FROM users WHERE role = 'doctor'");
  if (!clinic || !doctor) {
    return { patientsNotified: 0, doctorNotified: false };
  }

  const doctorEmail = clinic.email || doctor.email;
  const today = getTodayIsoDate();
  const tomorrow = getTomorrowIsoDate();

  let patientsNotified = 0;
  let doctorNotified = false;

  // 1. Patient reminders for today/tomorrow upcoming appointments not yet reminded
  const dueCondition = force ? '1=1' : 'a.reminder_sent_at IS NULL';
  const upcomingForPatients = await queryAll(
    `SELECT a.*, u.name AS patient_name, u.email AS patient_email
     FROM appointments a
     JOIN users u ON u.id = a.patient_id
     WHERE a.appointment_date IN (?, ?)
       AND a.status IN ('Booked', 'Checked-In')
       AND u.email IS NOT NULL AND u.email != ''
       AND ${dueCondition}
     ORDER BY a.appointment_date ASC, a.token_number ASC`,
    [today, tomorrow]
  );

  for (const appt of upcomingForPatients) {
    try {
      await sendPatientAppointmentReminderEmail({ clinic, appointment: appt });
      await runSql(
        "UPDATE appointments SET reminder_sent_at = datetime('now', 'localtime') WHERE id = ?",
        [appt.id]
      );
      patientsNotified += 1;
    } catch (err) {
      console.error(`Failed patient reminder for appt ${appt.id}:`, err.message);
    }
  }

  // 2. Doctor daily schedule reminder for today (or tomorrow if requested)
  if (doctorEmail && (force || clinic.doctor_reminder_sent_date !== today)) {
    const todayAppts = await queryAll(
      `SELECT a.*, u.name AS patient_name
       FROM appointments a
       JOIN users u ON u.id = a.patient_id
       WHERE a.appointment_date = ?
         AND a.status IN ('Booked', 'Checked-In', 'In-Consultation')
       ORDER BY a.token_number ASC`,
      [today]
    );

    if (todayAppts.length > 0) {
      try {
        await sendDoctorScheduleReminderEmail({
          clinic: { ...clinic, email: doctorEmail },
          dateStr: today,
          appointments: todayAppts,
        });
        await runSql('UPDATE clinic_settings SET doctor_reminder_sent_date = ? WHERE id = 1', [
          today,
        ]);
        doctorNotified = true;
      } catch (err) {
        console.error('Failed doctor schedule reminder:', err.message);
      }
    }
  }

  return { patientsNotified, doctorNotified };
}

let schedulerStarted = false;

export function startReminderScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Run shortly after boot, then every 15 minutes
  setTimeout(() => {
    runAppointmentReminders().catch((err) =>
      console.error('Initial reminder check failed:', err.message)
    );
  }, 15000);

  setInterval(() => {
    runAppointmentReminders().catch((err) =>
      console.error('Periodic reminder check failed:', err.message)
    );
  }, 15 * 60 * 1000);
}
