-- ════════════════════════════════════════════════════════════════
-- Histórico de líneas visible para los usuarios no admin (viewer), sin backup.
--
-- La base es la que oculta el backup, no solo la pantalla: para un viewer
--   lineas_al              no devuelve las líneas en backup
--   resumen_lineas_fechas  no las cuenta (columna backup en 0)
--   cambios_lineas         no devuelve los pases a backup; si una línea sale de
--                          backup, el estado anterior va vacío ("No figuraba")
-- El admin ve todo igual que antes. La tabla lineas_historico sigue siendo solo admin.
--
-- resumen_lineas_fechas usa tipo_telefonia(): correr antes scripts/tigo_m2m.sql.
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

-- Quién ve el backup: lo que antes era el permiso general
create or replace function _historico_ve_backup()
returns boolean language sql stable as $$
    select coalesce((select app_rol()), '') = 'admin' or coalesce(auth.role(), '') = 'service_role'
        or session_user in ('postgres', 'supabase_admin')
$$;

-- Quién puede consultar: además, los viewer
create or replace function _historico_permitido()
returns boolean language sql stable as $$
    select coalesce((select app_rol()), '') in ('admin', 'viewer') or coalesce(auth.role(), '') = 'service_role'
        or session_user in ('postgres', 'supabase_admin')
$$;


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
     where (select _historico_permitido())
       and (h.estado <> 'backup' or (select _historico_ve_backup()))
       and h.desde < _fin_del_dia(p_fecha)
       and (h.hasta is null or h.hasta >= _fin_del_dia(p_fecha))
     order by h.telefonia, h.numero, h.iccid;
$$;


create or replace function resumen_lineas_fechas(p_fechas date[])
returns table (fecha date, telefonia text, activas int, inactivas int, backup int, sin_activar int)
language sql
stable
security definer
set search_path = public
as $$
    select f.fecha,
           coalesce(nullif(trim(tipo_telefonia(h.telefonia, h.numero, h.iccid)), ''), 'Sin telefonía'),
           count(*) filter (where h.estado = 'activa')::int,
           count(*) filter (where h.estado = 'inactiva')::int,
           count(*) filter (where h.estado = 'backup')::int,
           count(*) filter (where h.estado = 'sin_activar')::int
      from unnest(p_fechas) as f(fecha)
      join lineas_historico h
        on h.desde < _fin_del_dia(f.fecha)
       and (h.hasta is null or h.hasta >= _fin_del_dia(f.fecha))
     where (select _historico_permitido())
       and (h.estado <> 'backup' or (select _historico_ve_backup()))
     group by 1, 2
     order by 1, 2;
$$;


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
    select t.desde, t.linea_id, t.numero, t.iccid, t.telefonia, t.rc_codigo,
           case when t.ant = 'backup' and not (select _historico_ve_backup()) then null else t.ant end,
           t.estado, t.origen, t.usuario
      from t
     where (select _historico_permitido())
       and (t.estado <> 'backup' or (select _historico_ve_backup()))
       and t.desde >= _fin_del_dia(p_desde - 1)
       and t.desde <  _fin_del_dia(p_hasta)
       and t.estado is distinct from t.ant
     order by t.desde, t.telefonia, t.numero;
$$;

revoke execute on function lineas_al(date), resumen_lineas_fechas(date[]), cambios_lineas(date, date) from public, anon;
grant  execute on function lineas_al(date), resumen_lineas_fechas(date[]), cambios_lineas(date, date) to authenticated, service_role;

notify pgrst, 'reload schema';

-- Resultado (como admin): cantidades de hoy por telefonía
select * from resumen_lineas_fechas(array[(now() at time zone interval '-03:00')::date]);
