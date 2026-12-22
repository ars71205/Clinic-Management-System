import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { initDb, queryOne } from './db.js';
import { seedInitialData } from './seed.js';
import { requireAuth } from './auth.js';
import { getTodayIsoDate } from './utils.js';

import authRoutes from './routes/auth.js';
import clinicRoutes from './routes/clinic.js';
import setupRoutes from './routes/setup.js';
import patientRoutes from './routes/patients.js';
import appointmentRoutes from './routes/appointments.js';
import holidayRoutes from './routes/holidays.js';
import prescriptionRoutes from './routes/prescriptions.js';
import reportRoutes from './routes/reports.js';
import invoiceRoutes from './routes/invoices.js';
import { startReminderScheduler } from './reminders.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 5000;

app.use(cors());
app.use(express.json({ limit: '5mb' }));

await initDb();
await seedInitialData();
startReminderScheduler();

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.get('/api/dashboard', requireAuth, async (req, res, next) => {
  try {
    const today = getTodayIsoDate();
    const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');

    if (req.user.role === 'doctor') {
      const totalPatients =
        (await queryOne("SELECT COUNT(*) AS cnt FROM users WHERE role = 'patient'"))?.cnt || 0;
      const todayAppts =
        (
          await queryOne(
            "SELECT COUNT(*) AS cnt FROM appointments WHERE appointment_date = ? AND status != 'Cancelled'",
            [today]
          )
        )?.cnt || 0;
      const waitingQueue =
        (
          await queryOne(
            "SELECT COUNT(*) AS cnt FROM appointments WHERE appointment_date = ? AND status IN ('Booked', 'Checked-In', 'In-Consultation')",
            [today]
          )
        )?.cnt || 0;
      const completedToday =
        (
          await queryOne(
            "SELECT COUNT(*) AS cnt FROM appointments WHERE appointment_date = ? AND status = 'Completed'",
            [today]
          )
        )?.cnt || 0;
      const todayCollection =
        (
          await queryOne(
            "SELECT COALESCE(SUM(total_amount), 0) AS amt FROM invoices WHERE payment_status = 'Paid' AND date(paid_at) = date(?)",
            [today]
          )
        )?.amt || 0;
      const totalPending =
        (
          await queryOne(
            "SELECT COALESCE(SUM(total_amount), 0) AS amt FROM invoices WHERE payment_status IN ('Pending', 'Under Verification', 'Partial')"
          )
        )?.amt || 0;
      const totalRx = (await queryOne('SELECT COUNT(*) AS cnt FROM prescriptions'))?.cnt || 0;
      const totalReports = (await queryOne('SELECT COUNT(*) AS cnt FROM reports'))?.cnt || 0;

      return res.json({
        today,
        clinic,
        stats: {
          totalPatients: Number(totalPatients),
          todayAppts: Number(todayAppts),
          waitingQueue: Number(waitingQueue),
          completedToday: Number(completedToday),
          todayCollection: Number(todayCollection),
          totalPending: Number(totalPending),
          totalRx: Number(totalRx),
          totalReports: Number(totalReports),
        },
      });
    }

    const upcomingAppts =
      (
        await queryOne(
          "SELECT COUNT(*) AS cnt FROM appointments WHERE patient_id = ? AND appointment_date >= ? AND status IN ('Booked', 'Checked-In', 'In-Consultation')",
          [req.user.id, today]
        )
      )?.cnt || 0;
    const totalPrescriptions =
      (await queryOne('SELECT COUNT(*) AS cnt FROM prescriptions WHERE patient_id = ?', [req.user.id]))
        ?.cnt || 0;
    const totalReports =
      (await queryOne('SELECT COUNT(*) AS cnt FROM reports WHERE patient_id = ?', [req.user.id]))
        ?.cnt || 0;
    const pendingBillsAmt =
      (
        await queryOne(
          "SELECT COALESCE(SUM(total_amount), 0) AS amt FROM invoices WHERE patient_id = ? AND payment_status IN ('Pending', 'Under Verification', 'Partial')",
          [req.user.id]
        )
      )?.amt || 0;

    res.json({
      today,
      clinic,
      stats: {
        upcomingAppts: Number(upcomingAppts),
        totalPrescriptions: Number(totalPrescriptions),
        totalReports: Number(totalReports),
        pendingBillsAmt: Number(pendingBillsAmt),
      },
    });
  } catch (err) {
    next(err);
  }
});

app.use('/api/setup', setupRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/clinic', clinicRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/holidays', holidayRoutes);
app.use('/api/prescriptions', prescriptionRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/invoices', invoiceRoutes);

app.use((err, _req, res, _next) => {
  if (err) {
    return res.status(400).json({ error: err.message || 'Request failed' });
  }
  res.status(500).json({ error: 'Internal server error' });
});

const clientDist = path.join(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`Clinic Management Server running on http://localhost:${PORT}`);
});
