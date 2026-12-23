// ════════════════════════════════════════════════════════════════
// Edge Function "cola-control-room"
//
// Carga en la cola (Workload) del Control Room de Automation Anywhere las líneas M2M aprobadas,
// y guarda la conexión que un admin carga desde la web. La API key nunca se devuelve.
//
//   {"accion":"ver"}                                       conexión guardada (sin la clave)
//   {"accion":"guardar","url","usuario","cola_id","clave"} clave vacía = conservar la actual
//   {"accion":"probar"}                                    inicia sesión y lista las colas
//   {"accion":"item_prueba"}                               carga un ítem ficticio (accion prueba)
//   {"accion":"enviar","solicitud_id":12}                  carga la línea en la cola (una sola vez)
//
// Campos del ítem (todos texto, con los nombres de la cola): solicitud_id, accion (activar / desactivar, en minúscula;
//   prueba = ignorar), numero, iccid, telefonia, rc, motivo, solicitante, ticket, fecha
// solicitud_id lleva el id de gestiones_lineas: es el que el bot devuelve como "id" a bot-lineas.
// No usa secretos propios: la conexión está en la base (scripts/cola_control_room.sql).
// Desplegar CON verificación de JWT.
// ════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const APP_URL  = (Deno.env.get('APP_URL') ?? 'https://gcnoc.inovasi.com.py').replace(/\/$/, '');
const ORIGENES = [APP_URL, 'http://localhost:8765', 'http://localhost:8766'];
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

// ── Control Room ──────────────────────────────────────────────────
type Config = { url: string; usuario: string; cola_id: string | null; clave: string; clave_en: string };

async function leerConfig(): Promise<Config | null> {
    const { data, error } = await db.rpc('leer_configuracion_aa');
    if (error) throw new Error(error.message);
    return data as Config | null;
}

async function pedir(c: Config, paso: string, ruta: string, cuerpo: unknown, token?: string) {
    let r: Response;
    try {
        r = await fetch(c.url + ruta, {
            method: 'POST', redirect: 'error',
            headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Authorization': token } : {}) },
            body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(20_000),
        });
    } catch (e) { throw new Error(`${paso}: sin respuesta del Control Room (${(e as Error).name})`); }
    const t = await r.text();
    let d: Record<string, unknown> = {};
    try { d = t ? JSON.parse(t) : {}; } catch { if (r.ok) throw new Error(`${paso}: la dirección no es la de un Control Room`); }
    return { ok: r.ok, status: r.status, d, detalle: `${paso} (${r.status}): ${String(d.message ?? t).slice(0, 250)}` };
}

async function iniciarSesion(c: Config): Promise<string> {
    const r = await pedir(c, 'Inicio de sesión', '/v2/authentication', { username: c.usuario, apiKey: c.clave, multiLogin: true });
    if (!r.ok) throw new Error(r.detalle);
    if (!r.d.token) throw new Error('Inicio de sesión: el Control Room no devolvió el token');
    return String(r.d.token);
}

// Según la versión del Control Room la API de colas es v4, v3 o v2. Solo se baja de versión si esa
// ruta no existe (404 / 405 / 410), así un ítem no se puede cargar dos veces.
async function pedirCola(c: Config, token: string, paso: string, ruta: string, cuerpo: unknown) {
    let ultimo = '';
    for (const v of ['v4', 'v3', 'v2']) {
        const r = await pedir(c, paso, `/${v}/wlm/queues${ruta}`, cuerpo, token);
        if (r.ok) return r.d;
        ultimo = r.detalle;
        if (![404, 405, 410].includes(r.status)) break;
    }
    throw new Error(ultimo);
}

async function probar() {
    const c = await leerConfig();
    if (!c) return { ok: false, error: 'Todavía no hay una conexión guardada' };
    const token = await iniciarSesion(c);
    let colas: { id: string; nombre: string }[] = [];
    try {
        const d = await pedirCola(c, token, 'Lista de colas', '/list', {});
        colas = ((d.list ?? []) as Record<string, unknown>[]).map(q => ({ id: String(q.id ?? ''), nombre: String(q.name ?? '') }));
    } catch (e) { return { ok: true, colas, aviso: (e as Error).message }; }
    return { ok: true, colas };
}

async function cargarItem(c: Config, campos: Record<string, string>): Promise<string | null> {
    const token = await iniciarSesion(c);
    const d = await pedirCola(c, token, 'Carga en la cola', `/${c.cola_id}/workitems`, { workItems: [{ json: campos }] });
    const item = ((d.list ?? d.workItems ?? []) as Record<string, unknown>[])[0];
    return item?.id ? String(item.id) : null;
}

// Datos ficticios: no corresponde a ninguna solicitud ni línea
async function itemPrueba() {
    const c = await leerConfig();
    if (!c) return { ok: false, error: 'Todavía no hay una conexión guardada' };
    if (!c.cola_id) return { ok: false, error: 'Falta elegir la cola' };
    const item = await cargarItem(c, {
        solicitud_id: '0', accion: 'prueba', numero: 'M2M', iccid: '00000000000000000000',
        telefonia: 'Tigo', rc: 'RC_PRUEBA', motivo: 'Item de prueba, no procesar',
        solicitante: 'prueba', ticket: '0', fecha: new Date().toISOString(),
    });
    return { ok: true, item, cola: c.cola_id };
}

// ── Carga de una gestión ──────────────────────────────────────────
async function enviar(solicitud: number) {
    const { data: g, error } = await db.from('gestiones_lineas').select('*').eq('solicitud_id', solicitud).maybeSingle();
    if (error) throw new Error(error.message);
    if (!g || g.canal !== 'bot') return { ok: false, error: 'La solicitud no está aprobada o no es M2M' };
    if (g.estado === 'hecho') return { ok: true, ya_estaba: true };

    // Se la queda un solo llamado. Se puede volver a cargar si falló, si la carga quedó cortada
    // (10 minutos) o si el bot no informó nada en 24 horas.
    const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const { data: tomada, error: tErr } = await db.from('gestiones_lineas')
        .update({ estado: 'en_proceso', tomado_en: new Date().toISOString(), cargado_en: null, workitem_id: null,
                  resuelto_en: null, mensaje: null, intentos: g.intentos + 1 })
        .eq('id', g.id)
        .or(`estado.in.(pendiente,error),and(estado.eq.en_proceso,cargado_en.is.null,tomado_en.lt.${hace(10)}),`
          + `and(estado.eq.en_proceso,cargado_en.lt.${hace(1440)})`)
        .select('id');
    if (tErr) throw new Error(tErr.message);
    if (!tomada?.length) return { ok: true, ya_estaba: true };

    let cambio: Record<string, unknown>;
    let falla = '';
    try {
        const c = await leerConfig();
        if (!c) throw new Error('Falta cargar la conexión en "Conexión con el bot"');
        if (!c.cola_id) throw new Error('Falta elegir la cola en "Conexión con el bot"');
        if (!g.iccid) throw new Error('La línea no tiene ICCID');
        const t = (v: unknown) => String(v ?? '');
        const item = await cargarItem(c, {
            solicitud_id: t(g.id), accion: t(g.accion).toLowerCase(), numero: 'M2M', iccid: t(g.iccid),
            telefonia: t(g.telefonia), rc: t(g.rc), motivo: t(g.motivo).replace(/["\\\s]+/g, ' ').trim(),
            solicitante: t(g.solicitante), ticket: t(g.ticket), fecha: t(g.creado_en),
        });
        cambio = { cargado_en: new Date().toISOString(), workitem_id: item };
    } catch (e) {
        falla = (e as Error).message.slice(0, 450);
        if (/^Carga en la cola: sin respuesta/.test(falla)) falla += '. Puede haber quedado cargada: revisá la cola antes de reintentar.';
        console.warn(`cola-control-room solicitud ${solicitud}:`, falla);
        cambio = { estado: 'error', mensaje: falla, resuelto_en: new Date().toISOString() };
    }
    const { error: fErr } = await db.from('gestiones_lineas').update(cambio).eq('id', g.id).eq('estado', 'en_proceso');
    if (fErr) console.error(`cola-control-room solicitud ${solicitud}: no se guardó el estado:`, fErr.message);
    return falla ? { ok: false, error: falla } : { ok: true };
}

// ── Guardar la conexión ───────────────────────────────────────────
async function guardar(b: Record<string, unknown>, por: string) {
    const usuario = String(b.usuario ?? '').trim();
    const cola = String(b.cola_id ?? '').trim();
    const clave = String(b.clave ?? '').trim();
    let u: URL;
    try { u = new URL(String(b.url ?? '').trim()); } catch { return { ok: false, error: 'La dirección no es válida' }; }
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.') || /^[\d.]+$/.test(u.hostname))
        return { ok: false, error: 'La dirección tiene que ser la del Control Room y empezar con https://' };
    if (!usuario || usuario.length > 200) return { ok: false, error: 'Falta el usuario' };
    if (cola && !/^\d+$/.test(cola)) return { ok: false, error: 'El ID de la cola tiene que ser un número' };
    if (clave.length > 500) return { ok: false, error: 'La API key es demasiado larga' };
    const { error } = await db.rpc('guardar_configuracion_aa',
        { p_url: u.origin, p_usuario: usuario, p_cola: cola || null, p_clave: clave || null, p_por: por });
    if (error) return { ok: false, error: /FALTA_CLAVE/.test(error.message)
        ? 'Cargá la API key (también hace falta si cambiás la dirección o el usuario)' : error.message };
    return { ok: true };
}

Deno.serve(async (req) => {
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
        status, headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
    if (req.method !== 'POST') return json(405, { error: 'Método no permitido' });

    // Solo administradores activos
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return json(401, { error: 'Sin sesión' });
    const { data: perfil } = await db.from('usuarios_app').select('usuario,rol,activo').eq('auth_id', u.user.id).maybeSingle();
    if (perfil?.rol !== 'admin' || perfil.activo !== true) return json(403, { error: 'Solo un administrador' });

    let b: Record<string, unknown>;
    try { b = await req.json(); } catch { return json(400, { error: 'Cuerpo inválido' }); }
    try {
        switch (b?.accion) {
            case 'ver': {
                const c = await leerConfig();
                return json(200, { ok: true, config: c && { url: c.url, usuario: c.usuario, cola_id: c.cola_id, clave_en: c.clave_en } });
            }
            case 'guardar': return json(200, await guardar(b, perfil.usuario));
            case 'probar':  return json(200, await probar());
            case 'item_prueba': return json(200, await itemPrueba());
            case 'enviar': {
                const s = Number(b.solicitud_id);
                if (!Number.isSafeInteger(s) || s <= 0) return json(400, { error: 'Solicitud inválida' });
                return json(200, await enviar(s));
            }
        }
        return json(400, { error: 'Acción inválida' });
    } catch (e) { return json(200, { ok: false, error: (e as Error).message }); }
});
