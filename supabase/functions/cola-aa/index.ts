// ════════════════════════════════════════════════════════════════
// Edge Function "cola-aa"
//
// Agrega en la cola (Work Queue) de Automation Anywhere un ítem por cada solicitud
// de activar / desactivar una línea (tabla solicitudes, tipo activar_linea / desactivar_linea).
// La web la llama apenas el usuario envía la solicitud (después de que solicitud-usuario
// abre el ticket en Zammad, así el ítem lleva el número de ticket).
//
// Cada llamado recorre las solicitudes pendientes que todavía no están en la cola
// (o cuyo envío falló) y las manda: nunca se manda dos veces la misma (tabla cola_aa,
// scripts/cola_aa.sql). Solo procesa solicitudes de los últimos 7 días.
//
// Campos del ítem (todos texto; crear la cola en el Control Room con estos nombres):
//   solicitud_id, accion (ACTIVAR / DESACTIVAR), numero, iccid, telefonia, rc,
//   motivo, solicitante, ticket, fecha
//
// Secretos (Supabase → Edge Functions → Secrets):
//   AA_CR_URL    URL del Control Room, p. ej. https://xxxx.my.automationanywhere.digital
//   AA_USUARIO   usuario del Control Room con permiso sobre la cola
//   AA_API_KEY   API key de ese usuario
//   AA_COLA_ID   ID numérico de la cola
//   APP_URL      (opcional) por defecto https://gcnoc.inovasi.com.py, para CORS
// Desplegar CON verificación de JWT (solo la llama un usuario con sesión).
// ════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const AA_URL       = (Deno.env.get('AA_CR_URL') ?? '').replace(/\/$/, '');
const AA_USUARIO   = Deno.env.get('AA_USUARIO') ?? '';
const AA_API_KEY   = Deno.env.get('AA_API_KEY') ?? '';
const AA_COLA_ID   = (Deno.env.get('AA_COLA_ID') ?? '').trim();
const APP_URL      = (Deno.env.get('APP_URL') ?? 'https://gcnoc.inovasi.com.py').replace(/\/$/, '');
const ORIGENES     = [APP_URL, 'http://localhost:8765', 'http://localhost:8766'];

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

function cors(req: Request): Record<string, string> {
    const origin = req.headers.get('origin') ?? '';
    return {
        'Access-Control-Allow-Origin': ORIGENES.includes(origin) ? origin : APP_URL,
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Vary': 'Origin',
    };
}
const json = (req: Request, status: number, body: unknown) => new Response(JSON.stringify(body), {
    status, headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

const soloDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const claveIccid = (v: unknown) => { const s = soloDigitos(v); return /^89\d{18}$/.test(s) ? s.slice(0, 19) : s; };

// ── Control Room ──────────────────────────────────────────────────
async function tokenAA(): Promise<string> {
    const r = await fetch(`${AA_URL}/v1/authentication`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: AA_USUARIO, apiKey: AA_API_KEY }),
        signal: AbortSignal.timeout(20_000),
    });
    const t = await r.text();
    if (!r.ok) throw new Error(`Login en el Control Room ${r.status}: ${t.slice(0, 200)}`);
    const token = JSON.parse(t).token;
    if (!token) throw new Error('El Control Room no devolvió token');
    return token;
}

async function agregarItem(token: string, campos: Record<string, string>): Promise<string> {
    const r = await fetch(`${AA_URL}/v3/wlm/queues/${encodeURIComponent(AA_COLA_ID)}/workitems`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Authorization': token },
        body: JSON.stringify({ workItems: [{ json: campos }] }),
        signal: AbortSignal.timeout(20_000),
    });
    const t = await r.text();
    if (!r.ok) throw new Error(`Cola ${r.status}: ${t.slice(0, 300)}`);
    const d = t ? JSON.parse(t) : {};
    const item = (d.list ?? d.workItems ?? [])[0] ?? {};
    return String(item.id ?? '');
}

// ── Datos de la solicitud ─────────────────────────────────────────
async function telefoniaDe(numero: string | null, iccid: string | null): Promise<string> {
    for (const [col, val] of [['numero', numero], ['iccid', iccid ? claveIccid(iccid) : null]] as const) {
        if (!val) continue;
        const q = col === 'iccid' ? db.from('lineas').select('telefonia').like('iccid', `${val}%`)
                                  : db.from('lineas').select('telefonia').eq('numero', val);
        const { data } = await q.limit(1);
        if (data?.[0]?.telefonia) return data[0].telefonia;
    }
    return '';
}

async function ticketDe(solicitudId: number): Promise<string> {
    const { data } = await db.from('tickets_zammad').select('numero')
        .eq('tipo', 'linea').eq('clave', String(solicitudId)).order('id', { ascending: false }).limit(1);
    return data?.[0]?.numero ?? '';
}

Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
    if (req.method !== 'POST') return json(req, 405, { error: 'Método no permitido' });

    // Solo usuarios con sesión
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u, error: uErr } = await db.auth.getUser(jwt);
    if (uErr || !u?.user) return json(req, 401, { error: 'Sin sesión' });

    if (!AA_URL || !AA_USUARIO || !AA_API_KEY || !AA_COLA_ID)
        return json(req, 500, { error: 'Faltan los secretos AA_CR_URL / AA_USUARIO / AA_API_KEY / AA_COLA_ID' });

    // Solicitudes pendientes de los últimos 7 días que no están enviadas
    const desde = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const { data: sols, error: sErr } = await db.from('solicitudes')
        .select('id,tipo,usuario,datos,creado_at')
        .in('tipo', ['activar_linea', 'desactivar_linea']).eq('estado', 'pendiente')
        .gte('creado_at', desde).order('id', { ascending: true });
    if (sErr) return json(req, 500, { error: sErr.message });
    const { data: hechas } = await db.from('cola_aa').select('solicitud_id,estado,intentos')
        .in('solicitud_id', (sols ?? []).map(s => s.id));
    const enCola = new Map((hechas ?? []).map(h => [h.solicitud_id, h]));
    const aEnviar = (sols ?? []).filter(s => {
        const h = enCola.get(s.id);
        return !h || (h.estado !== 'enviado' && h.intentos < 5);
    });
    if (!aEnviar.length) return json(req, 200, { enviados: 0 });

    let token = '';
    const resultado: Record<string, unknown>[] = [];
    for (const s of aEnviar) {
        const d = s.datos ?? {};
        const campos: Record<string, string> = {
            solicitud_id: String(s.id),
            accion:       s.tipo === 'activar_linea' ? 'ACTIVAR' : 'DESACTIVAR',
            numero:       String(d.numero ?? ''),
            iccid:        String(d.iccid ?? ''),
            telefonia:    await telefoniaDe(d.numero ?? null, d.iccid ?? null),
            rc:           String(d.rc ?? ''),
            motivo:       String(d.motivo ?? '').slice(0, 500),
            solicitante:  String(s.usuario ?? ''),
            ticket:       await ticketDe(s.id),
            fecha:        String(s.creado_at ?? ''),
        };
        const previo = enCola.get(s.id);
        try {
            if (!token) token = await tokenAA();
            const itemId = await agregarItem(token, campos);
            await db.from('cola_aa').upsert({
                solicitud_id: s.id, estado: 'enviado', workitem_id: itemId || null, ticket: campos.ticket || null,
                datos: campos, error: null, intentos: (previo?.intentos ?? 0) + 1, enviado_en: new Date().toISOString(),
            }, { onConflict: 'solicitud_id' });
            resultado.push({ solicitud: s.id, ok: true, item: itemId });
        } catch (e) {
            const msg = (e as Error).message;
            console.warn(`cola-aa solicitud ${s.id}:`, msg);
            await db.from('cola_aa').upsert({
                solicitud_id: s.id, estado: 'error', datos: campos, ticket: campos.ticket || null,
                error: msg.slice(0, 500), intentos: (previo?.intentos ?? 0) + 1,
            }, { onConflict: 'solicitud_id' });
            resultado.push({ solicitud: s.id, ok: false, error: msg });
            if (/Login en el Control Room/.test(msg)) break;   // sin login no tiene sentido seguir
        }
    }
    return json(req, 200, { enviados: resultado.filter(r => r.ok).length, resultado });
});
