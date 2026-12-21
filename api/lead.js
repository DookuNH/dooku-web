// Landing /diagnostico → guarda el avance del lead en Supabase (tabla crm_leads_landing del CRM, migración
// dooku-crm/supabase/migrations/2026-12-21_leads_landing.sql) y, si califica,
// envía el evento LeadCalificado a la API de conversiones de Meta.
//
// Variables de entorno (Vercel → dooku-web → Settings → Environment Variables):
//   SUPABASE_URL           https://xxxx.supabase.co
//   SUPABASE_SERVICE_KEY   service_role key del proyecto (nunca en el front)
//   META_PIXEL_ID          1575748657450088
//   META_CAPI_TOKEN        token de la API de conversiones (Events Manager → Configuración)
//   META_TEST_EVENT_CODE   opcional, para probar en "Eventos de prueba"
// Si falta alguna, esa parte simplemente no se ejecuta.

const crypto = require('crypto');

const P1 = ['si', 'no'];
const P2 = ['sin_mercadolider', 'mercadolider', 'gold', 'platinum'];
const P3 = ['menos_6m', '6m_20m', '20m_60m', 'mas_60m'];
const P4 = ['20k_45k', '45k_80k', 'mas_80k'];
const P5 = ['10_50', '50_200', 'mas_200'];
const PASOS = ['intro', 'p1', 'p2', 'p3', 'p4', 'p5'];
const NIVEL = { mas_60m: 'A+', '20m_60m': 'A', '6m_20m': 'B' };
const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid'];

const str = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const pick = (v, list) => (list.includes(v) ? v : undefined);

// El nivel se calcula acá, no se confía en el navegador
function nivelDe(p1, p3) {
  if (p1 === 'no') return 'no_calificado';
  if (p1 === 'si' && p3) return NIVEL[p3] || 'no_calificado';
  return undefined; // todavía no terminó
}

async function guardarSupabase(row) {
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return 'skip';
  const r = await fetch(`${SUPABASE_URL}/rest/v1/crm_leads_landing?on_conflict=session_id`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(row),
  });
  if (!r.ok) console.error('supabase', r.status, await r.text());
  return r.status;
}

async function enviarCapi({ sid, nivel, p2, p3, p4, p5, url, ip, ua, fbp, fbc }) {
  const { META_PIXEL_ID, META_CAPI_TOKEN, META_TEST_EVENT_CODE } = process.env;
  if (!META_PIXEL_ID || !META_CAPI_TOKEN) return 'skip';
  const payload = {
    data: [{
      event_name: 'LeadCalificado',
      event_time: Math.floor(Date.now() / 1000),
      event_id: 'lc-' + sid, // igual que en el Pixel → deduplicación
      action_source: 'website',
      event_source_url: url,
      user_data: {
        client_ip_address: ip,
        client_user_agent: ua,
        fbp, fbc,
        external_id: crypto.createHash('sha256').update(sid).digest('hex'),
      },
      custom_data: { nivel, reputacion: p2, facturacion: p3, ticket: p4, skus: p5 },
    }],
  };
  if (META_TEST_EVENT_CODE) payload.test_event_code = META_TEST_EVENT_CODE;
  const r = await fetch(`https://graph.facebook.com/v21.0/${META_PIXEL_ID}/events?access_token=${encodeURIComponent(META_CAPI_TOKEN)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) console.error('capi', r.status, await r.text());
  return r.status;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }

  const sid = str(b.session_id, 64);
  if (!sid || !/^[\w-]{8,64}$/.test(sid)) return res.status(400).json({ ok: false });

  const p1 = pick(b.p1, P1), p2 = pick(b.p2, P2), p3 = pick(b.p3, P3), p4 = pick(b.p4, P4), p5 = pick(b.p5, P5);
  const nivel = nivelDe(p1, p3);
  const ip = str((req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0], 64);
  const ua = str(req.headers['user-agent'], 400);

  // Solo se mandan las columnas que llegan: el upsert no pisa lo ya guardado
  const row = { session_id: sid, updated_at: new Date().toISOString() };
  const set = (k, v) => { if (v !== undefined) row[k] = v; };
  set('p1_cuenta', p1); set('p2_reputacion', p2); set('p3_facturacion', p3); set('p4_ticket', p4); set('p5_skus', p5); set('nivel', nivel);
  set('ultimo_paso', pick(b.paso, PASOS) || (b.resultado || b.click_whatsapp || b.click_web ? 'resultado' : undefined));
  if (b.click_whatsapp === true) row.click_whatsapp = true;
  if (b.click_web === true) row.click_web = true;
  UTM.forEach((k) => set(k, str(b[k], 200)));
  set('page_url', str(b.page_url, 500));
  set('referrer', str(b.referrer, 500));
  set('user_agent', ua);

  const fbp = str(b.fbp, 120);
  let fbc = str(b.fbc, 300);
  if (!fbc && row.fbclid) fbc = `fb.1.${Date.now()}.${row.fbclid}`;

  const tareas = [guardarSupabase(row)];
  if (b.resultado === 'calificado' && ['A+', 'A', 'B'].includes(nivel)) {
    tareas.push(enviarCapi({ sid, nivel, p2, p3, p4, p5, url: row.page_url, ip, ua, fbp, fbc }));
  }
  const out = await Promise.allSettled(tareas);
  res.status(200).json({ ok: true, nivel: nivel || null, r: out.map((o) => o.value ?? 'err') });
};
