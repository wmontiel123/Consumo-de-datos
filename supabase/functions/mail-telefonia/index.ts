// ════════════════════════════════════════════════════════════════
// Edge Function "mail-telefonia"
//
// Manda a la telefonía el correo de reactivación / desactivación de una línea que no es M2M,
// una vez aprobada la solicitud (fila de gestiones_lineas con canal 'mail').
// Los destinatarios salen de la tabla mails_telefonia. Solo la puede llamar un admin.
//
//   {"accion":"enviar","solicitud_id":12}      manda el correo (una sola vez)
//   {"accion":"prueba","telefonia":"Claro"}    manda un ejemplo SOLO a la cuenta que envía (SMTP_USER)
//
// Secretos (ya cargados para solicitud-usuario): SMTP_USER, SMTP_PASS y, opcionales,
//   SMTP_HOST (por defecto smtppro.zoho.com), MAIL_FROM, APP_URL.
// Desplegar CON verificación de JWT.
// ════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import nodemailer from 'npm:nodemailer@6.9.16';

const SMTP_USER = Deno.env.get('SMTP_USER') ?? '';
const SMTP_PASS = Deno.env.get('SMTP_PASS') ?? '';
const SMTP_HOST = Deno.env.get('SMTP_HOST') || 'smtppro.zoho.com';
const MAIL_FROM = Deno.env.get('MAIL_FROM') || SMTP_USER;
const APP_URL   = (Deno.env.get('APP_URL') ?? 'https://gcnoc.inovasi.com.py').replace(/\/$/, '');
const ORIGENES  = [APP_URL, 'http://localhost:8765', 'http://localhost:8766'];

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

type Linea = { accion: string; telefonia: string; numero: string | null; iccid: string | null };

function armarMail(l: Linea) {
    const activar = l.accion === 'ACTIVAR';
    return {
        subject: `${l.telefonia} - ${activar ? 'Reactivación' : 'Desactivación'}`,
        text: [
            'Buen día,', '',
            `Solicitamos la ${activar ? 'reactivación' : 'desactivación'} de la siguiente SIMcard:`, '',
            `* Línea: ${l.numero || '-'}`,
            `* ICCID: ${l.iccid || '-'}`, '',
            'Quedamos atentos a su confirmación.', '',
            'Saludos cordiales,',
        ].join('\n'),
    };
}

async function enviar(to: string[], cc: string[], l: Linea, prefijo = '') {
    if (!SMTP_USER || !SMTP_PASS) throw new Error('Faltan los secretos SMTP_USER / SMTP_PASS');
    const m = armarMail(l);
    const smtp = nodemailer.createTransport({
        host: SMTP_HOST, port: 465, secure: true, auth: { user: SMTP_USER, pass: SMTP_PASS },
        connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 30_000,
    });
    try { await smtp.sendMail({ from: MAIL_FROM, to, cc, subject: prefijo + m.subject, text: m.text }); }
    finally { smtp.close(); }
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
    const { data: perfil } = await db.from('usuarios_app').select('rol,activo').eq('auth_id', u.user.id).maybeSingle();
    if (perfil?.rol !== 'admin' || perfil.activo !== true) return json(403, { error: 'Solo un administrador' });

    let b: Record<string, unknown>;
    try { b = await req.json(); } catch { return json(400, { error: 'Cuerpo inválido' }); }

    if (b?.accion === 'prueba') {
        const telefonia = String(b.telefonia ?? '');
        if (!['Claro', 'Personal', 'Tigo', 'VOX'].includes(telefonia)) return json(400, { error: 'Telefonía inválida' });
        try {
            await enviar([SMTP_USER], [], { accion: 'DESACTIVAR', telefonia, numero: '900000000', iccid: '8959500000000000000' }, '[PRUEBA] ');
            return json(200, { ok: true });
        } catch (e) { return json(200, { ok: false, error: (e as Error).message }); }
    }

    if (b?.accion !== 'enviar') return json(400, { error: 'Acción inválida' });
    const solicitud = Number(b.solicitud_id);
    if (!Number.isSafeInteger(solicitud) || solicitud <= 0) return json(400, { error: 'Solicitud inválida' });

    const { data: g, error: gErr } = await db.from('gestiones_lineas').select('*').eq('solicitud_id', solicitud).maybeSingle();
    if (gErr) return json(500, { error: gErr.message });
    if (!g) return json(404, { error: 'La solicitud no está aprobada' });
    if (g.canal !== 'mail') return json(200, { ok: true, canal: 'bot' });
    if (g.estado === 'hecho') return json(200, { ok: true, canal: 'mail', ya_enviado: true });

    // Se la queda un solo llamado: dos clics no mandan dos correos. Si quedó colgada, se libera a los 10 minutos.
    const vieja = new Date(Date.now() - 10 * 60_000).toISOString();
    const { data: tomada, error: tErr } = await db.from('gestiones_lineas')
        .update({ estado: 'en_proceso', tomado_en: new Date().toISOString(), intentos: g.intentos + 1, mensaje: null })
        .eq('id', g.id).or(`estado.in.(pendiente,error),and(estado.eq.en_proceso,tomado_en.lt.${vieja})`).select('id');
    if (tErr) return json(500, { error: tErr.message });
    if (!tomada?.length) return json(200, { ok: false, canal: 'mail', error: 'El correo ya se está enviando' });

    let estado = 'hecho', mensaje = '';
    try {
        if (!g.telefonia) throw new Error('La línea no tiene telefonía cargada en el inventario');
        if (!g.numero && !g.iccid) throw new Error('La línea no tiene número ni ICCID');
        const { data: c, error } = await db.from('mails_telefonia').select('para,cc').eq('telefonia', g.telefonia).maybeSingle();
        if (error) throw new Error(error.message);
        if (!c?.para?.length) throw new Error(`Falta cargar los correos de ${g.telefonia} en "Mails por telefonía"`);
        await enviar(c.para, c.cc ?? [], g as Linea);
        mensaje = 'Para: ' + c.para.join(', ');
    } catch (e) {
        estado = 'error';
        mensaje = (e as Error).message.slice(0, 500);
        console.warn(`mail-telefonia solicitud ${solicitud}:`, mensaje);
    }
    const { error: fErr } = await db.from('gestiones_lineas')
        .update({ estado, mensaje, resuelto_en: new Date().toISOString() }).eq('id', g.id);
    if (fErr) console.error(`mail-telefonia solicitud ${solicitud}: no se guardó el estado ${estado}:`, fErr.message);
    return json(200, { ok: estado === 'hecho', canal: 'mail', telefonia: g.telefonia, error: estado === 'error' ? mensaje : undefined });
});
