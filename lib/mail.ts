import nodemailer from 'nodemailer';

export const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.SMTP_PORT) || 465,
  secure: process.env.SMTP_SECURE !== 'false',
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

export interface SendEmailOptions {
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
  attachments?: any[];
}

export async function sendEmail({ to, subject, text, html, replyTo, attachments }: SendEmailOptions) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn('[Mail] Skipping email — SMTP_USER or SMTP_PASS is not configured.');
    return null;
  }

  const mailOptions = {
    from: process.env.SMTP_FROM_EMAIL || `"CastTalk" <${process.env.SMTP_USER}>`,
    to,
    subject,
    text,
    html,
    replyTo,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  };

  return await transporter.sendMail(mailOptions);
}
