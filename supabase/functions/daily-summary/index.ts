// Emails a summary of submitted inspections for the last 14 days (every two weeks):
// how many came in and how many checklist items were Not OK, grouped by company and site.
// A Supabase cron job calls it every Friday (see daily-summary.sql) and it only sends on
// alternate weeks. Admins can also send it from Menu › Team access › "Send summary now".
// Secrets: RESEND_API_KEY, CRON_SECRET. Optional: REPORT_FROM.
// Deploy with "Verify JWT" turned OFF: the function checks callers itself.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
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

// Same checklist as the website (copied from site/index.html).
const CATS: { k: string; n: string; i: [string, string][] }[] = [
 {k:'fnd',n:'Foundations and excavation',i:[['exc','Excavation depth and dimensions as per drawing'],['strata','Founding strata matches soil report / design assumption'],['dewat','Bottom cleaned and levelled, no water or loose soil'],['pcc','PCC bed: thickness, grade and level'],['ftg','Footing size, depth and reinforcement'],['pile','Pile details: diameter, cut-off level, reinforcement'],['plinth','Plinth beam reinforcement and levels'],['att','Anti-termite treatment'],['wp','Waterproofing / DPC'],['backfill','Backfill placed in layers and compacted']]},
 {k:'rebar',n:'Reinforcement (before concreting)',i:[['dia','Bar diameter and number as per drawing'],['spc','Main bar spacing'],['stir','Stirrup / tie spacing and 135° hooks (IS 13920)'],['lap','Lap length, location and staggering'],['anch','Anchorage / development length at supports'],['cover','Cover blocks and clear cover'],['chair','Chairs and spacer bars'],['dims','Member dimensions (column, beam, slab)'],['cl','Centerlines and grid alignment'],['emb','Embedded items: sleeves, conduits, inserts'],['cond','Bars clean: no loose rust, oil or mud'],['bind','Bars tied firmly with binding wire']]},
 {k:'form',n:'Formwork and shuttering',i:[['align','Alignment and plumb'],['lvl','Levels, soffit and camber'],['props','Props: spacing, bracing, firm base'],['joint','Joints tight, no slurry leakage'],['clean','Clean, release agent applied'],['open','Openings and cut-outs as per drawing'],['access','Safe access and working platform']]},
 {k:'conc',n:'Concreting',i:[['grade','Concrete grade / mix design as specified'],['rmc','RMC challan: grade and batching time'],['slump','Slump test within limits'],['cube','Cube samples taken (sets and ID)'],['place','Placement: drop height, no segregation'],['vib','Compaction with needle vibrator'],['seq','Pour sequence and construction joints'],['finish','Surface finish and top levels'],['weather','Hot / cold weather or rain precautions']]},
 {k:'cure',n:'After concreting and curing',i:[['curing','Curing method and duration'],['strip','Formwork removal timing (IS 456 cl. 11.3)'],['honey','Honeycombing'],['crack','Cracks (plastic / shrinkage)'],['surf','Cold joints and surface defects'],['dimacc','Dimensional accuracy and plumb'],['cuberes','Cube test results (7 / 28 day)']]},
 {k:'mas',n:'Masonry',i:[['plumb','Wall alignment and plumb'],['bond','Bond pattern and joint thickness'],['mortar','Mortar mix as specified'],['units','Brick / block quality and soaking'],['lintel','Lintels: size, bearing, reinforcement'],['bands','Seismic bands: plinth, sill, lintel, roof (IS 4326)'],['ties','Wall ties / dowels to RCC frame'],['gap','Gap between wall top and beam packed'],['mcure','Curing of masonry']]},
 {k:'steel',n:'Structural steel',i:[['sect','Member sizes and sections as per drawing'],['mtc','Mill test certificates for steel'],['weld','Welds: size, length, visual quality'],['bolt','Bolts: grade, number, tightening'],['base','Base plates and anchor bolts'],['grout','Grout under base plates'],['conn','Connections as per drawing'],['brace','Bracing installed'],['paint','Primer / painting, corrosion protection'],['erect','Erection alignment and plumb']]},
 {k:'exist',n:'Existing building condition',i:[['cracks','Cracks: pattern, width, location'],['defl','Deflection / sagging of beams or slabs'],['settle','Settlement or tilt'],['corr','Reinforcement corrosion / exposed bars'],['spall','Spalling of concrete'],['damp','Dampness, seepage and leakage'],['alter','Unauthorised alterations or removed walls'],['load','Added loads: tanks, towers, extra floors'],['ej','Expansion joints'],['drain','Roof and site drainage']]},
 {k:'doc',n:'Documents and site records',i:[['dwg','Latest approved drawings on site'],['reg','Site / inspection register updated'],['mtr','Material test reports (steel, cement, aggregate)'],['ncr','Previous observations closed'],['safety','Site safety: barricading, PPE, scaffolding']]}
];
const CAT = Object.fromEntries(CATS.map((c) => [c.k, c]));

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const IST = 'Asia/Kolkata';
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

type Rec = Record<string, any>;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, secretKey(), { auth: { persistSession: false } });

    // Allowed callers: the cron job (x-cron-secret) or a signed-in admin.
    const cron = Deno.env.get('CRON_SECRET');
    const isCron = !!cron && req.headers.get('x-cron-secret') === cron;
    if (!isCron) {
      const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
      const { data: { user } } = await admin.auth.getUser(token);
      const email = (user?.email ?? '').toLowerCase();
      if (!email) return json({ error: 'Please sign in again.' }, 401);
      const { data: a } = await admin.from('allowed_emails').select('is_admin').eq('email', email).maybeSingle();
      if (!a?.is_admin) return json({ error: 'Only admins can send the summary.' }, 403);
    }

    let body: Rec = {};
    try { body = await req.json(); } catch (_) { /* no body */ }
    const day = /^\d{4}-\d{2}-\d{2}$/.test(body.date ?? '') ? body.date : todayIST();
    const days = Math.min(Math.max(Number(body.days) || 14, 1), 92);
    const to = new Date(new Date(day + 'T00:00:00+05:30').getTime() + 864e5);
    const from = new Date(to.getTime() - days * 864e5);
    // The cron job runs weekly; skip alternate weeks so the email goes every two weeks.
    if (isCron && body.everyOtherWeek && Math.floor(to.getTime() / (7 * 864e5)) % 2 === 1) {
      return json({ ok: true, skipped: 'off week' });
    }

    const { data: settings } = await admin.from('app_settings').select('key,value').in('key', ['summary_emails', 'company_email']);
    const get = (k: string) => (settings ?? []).find((s) => s.key === k)?.value ?? '';
    const recipients = (get('summary_emails') || get('company_email')).split(/[,;\s]+/).map((s: string) => s.trim()).filter(Boolean);
    if (!recipients.length) return json({ error: 'No summary emails are set in Team access.' }, 400);

    const { data: rows, error } = await admin.from('inspections').select('data,created_by_email')
      .gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('created_at');
    if (error) return json({ error: 'Could not read inspections: ' + error.message }, 500);

    const recs = (rows ?? []).map((row) => ({ ...(row.data as Rec), _by: row.created_by_email }));
    const nokOf = (r: Rec) => {
      const out: { cat: string; n: string; note: string }[] = [];
      for (const s of r.sections ?? []) {
        const c = CAT[s.cat]; if (!c) continue;
        for (const [k, n] of c.i) { const it = s.items?.[k] ?? {}; if (it.s === 'nok') out.push({ cat: c.n, n, note: it.n ?? '' }); }
      }
      return out;
    };
    const groups = new Map<string, { co: string; site: string; items: { r: Rec; nok: ReturnType<typeof nokOf> }[] }>();
    for (const r of recs) {
      const co = (r.client ?? '').trim() || 'No company', site = (r.site ?? '').trim() || 'Untitled site';
      const k = co + '\u0000' + site;
      if (!groups.has(k)) groups.set(k, { co, site, items: [] });
      groups.get(k)!.items.push({ r, nok: nokOf(r) });
    }
    const list = [...groups.values()].map((g) => ({ ...g, nok: g.items.reduce((t, x) => t + x.nok.length, 0) }))
      .sort((a, b) => b.nok - a.nok || a.co.localeCompare(b.co) || a.site.localeCompare(b.site));
    const totalNok = list.reduce((t, g) => t + g.nok, 0);

    const dfmt = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: IST });
    const dateLabel = days === 1 ? dfmt(from) : `${dfmt(from)} to ${dfmt(new Date(to.getTime() - 1))}`;
    const time = (r: Rec) => new Date(Number(r.createdAt)).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: IST });
    const title = days === 14 ? 'Fortnightly inspection summary' : 'Inspection summary';
    const subject = `${title}, ${dateLabel}: ${recs.length} report${recs.length === 1 ? '' : 's'}, ${totalNok} Not OK`;

    const th = 'style="text-align:left;padding:6px 8px;border-bottom:2px solid #c4570f;font-size:13px"';
    const td = 'style="padding:6px 8px;border-bottom:1px solid #ddd;font-size:13px;vertical-align:top"';
    const tdBad = 'style="padding:6px 8px;border-bottom:1px solid #ddd;font-size:13px;vertical-align:top;color:#c62828;font-weight:bold"';
    let html = `<div style="font-family:Arial,sans-serif;color:#222;max-width:720px">
      <h2 style="margin:0 0 4px">${title}</h2><p style="margin:0 0 14px;color:#555">${esc(dateLabel)}</p>
      <table style="border-collapse:collapse;margin-bottom:16px"><tr>
        <td style="padding:8px 16px;background:#f3f3f3;text-align:center"><b style="font-size:22px">${recs.length}</b><br>reports</td>
        <td style="padding:8px 16px;background:${totalNok ? '#fde8e6' : '#f3f3f3'};text-align:center"><b style="font-size:22px;color:${totalNok ? '#c62828' : '#222'}">${totalNok}</b><br>Not OK items</td>
        <td style="padding:8px 16px;background:#f3f3f3;text-align:center"><b style="font-size:22px">${list.length}</b><br>sites</td></tr></table>`;
    if (!recs.length) html += '<p>No inspection reports were submitted in this period.</p>';
    else {
      html += `<h3 style="margin:8px 0">Per site</h3><table style="border-collapse:collapse;width:100%"><tr><th ${th}>Company</th><th ${th}>Site</th><th ${th}>Reports</th><th ${th}>Not OK items</th></tr>`
        + list.map((g) => `<tr><td ${td}>${esc(g.co)}</td><td ${td}>${esc(g.site)}</td><td ${td}>${g.items.length}</td><td ${g.nok ? tdBad : td}>${g.nok}</td></tr>`).join('')
        + '</table>';
      html += '<h3 style="margin:18px 0 8px">Details</h3>' + list.map((g) => `<p style="margin:12px 0 4px"><b>${esc(g.site)}</b> <span style="color:#666">(${esc(g.co)})</span></p>`
        + g.items.map(({ r, nok }) => `<div style="margin:0 0 8px 12px;font-size:13px">${esc(time(r))} · ${esc(r.ref || 'Inspection')}${r.receipt ? ' · Receipt ' + esc(r.receipt) : ''} · ${esc(r.by || r._by || '')}`
          + (nok.length ? `<ul style="margin:4px 0;color:#c62828">${nok.map((x) => `<li>${esc(x.n)}${x.note ? ': ' + esc(x.note) : ''} <span style="color:#777">(${esc(x.cat)})</span></li>`).join('')}</ul>` : '<div style="color:#2e7d32">No Not OK items</div>')
          + '</div>').join('')).join('');
    }
    html += '<p style="color:#888;font-size:12px;margin-top:20px">Sent automatically by the Site Inspection app.</p></div>';

    const text = [`${title}, ${dateLabel}`, `${recs.length} reports, ${totalNok} Not OK items, ${list.length} sites`, '',
      ...list.map((g) => `${g.co} › ${g.site}: ${g.items.length} report(s), ${g.nok} Not OK`)].join('\n');

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: Deno.env.get('REPORT_FROM') || 'Site Inspection <onboarding@resend.dev>', to: recipients, subject, html, text }),
    });
    if (!res.ok) return json({ error: 'Email service: ' + (await res.text()).slice(0, 300) }, 502);
    return json({ ok: true, to: recipients, reports: recs.length, notOk: totalNok });
  } catch (err) {
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});
