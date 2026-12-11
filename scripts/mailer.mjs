#!/usr/bin/env node
// Sends the emails the app queues in the `outbox` table, through Microsoft 365 SMTP.
//   kind 'email'    → { to, to_name, subject, text, html, attachments: [{ bucket, path, filename }] }
//   kind 'payslips' → { month, employee_code?, resend? }  (runs scripts/payslips.mjs)
// Runs every 10 minutes from .github/workflows/mailer.yml.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SMTP_USER, SMTP_PASS, MAIL_FROM (optional).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import { wrapWithLetterhead } from '../src/lib/emailLetterhead.js';

const env = process.env;
const run = promisify(execFile);
// Without these settings nothing can be sent. The run still ends normally (so GitHub doesn't email a
// failure every 10 minutes), but it shows a warning, and the app's Email log shows emails waiting.
if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) { console.log('::warning::Emails are NOT being sent: add the SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY secrets (README → Step 4). Skipping.'); process.exit(0); }
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { data: jobs, error } = await sb.from('outbox').select('*').eq('status', 'queued').order('created_at').limit(25);
if (error) { console.error('✖', error.message); process.exit(1); }
if (!jobs.length) { console.log('Nothing to send.'); process.exit(0); }
if (!env.SMTP_USER || !env.SMTP_PASS) { console.error('✖ Emails are NOT being sent: add the SMTP_USER and SMTP_PASS secrets (README → Step 4).'); process.exit(1); }

const { data: settings } = await sb.from('settings').select('*').eq('id', 1).single();
const app = settings?.app_name || 'Perpetual Capital HRMS';
// The company letterhead HR uploaded (if any): its pictures go at the top and bottom of every email.
const { data: lh } = await sb.from('letterheads').select('template').eq('id', 1).maybeSingle(); // no table yet → no letterhead
const letterhead = lh?.template || null;
const mailer = nodemailer.createTransport({ host: 'smtp.office365.com', port: 587, secure: false, requireTLS: true, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS }, tls: { minVersion: 'TLSv1.2' } });
// Sign in to Microsoft 365 first. If it refuses, stop with a plain message and leave every
// email waiting, so they all go out on the first run after the sign-in is fixed.
try { await mailer.verify(); } catch (e) {
  console.log(`::error::Microsoft 365 refused to sign in as ${env.SMTP_USER} (${e.responseCode || e.code || 'error'}). ` +
    'No email was sent; they all stay waiting. Fix: README → Step 6 (turn on Authenticated SMTP for this mailbox, ' +
    'check the password in the SMTP_PASS setting, or ask IT to allow SMTP sign-in if security defaults are on).');
  process.exit(1);
}
const mark = (id, patch) => sb.from('outbox').update(patch).eq('id', id);

// Attachments: only company documents that HR uploaded in Policies can be attached, picked by
// their storage path. Anything else (another bucket, an address proof, a made-up path) is refused,
// so an email can never carry a file it shouldn't. Microsoft 365 refuses very large emails.
const MAX_ATTACH = 20 * 1024 * 1024;
const { data: companyDocs } = await sb.from('company_documents').select('file_path, file_name');
const allowedDocs = new Map((companyDocs || []).map((d) => [d.file_path, d.file_name]));
async function loadAttachments(list) {
  const out = [];
  let total = 0;
  for (const a of list || []) {
    if (a.bucket !== 'company-docs' || !allowedDocs.has(a.path)) throw new Error(`Attachment "${a.filename}" isn't one of the company documents in Policies, so it wasn't sent. Pick the documents again and resend.`);
    const { data, error: e } = await sb.storage.from('company-docs').download(a.path);
    if (e) throw new Error(`Attachment ${a.filename} couldn't be read: ${e.message}. It may have been removed from Policies.`);
    const content = Buffer.from(await data.arrayBuffer());
    total += content.length;
    if (total > MAX_ATTACH) throw new Error('The attachments add up to more than 20 MB, which Microsoft 365 may refuse. Send fewer documents.');
    out.push({ filename: allowedDocs.get(a.path) || a.filename, content });
  }
  return out;
}
// The address must be the employee's own email when the email is for an employee (e.g. on-boarding).
async function checkRecipient(p) {
  if (!p.to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.to)) throw new Error(`"${p.to || ''}" isn't a valid email address.`);
  if (!p.employee_id) return;
  const { data: emp } = await sb.from('employees').select('email').eq('id', p.employee_id).maybeSingle();
  if (!emp) throw new Error('The employee for this email no longer exists.');
  if (String(emp.email).toLowerCase() !== String(p.to).toLowerCase()) throw new Error(`The address ${p.to} isn't this employee's email (${emp.email}) any more. Open the employee and send again.`);
}

let failed = 0;
const done = new Map(); // payslip requests already run in this round, so a person isn't emailed twice
for (const job of jobs) {
  const { count } = await sb.from('outbox').update({ status: 'sending' }, { count: 'exact' }).eq('id', job.id).eq('status', 'queued');
  if (!count) continue; // another run took it
  try {
    if (job.kind === 'email') {
      const p = job.payload;
      await checkRecipient(p);
      const attachments = await loadAttachments(p.attachments);
      const branded = p.html ? wrapWithLetterhead(p.html, letterhead) : { html: p.html, attachments: [] };
      await mailer.sendMail({
        from: { name: p.app_name || app, address: env.MAIL_FROM || env.SMTP_USER },
        to: p.to_name ? { name: p.to_name, address: p.to } : p.to,
        replyTo: settings?.hr_email || undefined, subject: p.subject, text: p.text, html: branded.html, attachments: [...attachments, ...branded.attachments],
      });
      console.log(`✓ #${job.id} email to ${p.to}${attachments.length ? ` with ${attachments.map((a) => a.filename).join(', ')}` : ''}`);
    } else if (job.kind === 'payslips') {
      const p = job.payload;
      // HR may press "Email" more than once before the mailer runs; send each request only once.
      const key = `${p.month}|${p.employee_code || 'all'}`;
      if (done.has(key)) {
        await mark(job.id, { status: 'sent', sent_at: new Date().toISOString(), error: `Same request as #${done.get(key)}, sent once.` });
        console.log(`– #${job.id} payslips ${key}: same as #${done.get(key)}, not sent twice`);
        continue;
      }
      done.set(key, job.id);
      const { stdout } = await run('node', ['scripts/payslips.mjs'], { env: { ...env, MONTH: p.month || '', EMPLOYEE_ID: p.employee_code || '', RESEND: p.resend ? 'true' : '', DRY_RUN: '' }, maxBuffer: 10 * 1024 * 1024 });
      console.log(`✓ #${job.id} payslips ${p.month}${p.employee_code ? ' ' + p.employee_code : ''}\n${stdout.split('\n').slice(-3).join('\n')}`);
    }
    await mark(job.id, { status: 'sent', sent_at: new Date().toISOString(), error: null });
    await new Promise((r) => setTimeout(r, 2500));
  } catch (e) {
    failed++;
    const msg = (e.stderr || e.message || String(e)).toString().slice(-800);
    console.error(`✖ #${job.id} ${job.kind}: ${msg}`);
    await mark(job.id, { status: 'failed', error: msg });
  }
}
if (failed) process.exit(1);
