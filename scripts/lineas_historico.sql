-- ════════════════════════════════════════════════════════════════
-- Histórico de líneas: cuántas y cuáles estaban activas en cualquier fecha.
-- (Inventario → pestaña Histórico)
--
-- lineas_historico guarda tramos: cada fila dice que una línea estuvo en un
-- estado (activa / inactiva / backup) desde "desde" hasta "hasta" (null = sigue así).
-- Mismo criterio que el inventario:
--   inactiva = desactivada o "línea inactiva"; backup = marca backup; si no, activa.
--
-- · Un trigger en "lineas" abre un tramo nuevo cada vez que cambia el estado, la
--   telefonía, el número, el ICCID o el RC de una línea: altas y cambios a mano
--   desde la web, cargas automáticas, todo.
-- · El pasado lo carga un script (hasta el 20/11/2026 desde los reportes diarios de
--   consumo; desde el 21/11 desde el inventario).
-- · Consultas (solo admin):
--     lineas_al(fecha)                 líneas y su estado al final de ese día
--     resumen_lineas_fechas(fechas[])  cantidades por telefonía en cada fecha
--     cambios_lineas(desde, hasta)     altas y bajas entre dos fechas
--
-- Además corrige cerrar_mes: el permiso "postgres" ahora mira session_user
-- (antes cualquier usuario logueado podía ejecutarla).
--
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

create table if not exists lineas_historico (
    id         bigserial primary key,
    linea_id   bigint      not null,
    numero     text,
    iccid      text,
    telefonia  text,
    rc_codigo  text,
    estado     text        not null check (estado in ('activa', 'inactiva', 'backup')),
    desde      timestamptz not null,
    hasta      timestamptz,
    origen     text        not null default 'inventario',
    usuario    text,
    check (hasta is null or hasta >= desde)
);
create index if not exists lineas_historico_linea on lineas_historico (linea_id, desde desc);
create index if not exists lineas_historico_rango on lineas_historico (desde, hasta);
create unique index if not exists lineas_historico_abierto on lineas_historico (linea_id) where hasta is null;

alter table lineas_historico enable row level security;
drop policy if exists lineas_historico_admin_leer on lineas_historico;
create policy lineas_historico_admin_leer on lineas_historico for select to authenticated
    using ((select app_rol()) = 'admin');
revoke all on lineas_historico from anon, authenticated;
grant select on lineas_historico to authenticated;


-- ── Estado de una línea del inventario ────────────────────────────
create or replace function _estado_historico(p_estado text, p_inactiva boolean, p_backup boolean)
returns text language sql immutable as $$
    select case when p_estado = 'desactivada' or coalesce(p_inactiva, false) then 'inactiva'
                when coalesce(p_backup, false) then 'backup'
                else 'activa' end
$$;


-- ── Trigger: cada cambio de la línea abre un tramo nuevo ──────────
create or replace function trg_lineas_historico()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_est text;
begin
    if tg_op = 'DELETE' then
        update lineas_historico set hasta = now() where linea_id = old.id and hasta is null;
        return old;
    end if;

    v_est := _estado_historico(new.estado, new.linea_inactiva, new.backup);

    if tg_op = 'UPDATE'
       and v_est = _estado_historico(old.estado, old.linea_inactiva, old.backup)
       and new.telefonia is not distinct from old.telefonia
       and new.numero    is not distinct from old.numero
       and new.iccid     is not distinct from old.iccid
       and new.rc_codigo is not distinct from old.rc_codigo then
        return new;   -- cambió otra cosa (saldo, observación…): no es un tramo nuevo
    end if;

    update lineas_historico set hasta = now() where linea_id = new.id and hasta is null;
    insert into lineas_historico (linea_id, numero, iccid, telefonia, rc_codigo, estado, desde, origen, usuario)
    values (new.id, new.numero, new.iccid, new.telefonia, new.rc_codigo, v_est, now(), 'inventario',
            coalesce((select app_usuario()), 'sistema'));
    return new;
end;
$$;

drop trigger if exists lineas_historico_cambios on lineas;
create trigger lineas_historico_cambios
    after insert or update or delete on lineas
    for each row execute function trg_lineas_historico();


-- ── Permiso de las consultas ──────────────────────────────────────
create or replace function _historico_permitido()
returns boolean language sql stable as $$
    select coalesce((select app_rol()), '') = 'admin' or auth.role() = 'service_role'
        or session_user in ('postgres', 'supabase_admin')
$$;

-- Fin del día (hora de Paraguay)
create or replace function _fin_del_dia(p_fecha date)
returns timestamptz language sql stable as $$
    select ((coalesce(p_fecha, (now() at time zone interval '-03:00')::date) + 1)::timestamp
            at time zone interval '-03:00')
$$;


-- ── Líneas y su estado al final de un día ─────────────────────────
drop function if exists resumen_lineas_al(date);
create or replace function lineas_al(p_fecha date default null)
returns table (linea_id bigint, numero text, iccid text, telefonia text, rc_codigo text,
               estado text, estado_desde timestamptz, origen text)
language sql
stable
security definer
set search_path = public
as $$
    select h.linea_id, h.numero, h.iccid, h.telefonia, h.rc_codigo, h.estado, h.desde, h.origen
      from lineas_historico h
     where _historico_permitido()
       and h.desde < _fin_del_dia(p_fecha)
       and (h.hasta is null or h.hasta >= _fin_del_dia(p_fecha))
     order by h.telefonia, h.numero, h.iccid;
$$;


-- ── Cantidades por telefonía en una o varias fechas ───────────────
create or replace function resumen_lineas_fechas(p_fechas date[])
returns table (fecha date, telefonia text, activas int, inactivas int, backup int)
language sql
stable
security definer
set search_path = public
as $$
    select f.fecha,
           coalesce(nullif(trim(h.telefonia), ''), 'Sin telefonía'),
           count(*) filter (where h.estado = 'activa')::int,
           count(*) filter (where h.estado = 'inactiva')::int,
           count(*) filter (where h.estado = 'backup')::int
      from unnest(p_fechas) as f(fecha)
      join lineas_historico h
        on h.desde < _fin_del_dia(f.fecha)
       and (h.hasta is null or h.hasta >= _fin_del_dia(f.fecha))
     where _historico_permitido()
     group by 1, 2
     order by 1, 2;
$$;


-- ── Altas y bajas entre dos fechas (cambios de estado) ────────────
create or replace function cambios_lineas(p_desde date, p_hasta date default null)
returns table (fecha timestamptz, linea_id bigint, numero text, iccid text, telefonia text, rc_codigo text,
               estado_anterior text, estado_nuevo text, origen text, usuario text)
language sql
stable
security definer
set search_path = public
as $$
    with t as (
        select h.*, lag(h.estado) over (partition by h.linea_id order by h.desde) as ant
          from lineas_historico h
    )
    select t.desde, t.linea_id, t.numero, t.iccid, t.telefonia, t.rc_codigo, t.ant, t.estado, t.origen, t.usuario
      from t
     where _historico_permitido()
       and t.desde >= _fin_del_dia(p_desde - 1)
       and t.desde <  _fin_del_dia(p_hasta)
       and t.estado is distinct from t.ant
     order by t.desde, t.telefonia, t.numero;
$$;

revoke execute on function lineas_al(date), resumen_lineas_fechas(date[]), cambios_lineas(date, date) from public, anon;
grant  execute on function lineas_al(date), resumen_lineas_fechas(date[]), cambios_lineas(date, date) to authenticated, service_role;


-- ── cerrar_mes con el permiso corregido ───────────────────────────
create or replace function cerrar_mes(p_mes date default null, p_parcial boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_mes  date := date_trunc('month', coalesce(p_mes,
                       ((now() at time zone interval '-03:00')::date - interval '1 month')))::date;
    v_fila cierres_mensuales;
begin
    if not (coalesce((select app_rol()), '') = 'admin' or auth.role() = 'service_role' or session_user in ('postgres', 'supabase_admin')) then
        raise exception 'Solo un admin puede cerrar el mes';
    end if;

    with l as (
        select coalesce(nullif(trim(telefonia), ''), 'Sin telefonía') as tel,
               creado_por = 'carga legado' as es_legado,
               case when estado = 'desactivada' or coalesce(linea_inactiva, false) then 'desactivada'
                    when coalesce(backup, false) then 'backup'
                    else 'activa' end as est
          from lineas
    ), t as (
        select tel,
               count(*) filter (where est = 'activa' and es_legado)     as legados,
               count(*) filter (where est = 'activa' and not es_legado) as activados,
               count(*) filter (where est = 'backup')                   as backup
          from l group by tel
    )
    insert into cierres_mensuales (mes, legados, activados, backup, por_telefonia, fuente, nota, actualizado_por, actualizado_en)
    select v_mes,
           coalesce(sum(legados), 0), coalesce(sum(activados), 0), coalesce(sum(backup), 0),
           jsonb_object_agg(tel, jsonb_build_object('legados', legados, 'activados', activados, 'backup', backup)),
           case when p_parcial then 'inventario (parcial)' else 'inventario (cierre)' end,
           'Foto del inventario del ' || to_char(now() at time zone interval '-03:00', 'DD/MM/YYYY HH24:MI'),
           coalesce((select app_usuario()), 'sistema'),
           now()
      from t
    on conflict (mes) do update
       set legados = excluded.legados, activados = excluded.activados, backup = excluded.backup,
           por_telefonia = excluded.por_telefonia, fuente = excluded.fuente, nota = excluded.nota,
           actualizado_por = excluded.actualizado_por, actualizado_en = excluded.actualizado_en
    returning * into v_fila;

    -- Detalle: las líneas activas de ese momento
    delete from cierres_mensuales_lineas where mes = v_mes;
    insert into cierres_mensuales_lineas (mes, linea_id, numero, iccid, telefonia, tipo, rc_codigo)
    select v_mes, id, numero, iccid, telefonia,
           case when creado_por = 'carga legado' then 'legado' else 'activado' end,
           rc_codigo
      from lineas
     where estado <> 'desactivada'
       and not coalesce(linea_inactiva, false)
       and not coalesce(backup, false);

    return to_jsonb(v_fila);
end;
$$;

revoke execute on function cerrar_mes(date, boolean) from public, anon;
grant  execute on function cerrar_mes(date, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';

select 'Histórico instalado. Falta cargar el pasado.' as listo;
