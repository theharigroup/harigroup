// Edge Function "cleaning-mail": sends the lab cleaning e-mails through Gmail SMTP (same sender as portal-notify).
//   { kind: "group",   stage: "evening" | "morning", date: "YYYY-MM-DD" } -> ONE mail to the group address (settings.group_email)
//   { kind: "overdue", ids: [assignment ids] }                              -> a PERSONAL mail to each person who has not signed off
// Called only by the database (public.cl_post, header x-webhook-secret). Deploy with "Verify JWT" OFF.
// Secrets: GMAIL_USER, GMAIL_APP_PASSWORD, WEBHOOK_SECRET   (SUPABASE_URL / SERVICE_ROLE_KEY are automatic)
import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6.9.16';

const SITE = 'https://harigroup.orgchem.iisc.ac.in/';
const PAGE = SITE + 'cleaning.html';
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const LOGO = SITE + 'harigroup_logo.png';
const longDate = (d: string) => new Date(d + 'T00:00:00+05:30').toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const todayIST = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const shell = (title: string, body: string) =>
  '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e2e8f0;padding:24px 12px"><tr><td align="center">' +
  '<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border:1px solid #e2e8f0;font-family:Arial,Helvetica,sans-serif;color:#1e293b">' +
  '<tr><td style="background:#f1f5f9;padding:16px 24px;border-bottom:3px solid #facc15"><img src="' + LOGO + '" alt="Hari Group" height="48" style="display:block;height:48px;width:auto;border:0"></td></tr>' +
  '<tr><td style="padding:24px"><h2 style="color:#263A67;margin:0 0 14px;font-size:20px">' + title + '</h2>' + body + '</td></tr>' +
  '<tr><td style="background:#f1f5f9;padding:14px 24px;color:#64748b;font-size:12px;line-height:1.5">Hari Group, Department of Organic Chemistry, IISc Bangalore<br>This is an automatic message, please do not reply.</td></tr>' +
  '</table></td></tr></table>';
const button = (label: string) => '<p style="margin:18px 0 6px"><a href="' + PAGE + '" style="display:inline-block;background:#263A67;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 20px">' + label + '</a></p>';

type A = { id: string; clean_date: string; lab: string; place_name: string; member_email: string; member_name: string; done_at: string | null };

const labTable = (lab: string, rows: A[]) =>
  '<p style="margin:16px 0 6px"><b style="background:#e7ecf3;color:#263A67;padding:2px 8px">' + esc(lab) + '</b> <b>Lab ' + esc(lab) + '</b></p>' +
  '<table style="border-collapse:collapse;width:100%;font-size:14px"><tr><th align="left" style="background:#f1f5f9;padding:7px 10px;font-size:11px;color:#64748b">PLACE</th><th align="left" style="background:#f1f5f9;padding:7px 10px;font-size:11px;color:#64748b">PERSON</th></tr>' +
  rows.map((r) => '<tr><td style="padding:8px 10px;border-top:1px solid #e2e8f0">' + esc(r.place_name) + '</td><td style="padding:8px 10px;border-top:1px solid #e2e8f0"><b>' + esc(r.member_name) + '</b></td></tr>').join('') +
  '</table>';

// Constant-time comparison of the webhook secret; an unset or empty WEBHOOK_SECRET refuses everything.
const secretOk = (given: string | null) => {
  const want = Deno.env.get('WEBHOOK_SECRET') ?? '';
  if (!want || given === null) return false;
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(want);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
};

Deno.serve(async (req) => {
  if (!secretOk(req.headers.get('x-webhook-secret'))) return new Response('forbidden', { status: 403 });
  const p = await req.json();
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const mailer = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: Deno.env.get('GMAIL_USER'), pass: Deno.env.get('GMAIL_APP_PASSWORD') } });
  const from = '"Hari Group Portal" <' + Deno.env.get('GMAIL_USER') + '>';
  let sent = 0, failed = 0;
  const send = async (to: string, subject: string, html: string) => {
    try { await mailer.sendMail({ from, to, subject, html }); sent++; } catch (e) { failed++; console.error('mail error', to, e); }
  };

  if (p.kind === 'group') {
    const date = String(p.date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return new Response('bad date', { status: 400 });
    const { data: st } = await db.from('cl_settings').select('group_email').eq('id', 1).maybeSingle();
    const to = st?.group_email;
    const { data: rows } = await db.from('cl_assignments').select('*').eq('clean_date', date).order('place_name');
    if (!to || !rows?.length) return new Response('nothing to send');
    const labs = ['E222', 'E224'].map((l) => (rows as A[]).filter((r) => r.lab === l)).map((r, i) => (r.length ? labTable(['E222', 'E224'][i], r) : '')).join('');
    const evening = p.stage === 'evening';
    const subject = evening ? 'Lab cleaning scheduled for tomorrow, ' + longDate(date) : 'Reminder: lab cleaning today, please finish before 12:00 noon';
    const intro = evening
      ? '<p>Dear all,</p><p>Lab cleaning is scheduled for <b>tomorrow, ' + esc(longDate(date)) + '</b>. Please finish your place <b>before 12:00 noon</b>.</p>'
      : '<p>Good morning all,</p><p>This is a reminder that lab cleaning is <b>today</b>. Please clean your place <b>before 12:00 noon</b> and sign off in the portal.</p>';
    await send(to, subject, shell(evening ? 'Lab cleaning tomorrow' : 'Lab cleaning today',
      intro + labs + '<p>When you have finished, open the portal and press <b>&ldquo;I Have Cleaned This Place&rdquo;</b>.</p>' + button('Open Cleaning Portal')));
    return new Response(failed ? 'mail error' : 'sent', { status: failed ? 502 : 200 });
  }

  if (p.kind === 'overdue') {
    const ids: string[] = Array.isArray(p.ids) ? p.ids.map(String) : [];
    if (!ids.length) return new Response('skip');
    const { data: rows } = await db.from('cl_assignments').select('*').in('id', ids).is('done_at', null);
    const byPerson = new Map<string, A[]>();
    for (const r of (rows ?? []) as A[]) byPerson.set(r.member_email, [...(byPerson.get(r.member_email) ?? []), r]);
    for (const [email, list] of byPerson) {
      const name = list[0].member_name;
      const items = list.map((r) => '<li><span style="background:#e7ecf3;color:#263A67;padding:1px 6px;font-weight:bold">' + esc(r.lab) + '</span> <b>' + esc(r.place_name) + '</b> (' + esc(longDate(r.clean_date)) +
        (daysBetween(r.clean_date, todayIST()) > 0 ? ', ' + daysBetween(r.clean_date, todayIST()) + ' day(s) ago' : '') + ')</li>').join('');
      const one = list.length === 1;
      await send(email, 'Overdue: ' + list.map((r) => r.lab + ' ' + r.place_name).join(', ') + ' not marked as cleaned',
        shell('Cleaning not marked yet',
          '<p>Hello ' + esc(name) + ',</p><p>Your cleaning below is <b style="color:#b91c1c">still not marked as cleaned</b>:</p><ul style="line-height:1.8">' + items + '</ul>' +
          '<p>Please clean ' + (one ? 'it' : 'them') + ' and press <b>&ldquo;I Have Cleaned This Place&rdquo;</b> in the portal. You will keep getting this reminder every evening at 6:00 PM and every morning at 8:45 AM until you mark it.</p>' +
          button('Mark As Cleaned') + '<p style="color:#64748b;font-size:12px">Reminders stop as soon as you sign off.</p>'));
    }
    return new Response(failed ? 'mail error' : 'sent ' + sent, { status: failed ? 502 : 200 });
  }
  return new Response('skip');
});
