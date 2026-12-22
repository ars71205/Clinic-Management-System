import nodemailer from 'nodemailer';

export function isSmtpConfigured() {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) return true;
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return true;
  return false;
}

function createTransporter() {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });
  }

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true' || Number(process.env.SMTP_PORT) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

export async function sendClinicEmail({ to, subject, text, html, clinicName, devTag = 'EMAIL', devMeta = '' }) {
  if (!to) return { skipped: true };

  const senderName = clinicName || 'Clinic Management Portal';
  const fromAddress =
    process.env.SMTP_FROM || process.env.GMAIL_USER || process.env.SMTP_USER || 'no-reply@clinic.local';

  if (!isSmtpConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'Email service is not configured on the server. Please set GMAIL_USER & GMAIL_APP_PASSWORD (or SMTP_* variables).'
      );
    }
    console.log(`[DEV ${devTag}] To: ${to} | Subject: ${subject}${devMeta ? ` | ${devMeta}` : ''}`);
    return { deliveredVia: 'dev-console' };
  }

  const transporter = createTransporter();
  await transporter.sendMail({
    from: `"${senderName}" <${fromAddress}>`,
    to,
    subject,
    text,
    html,
  });

  return { deliveredVia: 'smtp' };
}

export async function sendOtpEmail({ to, name, otp, clinicName, purpose }) {
  const isSignup = purpose === 'signup';
  const title = isSignup ? 'Verify Your Email to Complete Sign-Up' : 'Password Reset Verification';
  const subject = isSignup
    ? `${otp} is your email verification OTP — ${clinicName || 'Clinic Portal'}`
    : `${otp} is your password reset OTP — ${clinicName || 'Clinic Portal'}`;
  const devTag = isSignup ? 'SIGNUP OTP' : 'EMAIL OTP';

  return sendClinicEmail({
    to,
    clinicName,
    subject,
    devTag,
    devMeta: `OTP: ${otp}`,
    text: [
      `Hello ${name || 'User'},`,
      '',
      `Your 6-digit OTP for ${title} at ${clinicName || 'Clinic Portal'} is: ${otp}`,
      'This OTP is valid for 10 minutes. Do not share it with anyone.',
    ].join('\n'),
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f766e; margin-top: 0;">${clinicName || 'Clinic Portal'}</h2>
        <p style="color: #334155;">Hello ${name || 'User'},</p>
        <p style="color: #334155;">Use the following 6-digit OTP for <strong>${title}</strong>:</p>
        <div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 8px; padding: 16px; text-align: center; margin: 20px 0;">
          <span style="font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #115e59;">${otp}</span>
        </div>
        <p style="color: #64748b; font-size: 12px;">This OTP expires in 10 minutes. If you did not request this, you can safely ignore this email.</p>
      </div>
    `,
  });
}

export async function sendPasswordResetOtpEmail({ to, name, otp, clinicName }) {
  return sendOtpEmail({ to, name, otp, clinicName, purpose: 'reset' });
}

export async function sendSignupOtpEmail({ to, name, otp, clinicName }) {
  return sendOtpEmail({ to, name, otp, clinicName, purpose: 'signup' });
}

export async function sendBookingConfirmationEmails({ clinic, patient, appointment }) {
  const clinicName = clinic?.clinic_name || 'Clinic Portal';
  const docName = clinic?.doctor_name || 'Doctor';

  if (patient?.email) {
    await sendClinicEmail({
      to: patient.email,
      clinicName,
      subject: `Appointment Confirmed (Token #${appointment.token_number}) — ${clinicName}`,
      devTag: 'BOOKING PATIENT',
      devMeta: `Date: ${appointment.appointment_date} ${appointment.slot_time} Token #${appointment.token_number}`,
      text: [
        `Hello ${patient.name},`,
        '',
        `Your appointment at ${clinicName} is confirmed.`,
        `Doctor: ${docName}`,
        `Date: ${appointment.appointment_date}`,
        `Slot: ${appointment.slot_time}`,
        `Token Number: #${appointment.token_number}`,
        clinic?.address ? `Address: ${clinic.address}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
          <h2 style="color: #0f766e; margin-top: 0;">Appointment Confirmed — ${clinicName}</h2>
          <p style="color: #334155;">Hello ${patient.name},</p>
          <p style="color: #334155;">Your visit with <strong>${docName}</strong> has been booked:</p>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; font-size: 14px; color: #0f172a;">
            <p style="margin: 4px 0;"><strong>Date:</strong> ${appointment.appointment_date}</p>
            <p style="margin: 4px 0;"><strong>Time Slot:</strong> ${appointment.slot_time}</p>
            <p style="margin: 4px 0;"><strong>Token Number:</strong> #${appointment.token_number}</p>
            ${appointment.reason ? `<p style="margin: 4px 0;"><strong>Reason:</strong> ${appointment.reason}</p>` : ''}
            ${clinic?.address ? `<p style="margin: 4px 0;"><strong>Clinic Address:</strong> ${clinic.address}</p>` : ''}
          </div>
        </div>
      `,
    }).catch((err) => console.error('Booking patient email error:', err.message));
  }

  if (clinic?.email) {
    await sendClinicEmail({
      to: clinic.email,
      clinicName,
      subject: `New Appointment: ${patient?.name} (${appointment.appointment_date} • ${appointment.slot_time})`,
      devTag: 'BOOKING DOCTOR',
      devMeta: `Patient: ${patient?.name} Token #${appointment.token_number}`,
      text: [
        `Hello ${docName},`,
        '',
        `A new appointment has been booked at ${clinicName}:`,
        `Patient: ${patient?.name} (${patient?.uhid || ''})`,
        `Date: ${appointment.appointment_date}`,
        `Slot: ${appointment.slot_time} (Token #${appointment.token_number})`,
        `Type: ${appointment.visit_type}`,
        appointment.reason ? `Reason: ${appointment.reason}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
          <h2 style="color: #0f766e; margin-top: 0;">New Appointment Booked</h2>
          <p style="color: #334155;">Hello ${docName},</p>
          <div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 8px; padding: 14px; font-size: 14px; color: #0f172a;">
            <p style="margin: 4px 0;"><strong>Patient:</strong> ${patient?.name} (${patient?.uhid || '—'})</p>
            <p style="margin: 4px 0;"><strong>Date & Slot:</strong> ${appointment.appointment_date} • ${appointment.slot_time}</p>
            <p style="margin: 4px 0;"><strong>Token:</strong> #${appointment.token_number} (${appointment.visit_type})</p>
            ${appointment.reason ? `<p style="margin: 4px 0;"><strong>Reason:</strong> ${appointment.reason}</p>` : ''}
          </div>
        </div>
      `,
    }).catch((err) => console.error('Booking doctor email error:', err.message));
  }
}

export async function sendPatientAppointmentReminderEmail({ clinic, appointment }) {
  const clinicName = clinic?.clinic_name || 'Clinic Portal';
  const docName = clinic?.doctor_name || 'Doctor';

  return sendClinicEmail({
    to: appointment.patient_email,
    clinicName,
    subject: `Appointment Reminder: ${appointment.appointment_date} at ${appointment.slot_time} — ${clinicName}`,
    devTag: 'REMINDER PATIENT',
    devMeta: `Date: ${appointment.appointment_date} ${appointment.slot_time}`,
    text: [
      `Hello ${appointment.patient_name},`,
      '',
      `This is a reminder for your upcoming appointment at ${clinicName}:`,
      `Doctor: ${docName}`,
      `Date: ${appointment.appointment_date}`,
      `Slot: ${appointment.slot_time}`,
      `Token Number: #${appointment.token_number}`,
      clinic?.address ? `Address: ${clinic.address}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f766e; margin-top: 0;">Appointment Reminder</h2>
        <p style="color: #334155;">Hello ${appointment.patient_name},</p>
        <p style="color: #334155;">Reminder for your upcoming clinic visit with <strong>${docName}</strong>:</p>
        <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 14px; font-size: 14px; color: #0f172a;">
          <p style="margin: 4px 0;"><strong>Date:</strong> ${appointment.appointment_date}</p>
          <p style="margin: 4px 0;"><strong>Time Slot:</strong> ${appointment.slot_time}</p>
          <p style="margin: 4px 0;"><strong>Token Number:</strong> #${appointment.token_number}</p>
          ${clinic?.address ? `<p style="margin: 4px 0;"><strong>Address:</strong> ${clinic.address}</p>` : ''}
        </div>
      </div>
    `,
  });
}

export async function sendDoctorScheduleReminderEmail({ clinic, dateStr, appointments }) {
  const clinicName = clinic?.clinic_name || 'Clinic Portal';
  const docName = clinic?.doctor_name || 'Doctor';

  const lines = appointments.map(
    (a) => `#${a.token_number} | ${a.slot_time} | ${a.patient_name} (${a.visit_type}) ${a.reason ? `- ${a.reason}` : ''}`
  );

  const rowsHtml = appointments
    .map(
      (a) => `
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">#${a.token_number}</td>
        <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${a.slot_time}</td>
        <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;"><strong>${a.patient_name}</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${a.reason || a.visit_type}</td>
      </tr>`
    )
    .join('');

  return sendClinicEmail({
    to: clinic.email,
    clinicName,
    subject: `OPD Schedule Reminder (${dateStr}): ${appointments.length} Appointment(s) — ${clinicName}`,
    devTag: 'REMINDER DOCTOR',
    devMeta: `Date: ${dateStr} Count: ${appointments.length}`,
    text: [`Hello ${docName},`, '', `Upcoming OPD schedule for ${dateStr}:`, ...lines].join('\n'),
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f766e; margin-top: 0;">OPD Schedule Reminder — ${dateStr}</h2>
        <p style="color: #334155;">Hello ${docName}, you have <strong>${appointments.length}</strong> active appointment(s) scheduled for <strong>${dateStr}</strong>:</p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px; text-align: left;">
          <thead>
            <tr style="background: #f1f5f9;">
              <th style="padding: 8px;">Token</th>
              <th style="padding: 8px;">Slot</th>
              <th style="padding: 8px;">Patient</th>
              <th style="padding: 8px;">Reason / Type</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `,
  });
}

export async function sendUpiVerificationAlertToDoctor({ clinic, patientName, invoice }) {
  if (!clinic?.email) return { skipped: true };
  const clinicName = clinic?.clinic_name || 'Clinic Portal';
  const docName = clinic?.doctor_name || 'Doctor';

  return sendClinicEmail({
    to: clinic.email,
    clinicName,
    subject: `Verify UPI Payment: ${invoice.invoice_no} (₹${invoice.total_amount}) — ${patientName}`,
    devTag: 'UPI VERIFY ALERT',
    devMeta: `Invoice: ${invoice.invoice_no} UTR: ${invoice.upi_ref}`,
    text: [
      `Hello ${docName},`,
      '',
      `${patientName} submitted a UPI payment for verification:`,
      `Invoice: ${invoice.invoice_no}`,
      `Amount: INR ${invoice.total_amount}`,
      `UPI / UTR Reference: ${invoice.upi_ref}`,
      '',
      'Please verify this UTR in your UPI app and approve or reject it in the Billing tab.',
    ].join('\n'),
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
        <h2 style="color: #0f766e; margin-top: 0;">UPI Payment Awaiting Verification</h2>
        <p style="color: #334155;">Hello ${docName}, <strong>${patientName}</strong> submitted a UPI reference for verification:</p>
        <div style="background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 8px; padding: 14px; font-size: 14px; color: #0f172a;">
          <p style="margin: 4px 0;"><strong>Invoice:</strong> ${invoice.invoice_no}</p>
          <p style="margin: 4px 0;"><strong>Amount:</strong> ₹${invoice.total_amount}</p>
          <p style="margin: 4px 0;"><strong>Submitted UTR:</strong> <code>${invoice.upi_ref}</code></p>
        </div>
        <p style="color: #64748b; font-size: 12px; margin-top: 12px;">Check your UPI app / bank statement and approve or reject this payment in Doctor Portal → Billing.</p>
      </div>
    `,
  });
}
