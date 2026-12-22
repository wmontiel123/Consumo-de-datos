-- ════════════════════════════════════════════════════════════════
-- Gestión de líneas ante la telefonía, al APROBAR una solicitud
--
-- Cuando una solicitud activar_linea / desactivar_linea pasa a 'aprobada' se crea una fila en
-- gestiones_lineas (una sola por solicitud), con el canal que corresponde:
--   · bot  : línea M2M (número 'M2M', o Tigo sin número). La toma el bot de Automation Anywhere
--            con la Edge Function "bot-lineas".
--   · mail : el resto. La Edge Function "mail-telefonia" manda el correo a los contactos de
--            la telefonía (tabla mails_telefonia, se carga desde la web).
-- Ejecutar TODO junto en el SQL Editor de Supabase. Se puede correr más de una vez.
-- ════════════════════════════════════════════════════════════════

-- ── 1. Contactos por telefonía ───────────────────────────────────
create table if not exists mails_telefonia (
    telefonia       text primary key check (telefonia in ('Claro', 'Personal', 'Tigo', 'VOX')),
    para            text[] not null check (cardinality(para) > 0),
    cc              text[] not null default '{}',
    actualizado_por text,
    actualizado_en  timestamptz not null default now()
);
alter table mails_telefonia enable row level security;
revoke all on mails_telefonia from anon;
grant select, insert, update, delete on mails_telefonia to authenticated;
drop policy if exists mails_telefonia_admin on mails_telefonia;
create policy mails_telefonia_admin on mails_telefonia for all to authenticated
    using ((select app_rol()) = 'admin') with check ((select app_rol()) = 'admin');

-- ── 2. Gestiones ─────────────────────────────────────────────────
create table if not exists gestiones_lineas (
    id           bigint generated always as identity primary key,
    solicitud_id bigint not null unique references solicitudes(id) on delete cascade,
    canal        text not null check (canal in ('bot', 'mail')),
    accion       text not null check (accion in ('ACTIVAR', 'DESACTIVAR')),
    numero       text,
    iccid        text,
    telefonia    text,
    rc           text,
    motivo       text,
    solicitante  text,
    ticket       text,
    estado       text not null default 'pendiente'
                 check (estado in ('pendiente', 'en_proceso', 'hecho', 'error')),
    mensaje      text,
    intentos     int  not null default 0,
    creado_en    timestamptz not null default now(),
    tomado_en    timestamptz,
    resuelto_en  timestamptz
);
create index if not exists gestiones_lineas_estado_idx on gestiones_lineas (canal, estado, id);
alter table gestiones_lineas enable row level security;
revoke all on gestiones_lineas from anon, authenticated;
grant select on gestiones_lineas to authenticated;
drop policy if exists gestiones_lineas_admin_lee on gestiones_lineas;
create policy gestiones_lineas_admin_lee on gestiones_lineas for select to authenticated
    using ((select app_rol()) = 'admin');

-- ── 3. Se crea sola al aprobar ───────────────────────────────────
create or replace function crear_gestion_linea() returns trigger
language plpgsql security definer set search_path = public as $$
declare
    v_num   text := nullif(trim(new.datos ->> 'numero'), '');
    v_iccid text := nullif(regexp_replace(coalesce(new.datos ->> 'iccid', ''), '\D', '', 'g'), '');
    l       lineas;
    v_m2m   boolean;
begin
    if lower(v_num) = 'm2m' then v_num := null; end if;
    if v_num is not null then
        select * into l from lineas where numero = v_num limit 1;
    end if;
    -- El ICCID puede venir con 19 o 20 dígitos (el último es verificador)
    if l.id is null and length(v_iccid) >= 15 then
        select * into l from lineas where iccid like left(v_iccid, 19) || '%' order by id limit 1;
    end if;
    v_num   := coalesce(v_num, nullif(trim(l.numero), ''));
    v_iccid := coalesce(nullif(l.iccid, ''), v_iccid);
    v_m2m   := lower(coalesce(v_num, '')) = 'm2m'
               or tipo_telefonia(l.telefonia, v_num, v_iccid) = 'Tigo M2M';   -- scripts/tigo_m2m.sql

    insert into gestiones_lineas (solicitud_id, canal, accion, numero, iccid, telefonia, rc, motivo, solicitante, ticket)
    values (new.id,
            case when v_m2m then 'bot' else 'mail' end,
            case when new.tipo = 'activar_linea' then 'ACTIVAR' else 'DESACTIVAR' end,
            case when v_m2m then null else v_num end,
            v_iccid, l.telefonia,
            coalesce(nullif(new.datos ->> 'rc', ''), l.rc_codigo),
            left(new.datos ->> 'motivo', 500), new.usuario,
            (select t.numero from tickets_zammad t
              where t.tipo = 'linea' and t.clave = new.id::text order by t.id desc limit 1))
    on conflict (solicitud_id) do nothing;
    return new;
end;
$$;
revoke all on function crear_gestion_linea() from public, anon, authenticated;

drop trigger if exists trg_crear_gestion_linea on solicitudes;
create trigger trg_crear_gestion_linea
    after update of estado on solicitudes
    for each row
    when (new.estado = 'aprobada' and old.estado is distinct from 'aprobada'
          and new.tipo in ('activar_linea', 'desactivar_linea'))
    execute function crear_gestion_linea();

-- ── 4. Lo que usa el bot (solo la Edge Function bot-lineas) ───────
-- Entrega la gestión pendiente más vieja y la marca en proceso, así nunca se entrega dos veces.
-- Si el bot tomó una y en 1 hora no informó el resultado, queda en error para que un admin la revise.
create or replace function bot_siguiente_gestion() returns jsonb
language plpgsql security definer set search_path = public as $$
declare g gestiones_lineas;
begin
    update gestiones_lineas
       set estado = 'error', resuelto_en = now(),
           mensaje = 'El bot tomó la gestión y no informó el resultado. Revisar en el portal antes de reintentar.'
     where canal = 'bot' and estado = 'en_proceso' and tomado_en < now() - interval '1 hour';

    update gestiones_lineas
       set estado = 'en_proceso', tomado_en = now(), intentos = intentos + 1, mensaje = null, resuelto_en = null
     where id = (select id from gestiones_lineas where canal = 'bot' and estado = 'pendiente'
                  order by id limit 1 for update skip locked)
    returning * into g;
    if g.id is null then return null; end if;
    return to_jsonb(g);
end;
$$;

create or replace function bot_resultado_gestion(p_id bigint, p_ok boolean, p_mensaje text) returns text
language plpgsql security definer set search_path = public as $$
declare v_estado text;
begin
    update gestiones_lineas
       set estado = case when p_ok then 'hecho' else 'error' end,
           mensaje = coalesce(nullif(left(trim(p_mensaje), 500), ''), case when p_ok then null else 'El bot informó un error' end),
           resuelto_en = now()
     where id = p_id and canal = 'bot' and tomado_en is not null and estado in ('en_proceso', 'error')
    returning estado into v_estado;
    return v_estado;
end;
$$;
revoke all on function bot_siguiente_gestion()                      from public, anon, authenticated;
revoke all on function bot_resultado_gestion(bigint, boolean, text) from public, anon, authenticated;
grant execute on function bot_siguiente_gestion()                      to service_role;
grant execute on function bot_resultado_gestion(bigint, boolean, text) to service_role;

-- ── 5. Reintentar una del bot que quedó en error (web, admin) ─────
create or replace function reintentar_gestion_bot(p_id bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
    if app_rol() is distinct from 'admin' then raise exception 'Solo un administrador puede reintentar'; end if;
    update gestiones_lineas set estado = 'pendiente', mensaje = null, tomado_en = null, resuelto_en = null
     where id = p_id and canal = 'bot' and estado = 'error';
    return found;
end;
$$;
revoke all on function reintentar_gestion_bot(bigint) from public, anon;
grant execute on function reintentar_gestion_bot(bigint) to authenticated;

notify pgrst, 'reload schema';
