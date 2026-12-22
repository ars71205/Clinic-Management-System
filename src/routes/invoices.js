import express from 'express';
import { queryAll, queryOne, runSql, withTransaction } from '../db.js';
import { requireAuth, requireDoctor } from '../auth.js';
import { generateNextCode } from '../utils.js';
import { sendUpiVerificationAlertToDoctor } from '../mailer.js';

const router = express.Router();

function buildUpiUri(clinic, invoice) {
  if (!clinic?.upi_id) return null;
  const pa = encodeURIComponent(clinic.upi_id.trim());
  const pn = encodeURIComponent((clinic.upi_name || clinic.clinic_name || 'Clinic').trim());
  const am = Number(invoice.total_amount || 0).toFixed(2);
  const tn = encodeURIComponent(`Bill ${invoice.invoice_no}`);
  return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

async function hydrateInvoices(rows) {
  const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
  const result = [];
  for (const inv of rows) {
    const items = await queryAll('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC', [
      inv.id,
    ]);
    result.push({
      ...inv,
      items,
      upi_uri: buildUpiUri(clinic, inv),
      upi_id: clinic?.upi_id || '',
    });
  }
  return result;
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { patient_id, payment_status, search } = req.query;

    let sql = `
      SELECT i.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
             u.address AS patient_address
      FROM invoices i
      JOIN users u ON u.id = i.patient_id
      WHERE 1=1
    `;
    const params = [];

    if (req.user.role === 'patient') {
      sql += ' AND i.patient_id = ?';
      params.push(req.user.id);
    } else if (patient_id) {
      sql += ' AND i.patient_id = ?';
      params.push(Number(patient_id));
    }

    if (payment_status && payment_status !== 'All') {
      sql += ' AND i.payment_status = ?';
      params.push(String(payment_status));
    }

    sql += ' ORDER BY i.created_at DESC, i.id DESC';
    let rows = await queryAll(sql, params);

    if (search) {
      const q = String(search).trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.invoice_no && r.invoice_no.toLowerCase().includes(q)) ||
          (r.patient_name && r.patient_name.toLowerCase().includes(q)) ||
          (r.patient_uhid && r.patient_uhid.toLowerCase().includes(q)) ||
          (r.upi_ref && r.upi_ref.toLowerCase().includes(q))
      );
    }

    const invoices = await hydrateInvoices(rows);
    const summary = invoices.reduce(
      (acc, inv) => {
        const amt = Number(inv.total_amount || 0);
        acc.total += amt;
        if (inv.payment_status === 'Paid') acc.paid += amt;
        else if (inv.payment_status === 'Under Verification') acc.under_verification += amt;
        else acc.pending += amt;
        return acc;
      },
      { total: 0, paid: 0, under_verification: 0, pending: 0 }
    );

    res.json({ invoices, summary });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, requireDoctor, async (req, res, next) => {
  try {
    const {
      patient_id,
      appointment_id,
      items,
      discount = 0,
      tax_percent = 0,
      payment_status = 'Pending',
      payment_method,
      upi_ref,
      notes,
    } = req.body || {};

    if (!patient_id) return res.status(400).json({ error: 'Patient is required.' });
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Add at least one billing line item.' });
    }

    const patient = await queryOne("SELECT id FROM users WHERE id = ? AND role = 'patient'", [
      Number(patient_id),
    ]);
    if (!patient) return res.status(404).json({ error: 'Patient not found.' });

    const cleanItems = items
      .filter((it) => it.description && String(it.description).trim())
      .map((it) => {
        const qty = Math.max(1, Number(it.quantity) || 1);
        const unit = Math.max(0, Number(it.unit_price) || 0);
        return {
          description: String(it.description).trim(),
          quantity: qty,
          unit_price: unit,
          amount: Math.round(qty * unit * 100) / 100,
        };
      });

    if (cleanItems.length === 0) {
      return res.status(400).json({ error: 'Valid billing item description is required.' });
    }

    const subtotal = cleanItems.reduce((s, it) => s + it.amount, 0);
    const cleanDiscount = Math.min(subtotal, Math.max(0, Number(discount) || 0));
    const taxable = Math.max(0, subtotal - cleanDiscount);
    const cleanTaxPct = Math.max(0, Number(tax_percent) || 0);
    const taxAmount = Math.round(((taxable * cleanTaxPct) / 100) * 100) / 100;
    const totalAmount = Math.round((taxable + taxAmount) * 100) / 100;

    const invoiceNo = await generateNextCode('invoices', 'invoice_no', 'INV');
    const paidAtSql = payment_status === 'Paid' ? "datetime('now', 'localtime')" : 'NULL';

    const invId = await withTransaction(async () => {
      const result = await runSql(
        `INSERT INTO invoices (
          invoice_no, patient_id, appointment_id, subtotal, discount, tax_percent, tax_amount,
          total_amount, payment_status, payment_method, upi_ref, notes, paid_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${paidAtSql})`,
        [
          invoiceNo,
          Number(patient_id),
          appointment_id ? Number(appointment_id) : null,
          subtotal,
          cleanDiscount,
          cleanTaxPct,
          taxAmount,
          totalAmount,
          payment_status,
          payment_method || null,
          upi_ref ? String(upi_ref).trim() : null,
          notes ? String(notes).trim() : null,
        ],
        { skipPersist: true }
      );

      for (const item of cleanItems) {
        await runSql(
          'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)',
          [result.lastInsertRowid, item.description, item.quantity, item.unit_price, item.amount],
          { skipPersist: true }
        );
      }

      return result.lastInsertRowid;
    });

    const created = await queryOne(
      `SELECT i.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
              u.address AS patient_address
       FROM invoices i JOIN users u ON u.id = i.patient_id WHERE i.id = ?`,
      [invId]
    );

    const hydrated = await hydrateInvoices([created]);
    res.status(201).json({ invoice: hydrated[0] });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/pay', requireAuth, async (req, res, next) => {
  try {
    const invId = Number(req.params.id);
    const existing = await queryOne('SELECT * FROM invoices WHERE id = ?', [invId]);
    if (!existing) return res.status(404).json({ error: 'Invoice not found.' });

    if (req.user.role === 'patient' && existing.patient_id !== req.user.id) {
      return res.status(403).json({ error: 'Access denied.' });
    }

    const { payment_status, payment_method, upi_ref, clear_upi_ref, rejection_note } = req.body || {};

    if (req.user.role === 'patient') {
      if (existing.payment_status === 'Paid') {
        return res.status(400).json({ error: 'This invoice is already verified and paid.' });
      }
      const cleanRef = upi_ref ? String(upi_ref).replace(/\s+/g, '') : '';
      if (!/^[A-Za-z0-9]{8,24}$/.test(cleanRef)) {
        return res.status(400).json({
          error:
            'Please enter a valid UPI Transaction / UTR Reference ID (8 to 24 letters/digits, e.g. 12-digit UTR).',
        });
      }
      await runSql(
        `UPDATE invoices SET
          payment_status = 'Under Verification',
          payment_method = 'UPI',
          upi_ref = ?,
          paid_at = NULL
        WHERE id = ?`,
        [cleanRef, invId]
      );

      const updated = await queryOne(
        `SELECT i.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
                u.address AS patient_address
         FROM invoices i JOIN users u ON u.id = i.patient_id WHERE i.id = ?`,
        [invId]
      );
      const clinic = await queryOne('SELECT * FROM clinic_settings WHERE id = 1');
      sendUpiVerificationAlertToDoctor({
        clinic,
        patientName: updated.patient_name,
        invoice: updated,
      }).catch(() => {});

      const hydrated = await hydrateInvoices([updated]);
      return res.json({ invoice: hydrated[0] });
    }

    const nextStatus = payment_status || 'Paid';
    if (!['Paid', 'Pending', 'Under Verification', 'Partial'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Invalid payment status.' });
    }

    const nextUpiRef = clear_upi_ref
      ? null
      : upi_ref !== undefined
      ? upi_ref
      : existing.upi_ref;
    const nextNotes = rejection_note
      ? [existing.notes, `Rejected UTR: ${rejection_note}`].filter(Boolean).join(' • ')
      : existing.notes;

    await runSql(
      `UPDATE invoices SET
        payment_status = ?,
        payment_method = ?,
        upi_ref = ?,
        notes = ?,
        paid_at = CASE WHEN ? = 'Paid' THEN datetime('now', 'localtime') ELSE NULL END
      WHERE id = ?`,
      [
        nextStatus,
        nextStatus === 'Pending' ? null : payment_method || existing.payment_method || 'Cash',
        nextUpiRef,
        nextNotes,
        nextStatus,
        invId,
      ]
    );

    const updated = await queryOne(
      `SELECT i.*, u.name AS patient_name, u.uhid AS patient_uhid, u.phone AS patient_phone,
              u.address AS patient_address
       FROM invoices i JOIN users u ON u.id = i.patient_id WHERE i.id = ?`,
      [invId]
    );
    const hydrated = await hydrateInvoices([updated]);
    res.json({ invoice: hydrated[0] });
  } catch (err) {
    next(err);
  }
});

export default router;
