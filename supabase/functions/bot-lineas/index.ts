// ════════════════════════════════════════════════════════════════
// Edge Function "bot-lineas"
//
// La consulta el bot de Automation Anywhere que activa / desactiva las líneas M2M.
// Las gestiones se crean solas al aprobar la solicitud (scripts/gestiones_lineas.sql).
//
// Siempre POST, con el encabezado  x-bot-clave: <BOT_CLAVE>  y cuerpo JSON:
//   {"accion":"siguiente"}
//      → {"hay":"SI","id":"12","operacion":"ACTIVAR","iccid":"…","iccid19":"…","telefonia":"Tigo",
//         "rc":"RC_…","ticket":"…","motivo":"…"}   (queda "en proceso")
//      → {"hay":"NO", …los demás campos vacíos}
//   {"accion":"resultado","id":"12","resultado":"OK"|"ERROR","mensaje":"…"}
//      → {"guardado":"SI"}
// Todos los valores son texto: un ICCID como número perdería dígitos.
//
// Secreto: BOT_CLAVE (mínimo 24 caracteres).
// Desplegar SIN verificación de JWT: la seguridad es BOT_CLAVE.
// ════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const CLAVE = Deno.env.get('BOT_CLAVE') ?? '';
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// Compara los SHA-256 completos para no filtrar por tiempo cuánto coincide
async function claveValida(recibida: string): Promise<boolean> {
    const h = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
    const [a, b] = await Promise.all([h(recibida), h(CLAVE)]);
    let dif = 0;
    for (let i = 0; i < a.length; i++) dif |= a[i] ^ b[i];
    return dif === 0;
}

Deno.serve(async (req) => {
    if (req.method !== 'POST') return json(405, { error: 'Usar POST' });
    if (CLAVE.length < 24) return json(500, { error: 'Falta el secreto BOT_CLAVE (mínimo 24 caracteres)' });
    if (!await claveValida(req.headers.get('x-bot-clave') ?? '')) return json(401, { error: 'Clave incorrecta' });

    let b: Record<string, unknown>;
    try { b = await req.json(); } catch { return json(400, { error: 'El cuerpo no es JSON válido' }); }

    if (b?.accion === 'siguiente') {
        const { data: g, error } = await db.rpc('bot_siguiente_gestion');
        if (error) return json(500, { error: error.message });
        const t = (v: unknown) => String(v ?? '');
        return json(200, {
            hay: g ? 'SI' : 'NO', id: t(g?.id), operacion: t(g?.accion),
            iccid: t(g?.iccid), iccid19: t(g?.iccid).slice(0, 19),
            telefonia: t(g?.telefonia), rc: t(g?.rc), ticket: t(g?.ticket),
            // Sin comillas ni saltos de línea, para que el bot pueda reutilizar el texto
            motivo: t(g?.motivo).replace(/["\\\s]+/g, ' ').trim(),
        });
    }

    if (b?.accion === 'resultado') {
        const id = Number(b.id);
        const res = String(b.resultado ?? '').trim().toUpperCase();
        if (!Number.isSafeInteger(id) || id <= 0) return json(400, { error: 'id inválido' });
        if (res !== 'OK' && res !== 'ERROR') return json(400, { error: 'resultado tiene que ser OK o ERROR' });
        const { data, error } = await db.rpc('bot_resultado_gestion',
            { p_id: id, p_ok: res === 'OK', p_mensaje: String(b.mensaje ?? '') });
        if (error) return json(500, { error: error.message });
        if (!data) return json(409, { error: 'Esa gestión no existe o no está en proceso' });
        return json(200, { guardado: 'SI' });
    }
    return json(400, { error: 'accion tiene que ser "siguiente" o "resultado"' });
});
