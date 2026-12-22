import bcrypt from 'bcryptjs';
import { queryOne, runSql, withTransaction } from './db.js';
import { getTodayIsoDate, normalizeIndianPhone } from './utils.js';

export async function seedSamplePatients() {
  const patientCount = await queryOne("SELECT COUNT(*) AS cnt FROM users WHERE role = 'patient'");
  if (patientCount && Number(patientCount.cnt) > 0) {
    return;
  }

  const today = getTodayIsoDate();
  const yesterdayDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const year = new Date().getFullYear();

  const sampleReportContent = [
    'DR. LAL DIAGNOSTIC LABS - SAMPLE REPORT',
    '=======================================',
    'Patient: Aarav Verma (Age: 34 / Male)',
    `Date: ${yesterdayDate}`,
    'Test: Complete Blood Count (CBC) & Fasting Blood Sugar',
    '---------------------------------------',
    'Hemoglobin:       14.2 g/dL   (Ref: 13.0 - 17.0)',
    'Total WBC Count:  7,400 /uL   (Ref: 4,000 - 11,000)',
    'Platelet Count:   2.45 Lakh   (Ref: 1.50 - 4.50 Lakh)',
    'Fasting Glucose:  98 mg/dL    (Ref: 70 - 100 mg/dL)',
    '---------------------------------------',
    'Impression: All parameters within normal limits.',
  ].join('\n');
  const sampleReportBuf = Buffer.from(sampleReportContent, 'utf8');

  await withTransaction(async () => {
    const patientHash = bcrypt.hashSync('Patient@123', 10);
    const demoPinHash = bcrypt.hashSync('1234', 10);

    const p1 = await runSql(
      `INSERT INTO users (
        role, uhid, name, phone, email, password_hash, recovery_pin_hash, age, gender, blood_group,
        address, allergies, chronic_conditions, emergency_contact
      ) VALUES ('patient', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `CLN-${year}-0001`,
        'Aarav Verma',
        '9876543210',
        'aarav.verma@example.in',
        patientHash,
        demoPinHash,
        34,
        'Male',
        'B+',
        'Flat 402, DLF Phase 2, Gurugram, Haryana',
        'Sulfa drugs',
        'Mild Seasonal Allergic Rhinitis',
        'Meera Verma (+91 98765 43211)',
      ],
      { skipPersist: true }
    );

    const p2 = await runSql(
      `INSERT INTO users (
        role, uhid, name, phone, email, password_hash, age, gender, blood_group,
        address, allergies, chronic_conditions, emergency_contact
      ) VALUES ('patient', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `CLN-${year}-0002`,
        'Priya Nair',
        '9820112233',
        'priya.nair@example.in',
        patientHash,
        29,
        'Female',
        'O+',
        'B-12, Sushant Lok 1, Gurugram, Haryana',
        'None known',
        'Hypothyroidism (on Thyroxine 50mcg)',
        'Suresh Nair (+91 98201 12234)',
      ],
      { skipPersist: true }
    );

    const p3 = await runSql(
      `INSERT INTO users (
        role, uhid, name, phone, email, password_hash, age, gender, blood_group,
        address, allergies, chronic_conditions, emergency_contact
      ) VALUES ('patient', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `CLN-${year}-0003`,
        'Ramesh Kulkarni',
        '9899001122',
        'ramesh.k@example.in',
        patientHash,
        58,
        'Male',
        'A+',
        'House 22, Sector 15 Part 1, Gurugram, Haryana',
        'Penicillin',
        'Type 2 Diabetes, Essential Hypertension',
        'Sunita Kulkarni (+91 98990 01123)',
      ],
      { skipPersist: true }
    );

    const apptPast = await runSql(
      `INSERT INTO appointments (
        patient_id, appointment_date, slot_time, token_number, visit_type, reason,
        status, vitals_bp, vitals_pulse, vitals_temp, vitals_weight, vitals_spo2, doctor_notes
      ) VALUES (?, ?, ?, ?, ?, ?, 'Completed', ?, ?, ?, ?, ?, ?)`,
      [
        p1.lastInsertRowid,
        yesterdayDate,
        '10:00 AM',
        1,
        'Consultation',
        'Fever, sore throat and body ache for 2 days',
        '122/78',
        '82',
        '100.4',
        '72',
        '98',
        'Acute viral pharyngitis. Hydration and symptomatic relief advised.',
      ],
      { skipPersist: true }
    );

    await runSql(
      `INSERT INTO appointments (
        patient_id, appointment_date, slot_time, token_number, visit_type, reason,
        status, vitals_bp, vitals_pulse, vitals_temp, vitals_weight, vitals_spo2
      ) VALUES (?, ?, ?, ?, ?, ?, 'Checked-In', ?, ?, ?, ?, ?)`,
      [
        p2.lastInsertRowid,
        today,
        '09:45 AM',
        1,
        'Follow-up',
        'Thyroid report review & fatigue check',
        '114/74',
        '76',
        '98.4',
        '59',
        '99',
      ],
      { skipPersist: true }
    );

    await runSql(
      `INSERT INTO appointments (
        patient_id, appointment_date, slot_time, token_number, visit_type, reason, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'Booked')`,
      [
        p3.lastInsertRowid,
        today,
        '10:15 AM',
        2,
        'Follow-up',
        'Monthly BP & Fasting Sugar checkup',
      ],
      { skipPersist: true }
    );

    const rx = await runSql(
      `INSERT INTO prescriptions (
        rx_number, patient_id, appointment_id, diagnosis, symptoms, clinical_notes, advice, follow_up_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `RX-${year}-0001`,
        p1.lastInsertRowid,
        apptPast.lastInsertRowid,
        'Acute Viral Pharyngitis',
        'Fever (100.4°F), mild throat irritation, body ache',
        'Throat mildly congested, chest clear bilaterally.',
        'Warm saline gargles 3 times daily. Drink 2.5-3L lukewarm water. Avoid cold drinks.',
        today,
      ],
      { skipPersist: true }
    );

    await runSql(
      `INSERT INTO prescription_items (
        prescription_id, medicine_name, dosage, frequency, timing, duration_days, instructions
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        rx.lastInsertRowid,
        'Tab. Dolo 650 (Paracetamol)',
        '650 mg',
        '1-0-1',
        'After Food',
        '3 days',
        'Take if fever > 99.5°F or body ache',
      ],
      { skipPersist: true }
    );

    await runSql(
      `INSERT INTO prescription_items (
        prescription_id, medicine_name, dosage, frequency, timing, duration_days, instructions
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        rx.lastInsertRowid,
        'Tab. Montair LC (Montelukast + Levocetirizine)',
        '10mg / 5mg',
        '0-0-1',
        'After Food',
        '5 days',
        'Take at bedtime',
      ],
      { skipPersist: true }
    );

    await runSql(
      `INSERT INTO reports (
        patient_id, appointment_id, title, category, report_date, lab_name,
        summary, file_name, file_data, mime_type, file_size, uploaded_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'doctor')`,
      [
        p1.lastInsertRowid,
        apptPast.lastInsertRowid,
        'Complete Blood Count (CBC) & Fasting Sugar',
        'Blood Test',
        yesterdayDate,
        'Dr. Lal PathLabs, Gurugram',
        'Hb 14.2 g/dL, WBC 7,400/uL, Platelets 2.45 Lakh, FBS 98 mg/dL. Normal.',
        'Aarav-CBC-Report.txt',
        sampleReportBuf.toString('base64'),
        'text/plain',
        sampleReportBuf.length,
      ],
      { skipPersist: true }
    );

    const inv1 = await runSql(
      `INSERT INTO invoices (
        invoice_no, patient_id, appointment_id, subtotal, discount, tax_percent, tax_amount,
        total_amount, payment_status, payment_method, upi_ref, notes, paid_at
      ) VALUES (?, ?, ?, 550, 50, 0, 0, 500, 'Paid', 'UPI', 'UPI43298104412', 'Consultation + Throat Nebulization', datetime('now', 'localtime'))`,
      [`INV-${year}-0001`, p1.lastInsertRowid, apptPast.lastInsertRowid],
      { skipPersist: true }
    );
    await runSql(
      `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)`,
      [inv1.lastInsertRowid, 'Doctor Consultation Fee', 1, 400, 400],
      { skipPersist: true }
    );
    await runSql(
      `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)`,
      [inv1.lastInsertRowid, 'Nebulization & Vitals Check', 1, 150, 150],
      { skipPersist: true }
    );

    const inv2 = await runSql(
      `INSERT INTO invoices (
        invoice_no, patient_id, appointment_id, subtotal, discount, tax_percent, tax_amount,
        total_amount, payment_status, notes
      ) VALUES (?, ?, NULL, 300, 0, 0, 0, 300, 'Pending', 'Follow-up Consultation & Blood Pressure Monitoring')`,
      [`INV-${year}-0002`, p1.lastInsertRowid],
      { skipPersist: true }
    );
    await runSql(
      `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)`,
      [inv2.lastInsertRowid, 'Follow-up Consultation Fee', 1, 300, 300],
      { skipPersist: true }
    );
  });
}

export async function seedInitialData() {
  const existingDoctor = await queryOne("SELECT id FROM users WHERE role = 'doctor'");
  const existingSettings = await queryOne('SELECT id FROM clinic_settings WHERE id = 1');

  if (existingDoctor && existingSettings) {
    return;
  }

  // Case 1: Customer provisioned via environment variables (.env)
  if (process.env.DOCTOR_NAME && process.env.DOCTOR_EMAIL && process.env.DOCTOR_PASSWORD) {
    const cleanEmail = String(process.env.DOCTOR_EMAIL).trim().toLowerCase();
    const cleanPhone = process.env.DOCTOR_PHONE ? normalizeIndianPhone(process.env.DOCTOR_PHONE) : null;
    const clinicName = process.env.CLINIC_NAME || `${process.env.DOCTOR_NAME}'s Clinic`;
    const isDemo = process.env.SEED_DEMO === 'true' ? 1 : 0;

    await withTransaction(async () => {
      if (!existingSettings) {
        await runSql(
          `INSERT INTO clinic_settings (
            id, clinic_name, tagline, doctor_name, doctor_qualifications, specialization, doctor_bio,
            registration_no, phone, email, address, upi_id, upi_name,
            default_consultation_fee, slot_duration_mins,
            morning_start, morning_end, evening_start, evening_end, gst_number, is_demo
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            clinicName,
            process.env.CLINIC_TAGLINE || 'Personalized Care & Consultation',
            process.env.DOCTOR_NAME,
            process.env.DOCTOR_QUALIFICATIONS || 'MBBS',
            process.env.DOCTOR_SPECIALIZATION || 'General Physician',
            process.env.DOCTOR_BIO || '',
            process.env.DOCTOR_REG_NO || '',
            cleanPhone ? `+91 ${cleanPhone}` : '',
            cleanEmail,
            process.env.CLINIC_ADDRESS || '',
            process.env.CLINIC_UPI_ID || '',
            clinicName,
            Number(process.env.CONSULTATION_FEE) || 400,
            Number(process.env.SLOT_DURATION_MINS) || 15,
            process.env.MORNING_START || '09:30',
            process.env.MORNING_END || '13:30',
            process.env.EVENING_START || '17:00',
            process.env.EVENING_END || '20:30',
            process.env.CLINIC_GST_NO || '',
            isDemo,
          ],
          { skipPersist: true }
        );
      }

      if (!existingDoctor) {
        const doctorHash = bcrypt.hashSync(process.env.DOCTOR_PASSWORD, 10);
        await runSql(
          `INSERT INTO users (
            role, uhid, name, phone, email, password_hash, address
          ) VALUES ('doctor', NULL, ?, ?, ?, ?, ?)`,
          [
            process.env.DOCTOR_NAME,
            cleanPhone,
            cleanEmail,
            doctorHash,
            process.env.CLINIC_ADDRESS || null,
          ],
          { skipPersist: true }
        );
      }
    });

    if (process.env.SEED_DEMO === 'true') {
      await seedSamplePatients();
    }
    return;
  }

  // Case 2: Explicit Demo Mode (SEED_DEMO=true)
  if (process.env.SEED_DEMO === 'true') {
    await withTransaction(async () => {
      if (!existingSettings) {
        await runSql(
          `INSERT INTO clinic_settings (
            id, clinic_name, tagline, doctor_name, doctor_qualifications, specialization, doctor_bio,
            registration_no, phone, email, address, upi_id, upi_name,
            default_consultation_fee, slot_duration_mins,
            morning_start, morning_end, evening_start, evening_end, gst_number, is_demo
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            'ArogyaCare Family Clinic',
            'Compassionate Primary & Preventive Care',
            'Dr. Rajesh Sharma',
            'MBBS, MD (General Medicine)',
            'General Physician & Diabetologist',
            '12+ years of clinical experience in primary care, diabetes management, and preventive medicine.',
            'NMC/DL/2016/48291',
            '+91 98100 00001',
            'doctor@arogyacare.in',
            'Shop 14, Ground Floor, Shanti Arcade, Sector 14, Gurugram, Haryana 122001',
            'arogyacare@upi',
            'ArogyaCare Family Clinic',
            400,
            15,
            '09:30',
            '13:30',
            '17:00',
            '20:30',
            '',
          ],
          { skipPersist: true }
        );
      }

      if (!existingDoctor) {
        const doctorHash = bcrypt.hashSync('Doctor@123', 10);
        const demoPinHash = bcrypt.hashSync('1234', 10);
        await runSql(
          `INSERT INTO users (
            role, uhid, name, phone, email, password_hash, recovery_pin_hash, gender, address
          ) VALUES ('doctor', NULL, ?, ?, ?, ?, ?, 'Male', ?)`,
          [
            'Dr. Rajesh Sharma',
            '9810000001',
            'doctor@arogyacare.in',
            doctorHash,
            demoPinHash,
            'Shop 14, Ground Floor, Shanti Arcade, Sector 14, Gurugram, Haryana 122001',
          ],
          { skipPersist: true }
        );
      }
    });
    await seedSamplePatients();
  }
}
