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
if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) { console.log('Mailer not set up yet: add the SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY secrets. Skipping.'); process.exit(0); }
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { data: jobs, error } = await sb.from('outbox').select('*').eq('status', 'queued').order('created_at').limit(25);
if (error) { console.error('✖', error.message); process.exit(1); }
if (!jobs.length) { console.log('Nothing to send.'); process.exit(0); }
if (!env.SMTP_USER || !env.SMTP_PASS) { console.error('✖ SMTP_USER and SMTP_PASS are required to send email.'); process.exit(1); }

const { data: settings } = await sb.from('settings').select('*').eq('id', 1).single();
const app = settings?.app_name || 'Perpetual Capital HRMS';
// The company letterhead HR uploaded (if any): its pictures go at the top and bottom of every email.
const { data: lh } = await sb.from('letterheads').select('template').eq('id', 1).maybeSingle(); // no table yet → no letterhead
const letterhead = lh?.template || null;
const mailer = nodemailer.createTransport({ host: 'smtp.office365.com', port: 587, secure: false, requireTLS: true, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS }, tls: { minVersion: 'TLSv1.2' } });
await mailer.verify();
const mark = (id, patch) => sb.from('outbox').update(patch).eq('id', id);

let failed = 0;
for (const job of jobs) {
  const { count } = await sb.from('outbox').update({ status: 'sending' }, { count: 'exact' }).eq('id', job.id).eq('status', 'queued');
  if (!count) continue; // another run took it
  try {
    if (job.kind === 'email') {
      const p = job.payload;
      const attachments = [];
      for (const a of p.attachments || []) {
        const { data, error: e } = await sb.storage.from(a.bucket).download(a.path);
        if (e) throw new Error(`Attachment ${a.filename}: ${e.message}`);
        attachments.push({ filename: a.filename, content: Buffer.from(await data.arrayBuffer()) });
      }
      const branded = p.html ? wrapWithLetterhead(p.html, letterhead) : { html: p.html, attachments: [] };
      await mailer.sendMail({
        from: { name: p.app_name || app, address: env.MAIL_FROM || env.SMTP_USER },
        to: p.to_name ? { name: p.to_name, address: p.to } : p.to,
        replyTo: settings?.hr_email || undefined, subject: p.subject, text: p.text, html: branded.html, attachments: [...attachments, ...branded.attachments],
      });
      console.log(`✓ #${job.id} email to ${p.to}`);
    } else if (job.kind === 'payslips') {
      const p = job.payload;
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
