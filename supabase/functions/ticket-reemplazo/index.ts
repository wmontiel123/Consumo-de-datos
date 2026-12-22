// ════════════════════════════════════════════════════════════════
// Edge Function "ticket-reemplazo"
//
// Pedidos de reemplazo de SIM: guarda la solicitud (tabla solicitudes, tipo reemplazo_sim) y abre un
// ticket en Zammad. NO le escribe a la telefonía: el reemplazo se resuelve a mano según el stock.
//
//   {"accion":"pedir","numero","iccid","rc","motivo"}   cualquier usuario activo
//   {"accion":"ticket","id":12}                         admin: crea el ticket si había fallado
//   {"accion":"resolver","id":12,"hecho":true,"nota"}   admin: cierra el pedido y su ticket
//
// Secretos: ZAMMAD_URL, ZAMMAD_TOKEN (ya cargados para solicitud-usuario).
// El grupo y el cliente del ticket se toman del último ticket de activación / desactivación.
// Desplegar CON verificación de JWT.
// ════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const APP_URL      = (Deno.env.get('APP_URL') ?? 'https://gcnoc.inovasi.com.py').replace(/\/$/, '');
const ORIGENES     = [APP_URL, 'http://localhost:8765', 'http://localhost:8766'];
const ZAMMAD_URL   = (Deno.env.get('ZAMMAD_URL') ?? '').replace(/\/$/, '');
const ZAMMAD_TOKEN = Deno.env.get('ZAMMAD_TOKEN') ?? '';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } });

function cors(req: Request): Record<string, string> {
    const origin = req.headers.get('origin') ?? '';
    return {
        'Access-Control-Allow-Origin': ORIGENES.includes(origin) ? origin : APP_URL,
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Vary': 'Origin',
    };
}

const esc = (s: unknown) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const texto = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null;

type Datos = Record<string, string | null>;
type Solicitud = { id: number; usuario: string; estado: string; datos: Datos };

async function zammad(metodo: string, ruta: string, body?: unknown): Promise<Record<string, any>> {
    if (!ZAMMAD_URL || !ZAMMAD_TOKEN) throw new Error('Faltan ZAMMAD_URL / ZAMMAD_TOKEN');
    const r = await fetch(`${ZAMMAD_URL}/api/v1/${ruta}`, {
        method: metodo,
        headers: { 'Authorization': `Token token=${ZAMMAD_TOKEN}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
    });
    const t = await r.text();
    if (!r.ok) throw new Error(`Zammad ${r.status}: ${t.slice(0, 200)}`);
    return t ? JSON.parse(t) : {};
}

// ── Línea del inventario (telefonía y RC salen de la base, no del navegador) ──
async function buscarLinea(numero: string | null, iccid: string | null) {
    const campos = 'numero,iccid,telefonia,rc_codigo';
    if (numero) {
        const { data } = await db.from('lineas').select(campos).eq('numero', numero).limit(1);
        if (data?.[0]) return data[0];
    }
    if (iccid && iccid.length >= 18) {   // con 19 o 20 dígitos: el último es verificador
        const { data } = await db.from('lineas').select(campos).like('iccid', `${iccid.slice(0, 19)}%`).limit(1);
        if (data?.[0]) return data[0];
    }
    return null;
}

// Misma regla que tipo_telefonia() (scripts/tigo_m2m.sql)
function tipoTelefonia(tel: string | null, numero: string | null, iccid: string | null) {
    if (tel?.toLowerCase() !== 'tigo') return tel;
    return numero?.toLowerCase() === 'm2m' || (!numero && iccid?.startsWith('895950404')) ? 'Tigo M2M' : 'Tigo Convencional';
}

// ── Ticket ────────────────────────────────────────────────────────
async function crearTicket(s: Solicitud): Promise<string> {
    const { data: ya } = await db.from('tickets_zammad').select('numero,ticket_id')
        .eq('tipo', 'reemplazo').eq('clave', String(s.id)).limit(1);
    let numero = ya?.[0] ? String(ya[0].numero ?? ya[0].ticket_id) : '';

    if (!numero) {
        const { data: ref } = await db.from('tickets_zammad').select('ticket_id')
            .eq('tipo', 'linea').order('id', { ascending: false }).limit(1);
        if (!ref?.[0]) throw new Error('No hay un ticket anterior del que tomar el grupo');
        const base = await zammad('GET', `tickets/${ref[0].ticket_id}`);

        const d = s.datos;
        const fila = (k: string, v: unknown) =>
            `<tr><td style="padding:2px 12px 2px 0;color:#64748b">${esc(k)}</td><td>${esc(v || '-')}</td></tr>`;
        const t = await zammad('POST', 'tickets', {
            title: `Reemplazo de SIM ${d.numero ?? d.iccid}${d.rc ? ' - ' + d.rc : ''}`,
            group_id: base.group_id, customer_id: base.customer_id,
            article: {
                subject: 'Solicitud de reemplazo de SIM', content_type: 'text/html', type: 'note', internal: false,
                body: `<p><b>Solicitud de reemplazo de SIM</b></p><table>${fila('Número', d.numero)}${fila('ICCID', d.iccid)}`
                    + `${fila('Telefonía', d.telefonia)}${fila('RC', d.rc)}${fila('Motivo', d.motivo)}${fila('Solicitado por', s.usuario)}</table>`
                    + `<p>A la telefonía no se le envió ningún correo: se resuelve según el stock.</p>`
                    + `<p><a href="${esc(APP_URL)}">${esc(APP_URL)}</a> → Activaciones</p>`,
            },
        });
        numero = String(t.number ?? t.id);
        const { error } = await db.from('tickets_zammad')
            .insert({ tipo: 'reemplazo', clave: String(s.id), ticket_id: t.id, numero });
        if (error) console.error('tickets_zammad:', error.message);
    }
    const { error } = await db.from('solicitudes').update({ datos: { ...s.datos, ticket: numero } }).eq('id', s.id);
    if (error) console.error('solicitudes:', error.message);
    return numero;
}

async function cerrarTicket(id: number, html: string) {
    const { data } = await db.from('tickets_zammad').select('id,ticket_id')
        .eq('tipo', 'reemplazo').eq('clave', String(id)).is('cerrado_en', null);
    for (const t of data ?? []) {
        await zammad('PUT', `tickets/${t.ticket_id}`, {
            state: 'closed', article: { subject: 'Reemplazo de SIM', body: html, content_type: 'text/html', type: 'note', internal: true },
        });
        await db.from('tickets_zammad').update({ cerrado_en: new Date().toISOString() }).eq('id', t.id);
    }
}

async function leerPendiente(id: unknown): Promise<Solicitud | null> {
    const { data, error } = await db.from('solicitudes').select('id,usuario,estado,datos')
        .eq('id', Number(id) || 0).eq('tipo', 'reemplazo_sim').eq('estado', 'pendiente').maybeSingle();
    if (error) throw new Error(error.message);
    return data as Solicitud | null;
}

Deno.serve(async (req) => {
    const h = cors(req);
    const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { ...h, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
    if (req.method !== 'POST') return json(405, { error: 'Método no permitido' });

    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return json(401, { error: 'Sin sesión' });
    const { data: perfil } = await db.from('usuarios_app').select('usuario,rol,activo').eq('auth_id', u.user.id).maybeSingle();
    if (perfil?.activo !== true) return json(403, { error: 'Usuario sin acceso' });

    let b: Record<string, unknown>;
    try { b = await req.json(); } catch { return json(400, { error: 'Cuerpo inválido' }); }
    if (b?.accion !== 'pedir' && perfil.rol !== 'admin') return json(403, { error: 'Solo un administrador' });

    try {
        switch (b?.accion) {
            case 'pedir': {
                let numero = texto(b.numero, 20);
                if (numero?.toLowerCase() === 'm2m') numero = null;
                const iccid = String(b.iccid ?? '').replace(/\D/g, '').slice(0, 20) || null;
                const motivo = texto(b.motivo, 500);
                if (!numero && !iccid) return json(200, { ok: false, error: 'Falta el número o el ICCID' });
                if (!motivo) return json(200, { ok: false, error: 'Falta el motivo' });

                const l = await buscarLinea(numero, iccid);
                const numLinea = l?.numero ?? numero;
                const datos: Datos = {
                    numero: numLinea?.toLowerCase() === 'm2m' ? null : numLinea,
                    iccid: l?.iccid ?? iccid,
                    telefonia: tipoTelefonia(l?.telefonia ?? null, numLinea, l?.iccid ?? iccid),
                    rc: l?.rc_codigo ?? texto(b.rc, 40), motivo,
                };

                // Un solo pedido pendiente por SIM
                const { data: pend, error: ePend } = await db.from('solicitudes').select('id,datos')
                    .eq('tipo', 'reemplazo_sim').eq('estado', 'pendiente');
                if (ePend) throw new Error(ePend.message);
                const rep = pend?.find(p => (datos.iccid && p.datos?.iccid === datos.iccid) || (datos.numero && p.datos?.numero === datos.numero));
                if (rep) return json(200, { ok: false, error: `Ya hay un reemplazo pendiente para esa SIM${rep.datos?.ticket ? ` (ticket ${rep.datos.ticket})` : ''}` });

                const { data: s, error } = await db.from('solicitudes')
                    .insert({ tipo: 'reemplazo_sim', datos, usuario: perfil.usuario }).select('id,usuario,estado,datos').single();
                if (error) throw new Error(error.message);
                let ticket: string | null = null;
                try { ticket = await crearTicket(s as Solicitud); }
                catch (e) { console.error('ticket', s.id, (e as Error).message); }   // la solicitud queda guardada igual
                return json(200, { ok: true, id: s.id, ticket });
            }
            case 'ticket': {
                const s = await leerPendiente(b.id);
                if (!s) return json(200, { ok: false, error: 'La solicitud ya no está pendiente' });
                return json(200, { ok: true, ticket: await crearTicket(s) });
            }
            case 'resolver': {
                const s = await leerPendiente(b.id);
                if (!s) return json(200, { ok: false, error: 'La solicitud ya no está pendiente' });
                const hecho = b.hecho === true, nota = texto(b.nota, 500);
                const { error } = await db.from('solicitudes').update({
                    estado: hecho ? 'aprobada' : 'rechazada',
                    datos: { ...s.datos, nota, resuelto_por: perfil.usuario, resuelto_en: new Date().toISOString() },
                }).eq('id', s.id).eq('estado', 'pendiente');
                if (error) throw new Error(error.message);
                let aviso: string | null = null;
                try {
                    await cerrarTicket(s.id, `<p>${hecho ? 'Reemplazo hecho' : 'Solicitud rechazada'} por ${esc(perfil.usuario)}.</p>`
                        + (nota ? `<p>${hecho ? 'SIM entregada' : 'Motivo'}: ${esc(nota)}</p>` : ''));
                } catch (e) { aviso = (e as Error).message; console.error('cerrar', s.id, aviso); }
                return json(200, { ok: true, aviso });
            }
            default: return json(400, { error: 'Acción desconocida' });
        }
    } catch (e) {
        console.error('ticket-reemplazo', b?.accion, (e as Error).message);
        return json(200, { ok: false, error: (e as Error).message });
    }
});
