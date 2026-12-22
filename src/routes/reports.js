import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { queryAll, queryOne, runSql } from '../db.js';
import { requireAuth } from '../auth.js';
import { getTodayIsoDate } from '../utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UPLOADS_DIR = path.join(__dirname, '..', '..', 'uploads');

// Store uploads in memory so they persist directly in SQLite/Turso (works on ephemeral cloud hosts)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Supported formats: PDF, PNG, JPG, WEBP, TXT (max 5 MB)'));
    }
  },
});

const router = express.Router();

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { patient_id, category, search } = req.query;

    let sql = `
      SELECT r.id, r.patient_id, r.appointment_id, r.title, r.category, r.report_date,
             r.lab_name, r.summary, r.file_name, r.file_path, r.mime_type, r.file_size,
             r.uploaded_by, r.created_at,
             u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone
      FROM reports r
      JOIN users u ON u.id = r.patient_id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'patient') {
      sql += ' AND r.patient_id = ?';
      params.push(req.user.id);
    } else if (patient_id) {
      sql += ' AND r.patient_id = ?';
      params.push(Number(patient_id));
    }

    if (category && category !== 'All') {
      sql += ' AND r.category = ?';
      params.push(String(category));
    }

    sql += ' ORDER BY r.report_date DESC, r.id DESC';
    let rows = await queryAll(sql, params);

    if (search) {
      const q = String(search).trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.title && r.title.toLowerCase().includes(q)) ||
          (r.patient_name && r.patient_name.toLowerCase().includes(q)) ||
          (r.patient_uhid && r.patient_uhid.toLowerCase().includes(q)) ||
          (r.lab_name && r.lab_name.toLowerCase().includes(q))
      );
    }

    res.json({ reports: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, upload.single('file'), async (req, res, next) => {
  try {
    const { patient_id, appointment_id, title, category, report_date, lab_name, summary } =
      req.body || {};

    const targetPatientId =
      req.user.role === 'doctor' ? Number(patient_id) : req.user.id;

    if (!targetPatientId) {
      return res.status(400).json({ error: 'Patient selection is required.' });
    }
    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Report title is required.' });
    }

    const patient = await queryOne("SELECT id FROM users WHERE id = ? AND role = 'patient'", [
      targetPatientId,
    ]);
    if (!patient) {
      return res.status(404).json({ error: 'Patient not found.' });
    }

    const file = req.file;
    const fileDataB64 = file ? file.buffer.toString('base64') : null;
    const fileMarker = file ? file.originalname : null;

    const result = await runSql(
      `INSERT INTO reports (
        patient_id, appointment_id, title, category, report_date, lab_name, summary,
        file_name, file_path, file_data, mime_type, file_size, uploaded_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        targetPatientId,
        appointment_id ? Number(appointment_id) : null,
        String(title).trim(),
        category || 'Lab Test',
        report_date || getTodayIsoDate(),
        lab_name ? String(lab_name).trim() : null,
        summary ? String(summary).trim() : null,
        file ? file.originalname : null,
        fileMarker,
        fileDataB64,
        file ? file.mimetype : null,
        file ? file.size : null,
        req.user.role,
      ]
    );

    const created = await queryOne(
      `SELECT r.id, r.patient_id, r.appointment_id, r.title, r.category, r.report_date,
              r.lab_name, r.summary, r.file_name, r.file_path, r.mime_type, r.file_size,
              r.uploaded_by, r.created_at,
              u.name AS patient_name, u.uhid AS patient_uhid
       FROM reports r JOIN users u ON u.id = r.patient_id WHERE r.id = ?`,
      [result.lastInsertRowid]
    );

    res.status(201).json({ report: created });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/download', requireAuth, async (req, res, next) => {
  try {
    const report = await queryOne('SELECT * FROM reports WHERE id = ?', [Number(req.params.id)]);
    if (!report) return res.status(404).json({ error: 'Report not found.' });
    if (req.user.role === 'patient' && report.patient_id !== req.user.id) {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const filename = report.file_name || 'report';
    const mime = report.mime_type || 'application/octet-stream';
    const disposition = req.query.inline === '1' ? 'inline' : 'attachment';

    if (report.file_data) {
      const buf = Buffer.from(report.file_data, 'base64');
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
      return res.send(buf);
    }

    if (report.file_path) {
      const fullPath = path.join(UPLOADS_DIR, path.basename(report.file_path));
      if (fs.existsSync(fullPath)) {
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
        return res.sendFile(fullPath);
      }
    }

    return res.status(404).json({ error: 'No attachment found for this report.' });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const report = await queryOne('SELECT * FROM reports WHERE id = ?', [Number(req.params.id)]);
    if (!report) return res.status(404).json({ error: 'Report not found.' });

    if (
      req.user.role === 'patient' &&
      (report.patient_id !== req.user.id || report.uploaded_by !== 'patient')
    ) {
      return res.status(403).json({ error: 'You can only delete reports that you uploaded.' });
    }

    if (report.file_path && !report.file_data) {
      const fullPath = path.join(UPLOADS_DIR, path.basename(report.file_path));
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
    }

    await runSql('DELETE FROM reports WHERE id = ?', [report.id]);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

export default router;
