// Emails a submitted inspection's PDF report to the company email set in Team access.
// Secrets needed: RESEND_API_KEY. Optional: REPORT_FROM (e.g. "Site Inspection <reports@designwerkz.in>"
// once your domain is verified in Resend).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function secretKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    if (keys.default) return keys.default;
  } catch (_) { /* fall back to the legacy key */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, secretKey(), { auth: { persistSession: false } });

    // Who is calling, and are they on the team?
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: { user } } = await admin.auth.getUser(token);
    const email = (user?.email ?? '').toLowerCase();
    if (!email) return json({ error: 'Please sign in again.' }, 401);
    const domain = email.split('@')[1] ?? '';
    const [{ data: e }, { data: d }] = await Promise.all([
      admin.from('allowed_emails').select('email').eq('email', email).maybeSingle(),
      admin.from('allowed_domains').select('domain').eq('domain', domain).maybeSingle(),
    ]);
    if (!e && !d) return json({ error: 'You are not on the team list.' }, 403);

    const { id, path } = await req.json();
    if (typeof id !== 'string' || typeof path !== 'string' || !path.startsWith(id + '/') || !path.endsWith('.pdf')) {
      return json({ error: 'Bad request' }, 400);
    }

    const { data: setting } = await admin.from('app_settings').select('value').eq('key', 'company_email').maybeSingle();
    const to = (setting?.value ?? '').split(',').map((s: string) => s.trim()).filter(Boolean);
    if (!to.length) return json({ error: 'No company email is set in Team access.' }, 400);

    const { data: row } = await admin.from('inspections').select('data').eq('id', id).maybeSingle();
    if (!row) return json({ error: 'Inspection not found.' }, 404);
    const r = row.data as Record<string, string>;

    const { data: file, error: dlErr } = await admin.storage.from('photos').download(path);
    if (dlErr || !file) return json({ error: 'Could not read the PDF.' }, 500);
    const pdf = encodeBase64(new Uint8Array(await file.arrayBuffer()));

    const date = new Date(Number(r.createdAt)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    const subject = `Inspection report: ${r.site || 'Project'}${r.ref ? ' – ' + r.ref : ''} (Receipt ${r.receipt || '-'}, ${date})`;
    const text = [
      'A site inspection was submitted.', '',
      `Company: ${r.client || '-'}`, `Project: ${r.site || '-'}`, `Area of inspection: ${r.ref || '-'}`,
      `Date: ${date}`, `Receipt No: ${r.receipt || '-'}`, `Inspected by: ${r.by || email}`, '',
      'The full report is attached as a PDF.',
    ].join('\n');
    const filename = path.split('/').pop()!.replace(/^report-\d+-/, '');

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: Deno.env.get('REPORT_FROM') || 'Site Inspection <onboarding@resend.dev>',
        to, reply_to: email, subject, text,
        attachments: [{ filename, content: pdf }],
      }),
    });
    if (!res.ok) return json({ error: 'Email service: ' + (await res.text()).slice(0, 300) }, 502);
    return json({ ok: true, to });
  } catch (err) {
    return json({ error: String(err?.message ?? err) }, 500);
  }
});
