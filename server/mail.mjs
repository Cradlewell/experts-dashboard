// Email through any SMTP mailbox (the same settings as the Cradlewell app), set in .env.local:
//   SMTP_HOST=smtp.hostinger.com  SMTP_PORT=465  SMTP_USER=care@cradlewell.com  SMTP_PASS=…  MAIL_FROM="Cradlewell <care@cradlewell.com>"
// XD_MAIL_TEST=1 (tests only): nothing is sent, mails go to outbox.
// XD_DEV_CODES=1 (your own computer only): emails (Forgot password links) are printed in the terminal when SMTP is not set.
import nodemailer from 'nodemailer';
import { env } from './env.mjs';

export const outbox = [];
const testing = () => env('XD_MAIL_TEST') === '1';
export const mailOn = () => testing() || !!(env('SMTP_HOST') && env('SMTP_USER') && env('SMTP_PASS'));

let transport = null;
export async function sendMail({ to, subject, text }) {
  if (testing()) { outbox.push({ to, subject, text }); return; }
  if (!mailOn()) {
    if (env('XD_DEV_CODES') === '1') { console.log(`[dev] mail to ${to}: ${subject}\n${text}`); return; }
    throw new Error('Email is not set up: add SMTP_HOST, SMTP_USER and SMTP_PASS to .env.local');
  }
  const port = Number(env('SMTP_PORT', '465'));
  transport ??= nodemailer.createTransport({ host: env('SMTP_HOST'), port, secure: port === 465, auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') } });
  await transport.sendMail({ from: env('MAIL_FROM') || env('SMTP_USER'), to, subject, text });
}
