-- ════════════════════════════════════════════════════════════════
-- Un solo inventario de líneas: lineas_legado se une a lineas.
--
--   1. Copia todas las filas de lineas_legado a lineas (mismas columnas; no hay
--      líneas repetidas entre las dos, verificado el 02/12/2026). Las que vinieron de
--      la carga de legado conservan creado_por = 'carga legado'.
--   2. lineas_legado pasa a llamarse lineas_legado_respaldo y deja de ser accesible
--      desde la app (queda como respaldo; se puede borrar más adelante).
--   3. Las funciones de la base que leían las dos tablas ahora leen solo lineas:
--      crear_lineas_desde_reporte, actualizar_saldos_lineas, actualizar_estados_rc,
--      _linea_por_iccid (tickets de Zammad).
--   4. Recalcula todo y muestra el resultado.
--
-- Ejecutar TODO junto en el SQL Editor de Supabase, UNA sola vez.
-- Si algo falla, no se aplica nada (es una sola transacción).
-- ════════════════════════════════════════════════════════════════

begin;

-- ── 1. Copiar Legado al inventario único ──────────────────────────
do $$
declare n_antes int; n_leg int; n_despues int;
begin
    if to_regclass('public.lineas_legado') is null then
        raise exception 'lineas_legado ya no existe: la unificación ya se hizo';
    end if;
    select count(*) into n_antes from lineas;
    select count(*) into n_leg   from lineas_legado;

    insert into lineas (numero, iccid, telefonia, estado, rc_codigo, sim_slot, observacion,
                        creado_por, creado_en, activa_manual, backup, linea_inactiva, saldo_mb, saldo_fecha)
    select numero, iccid, telefonia, estado, rc_codigo, sim_slot, observacion,
           creado_por, creado_en, activa_manual, backup, linea_inactiva, saldo_mb, saldo_fecha
      from lineas_legado
     order by id;

    select count(*) into n_despues from lineas;
    if n_despues <> n_antes + n_leg then
        raise exception 'Cantidad inesperada: % + % <> %', n_antes, n_leg, n_despues;
    end if;
    raise notice 'Líneas: % + Legado: % = %', n_antes, n_leg, n_despues;
end $$;

-- ── 2. La tabla vieja queda como respaldo, sin acceso desde la app ─
alter table lineas_legado rename to lineas_legado_respaldo;
revoke all on lineas_legado_respaldo from anon, authenticated;


-- ── 3a. Altas automáticas desde los reportes: todo va a lineas ────
create or replace function crear_lineas_desde_reporte()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    n_lineas int := 0;
begin
    drop table if exists _inv;
    drop table if exists _nuevas;

    -- Claves del inventario (número si no es M2M, e ICCID sin el dígito verificador)
    create temp table _inv on commit drop as
    select key from (
        select trim(numero) as key from lineas where upper(trim(coalesce(numero, ''))) not in ('', 'M2M')
        union select clave_iccid(iccid) from lineas where trim(coalesce(iccid, '')) <> ''
    ) x;
    create index on _inv (key);

    -- Líneas del último reporte de cada operadora que no están en el inventario
    create temp table _nuevas on commit drop as
    with ult as (
        select telefonia, max(ultima_fecha) as f from lineas_estado_mv group by telefonia
    ), rep as (
        select m.linea_key, m.telefonia, m.ultima_fecha,
               case when upper(trim(coalesce(m.numero, ''))) in ('', 'M2M') then null else trim(m.numero) end as num,
               nullif(trim(coalesce(m.imei, '')), '')                                  as icc
          from lineas_estado_mv m
          join ult u on u.telefonia = m.telefonia and u.f = m.ultima_fecha
    )
    select distinct on (coalesce(r.num, clave_iccid(r.icc)))
           r.*, null::text as rc_codigo, null::text as sim_slot
      from rep r
     where coalesce(r.num, r.icc) is not null
       and not exists (select 1 from _inv i where i.key = r.num or i.key = clave_iccid(r.icc))
       and (r.num is null or r.num not in (select numero from lineas_no_crear))
     order by coalesce(r.num, clave_iccid(r.icc)), r.ultima_fecha desc;

    -- RC: si la SIM está en un único RC y ese lugar no tiene otra línea en el inventario
    with s as (
        select d.codigo, v.slot, v.num, v.ic
          from dispositivos_ande d
          cross join lateral (values
              ('sim1', nullif(case when upper(trim(coalesce(d.sim1_num, ''))) in ('', 'M2M') then '' else trim(d.sim1_num) end, ''),
                       nullif(clave_iccid(d.sim1_imei), '')),
              ('sim2', nullif(case when upper(trim(coalesce(d.sim2_num, ''))) in ('', 'M2M') then '' else trim(d.sim2_num) end, ''),
                       nullif(clave_iccid(d.sim2_imei), ''))
          ) v(slot, num, ic)
    ), m as (
        select n.linea_key, min(s.codigo) as codigo, min(s.slot) as slot, count(*) as cuantos
          from _nuevas n
          join s on (n.num is not null and s.num = n.num) or (n.icc is not null and s.ic = clave_iccid(n.icc))
         group by n.linea_key
    )
    update _nuevas n set rc_codigo = m.codigo, sim_slot = m.slot
      from m
     where m.linea_key = n.linea_key and m.cuantos = 1
       and not exists (select 1 from lineas l where l.rc_codigo = m.codigo and l.sim_slot = m.slot);

    insert into lineas (numero, iccid, telefonia, estado, rc_codigo, sim_slot, observacion, creado_por)
    select num, icc, telefonia, 'asignada', rc_codigo, sim_slot,
           'Alta automática: figura en el reporte del ' || to_char(ultima_fecha, 'DD/MM/YYYY'), 'reporte de consumo'
      from _nuevas;
    get diagnostics n_lineas = row_count;

    insert into historial_estados (tipo, referencia, estado_anterior, estado_nuevo, motivo, usuario)
    select 'linea', coalesce(num, icc), 'nueva', 'asignada',
           'Alta automática: figura en el reporte del ' || to_char(ultima_fecha, 'DD/MM/YYYY')
             || coalesce(' · ' || rc_codigo || ' ' || upper(sim_slot), ''), 'sistema'
      from _nuevas;

    return jsonb_build_object('lineas', n_lineas);
end;
$$;

revoke execute on function crear_lineas_desde_reporte() from public, anon;
grant  execute on function crear_lineas_desde_reporte() to authenticated, service_role;


-- ── 3b. Disponible (saldo) del inventario ─────────────────────────
create or replace function actualizar_saldos_lineas()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    n_lineas int := 0;
    n int;
begin
    drop table if exists _saldo;

    -- Último saldo informado por línea (sin límite de fecha), por número y por ICCID
    create temp table _saldo on commit drop as
    select distinct on (key) key, plan, f
      from (
        select trim(numero) as key, plan_disponible_mb as plan, fecha_consumo as f, id
          from consumo_sim
         where plan_disponible_mb is not null
           and upper(trim(coalesce(numero, ''))) not in ('', 'M2M')
        union all
        select clave_iccid(imei), plan_disponible_mb, fecha_consumo, id
          from consumo_sim
         where plan_disponible_mb is not null
           and trim(coalesce(imei, '')) <> ''
      ) x
     order by key, f desc, id desc;
    create index on _saldo (key);

    -- Por número (si el reporte es igual o más nuevo que el saldo que ya tiene)
    update lineas l set saldo_mb = s.plan, saldo_fecha = s.f
      from _saldo s
     where s.key = trim(l.numero) and upper(trim(coalesce(l.numero, ''))) not in ('', 'M2M')
       and (l.saldo_fecha is null or s.f > l.saldo_fecha
            or (s.f = l.saldo_fecha and l.saldo_mb is distinct from s.plan));
    get diagnostics n = row_count; n_lineas := n_lineas + n;
    -- Por ICCID (M2M o líneas sin número): solo si es más nuevo, para no pisar lo anterior
    update lineas l set saldo_mb = s.plan, saldo_fecha = s.f
      from _saldo s
     where s.key = clave_iccid(l.iccid) and trim(coalesce(l.iccid, '')) <> ''
       and (l.saldo_fecha is null or s.f > l.saldo_fecha);
    get diagnostics n = row_count; n_lineas := n_lineas + n;

    return jsonb_build_object('lineas', n_lineas);
end;
$$;

revoke execute on function actualizar_saldos_lineas() from public, anon;
grant  execute on function actualizar_saldos_lineas() to authenticated, service_role;


-- ── 3c. Estados de los RC ─────────────────────────────────────────
create or replace function actualizar_estados_rc(simular boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_resumen jsonb;
begin
    drop table if exists _est;
    drop table if exists _desinv;
    drop table if exists _sinrep;
    drop table if exists _rc_calc;
    drop table if exists _man;

    -- Estado actual de cada línea según su último reporte
    create temp table _est on commit drop as
    with ult as (
        select m.numero, m.imei, m.ultima_fecha, c.estado
          from lineas_estado_mv m
          join consumo_sim c on c.numero = m.numero and c.fecha_consumo = m.ultima_fecha
         where upper(m.numero) not in ('', 'M2M')
        union all
        select m.numero, m.imei, m.ultima_fecha, c.estado
          from lineas_estado_mv m
          join consumo_sim c on c.imei = m.imei and c.fecha_consumo = m.ultima_fecha
         where upper(m.numero) in ('', 'M2M') and m.imei <> ''
    ), claves as (
        select numero as key, ultima_fecha, estado from ult where upper(numero) not in ('', 'M2M')
        union all
        select clave_iccid(imei), ultima_fecha, estado from ult where imei <> ''
    )
    select distinct on (key) key, lower(coalesce(estado, '')) as estado, ultima_fecha as fecha
      from claves
     order by key, ultima_fecha desc nulls last;
    create index on _est (key);

    -- Líneas desactivadas en el inventario
    create temp table _desinv on commit drop as
    select distinct key from (
        select trim(numero) as key from lineas where estado = 'desactivada' and upper(trim(coalesce(numero, ''))) not in ('', 'M2M')
        union all select clave_iccid(iccid) from lineas where estado = 'desactivada' and trim(coalesce(iccid, '')) <> ''
    ) x;

    -- Líneas asignadas de telefonías que no mandan reportes (cuentan como activas)
    create temp table _sinrep on commit drop as
    with tel as (select distinct lower(trim(telefonia)) t from lineas_estado_mv where telefonia is not null),
    l as (select numero, iccid, telefonia from lineas where estado = 'asignada')
    select distinct key from (
        select trim(numero) as key from l
         where upper(trim(coalesce(numero, ''))) not in ('', 'M2M') and lower(trim(coalesce(telefonia, ''))) not in (select t from tel)
        union all
        select clave_iccid(iccid) from l
         where trim(coalesce(iccid, '')) <> '' and lower(trim(coalesce(telefonia, ''))) not in (select t from tel)
    ) x;

    -- Líneas marcadas activas a mano: cuentan como activas mientras no haya un reporte posterior
    create temp table _man on commit drop as
    select key, max(f) as f from (
        select trim(numero) as key, activa_manual::date as f from lineas where activa_manual is not null and estado <> 'desactivada' and upper(trim(coalesce(numero, ''))) not in ('', 'M2M')
        union all select clave_iccid(iccid), activa_manual::date from lineas where activa_manual is not null and estado <> 'desactivada' and trim(coalesce(iccid, '')) <> ''
    ) x group by key;
    create index on _man (key);

    -- Estado calculado de cada SIM y del RC
    create temp table _rc_calc on commit drop as
    with s as (
        select d.id, d.codigo, d.estado, d.sim1_estado, d.sim2_estado, v.slot, v.num, v.ic
          from dispositivos_ande d
          cross join lateral (values
              ('sim1', nullif(case when upper(trim(coalesce(d.sim1_num, ''))) in ('', 'M2M') then '' else trim(d.sim1_num) end, ''),
                       nullif(clave_iccid(d.sim1_imei), '')),
              ('sim2', nullif(case when upper(trim(coalesce(d.sim2_num, ''))) in ('', 'M2M') then '' else trim(d.sim2_num) end, ''),
                       nullif(clave_iccid(d.sim2_imei), ''))
          ) v(slot, num, ic)
         where d.codigo is not null
    ), e as (
        select s.*,
               case
                   when s.num is null and s.ic is null                                    then 'nulo'
                   when exists (select 1 from _desinv x where x.key in (s.num, s.ic))     then 'inactivo'
                   when exists (select 1 from _man m where m.key in (s.num, s.ic)
                                  and coalesce(greatest(en.fecha, ei.fecha), '-infinity'::date) <= m.f) then 'activo'
                   when en.estado is null and ei.estado is null then
                        case when exists (select 1 from _sinrep x where x.key in (s.num, s.ic)) then 'activo' else 'no_asignado' end
                   when en.estado = 'desactivado' or ei.estado = 'desactivado'            then 'inactivo'
                   when en.estado = 'activo'      or ei.estado = 'activo'                 then 'activo'
                   else 'sin_consumo'
               end as se
          from s
          left join _est en on en.key = s.num
          left join _est ei on ei.key = s.ic
    ), r as (
        select id,
               max(codigo)      as codigo,
               max(estado)      as estado_ant,
               max(sim1_estado) as s1_ant,
               max(sim2_estado) as s2_ant,
               max(se) filter (where slot = 'sim1') as s1,
               max(se) filter (where slot = 'sim2') as s2
          from e group by id
    )
    select r.*,
           case
               when 'activo' in (s1, s2)       then 'activo'
               when 'sin_consumo' in (s1, s2)  then 'sin_consumo'
               else 'desactivado'
           end as estado_nuevo
      from r
     where lower(coalesce(estado_ant, '')) <> 'desactivado_manual';

    select jsonb_build_object(
               'rc_revisados', count(*),
               'cambian_estado', count(*) filter (where estado_ant is distinct from estado_nuevo),
               'cambios', coalesce((select jsonb_object_agg(k, n) from (
                   select coalesce(estado_ant, '(vacío)') || ' → ' || estado_nuevo as k, count(*) as n
                     from _rc_calc where estado_ant is distinct from estado_nuevo group by 1) z), '{}'::jsonb),
               'solo_sims', count(*) filter (where estado_ant is not distinct from estado_nuevo
                                               and (s1_ant is distinct from s1 or s2_ant is distinct from s2)),
               'simulacion', simular)
      into v_resumen
      from _rc_calc;

    if simular then
        return v_resumen;
    end if;

    insert into historial_estados (tipo, referencia, estado_anterior, estado_nuevo, motivo, usuario)
    select 'rc', codigo, estado_ant, estado_nuevo,
           'Actualizado automáticamente según sus SIM (SIM 1: ' || s1 || ', SIM 2: ' || s2 || ')', 'sistema'
      from _rc_calc
     where estado_ant is distinct from estado_nuevo;

    update dispositivos_ande d
       set estado = c.estado_nuevo, sim1_estado = c.s1, sim2_estado = c.s2
      from _rc_calc c
     where d.id = c.id
       and (c.estado_ant is distinct from c.estado_nuevo or c.s1_ant is distinct from c.s1 or c.s2_ant is distinct from c.s2);

    return v_resumen;
end;
$$;

revoke execute on function actualizar_estados_rc(boolean) from public, anon;
grant  execute on function actualizar_estados_rc(boolean) to authenticated, service_role;


-- ── 3d. Tickets de Zammad: buscar la línea solo en lineas ─────────
create or replace function _linea_por_iccid(p_iccid text)
returns table (tabla text, id bigint, numero text, iccid text, estado text, rc_codigo text, sim_slot text)
language sql
stable
set search_path = public
as $$
    select 'lineas'::text, l.id, l.numero, l.iccid, l.estado, l.rc_codigo, l.sim_slot
      from lineas l where clave_iccid(l.iccid) = clave_iccid(p_iccid)
     order by (l.estado = 'asignada') desc, l.id
     limit 1;
$$;
revoke execute on function _linea_por_iccid(text) from public, anon;

commit;

notify pgrst, 'reload schema';


-- ── 4. Recalcular y mostrar el resultado ──────────────────────────
select refresh_lineas_estado();

select count(*)                                                                     as total_lineas,
       count(*) filter (where estado <> 'desactivada' and not linea_inactiva and not backup) as activas,
       count(*) filter (where estado <> 'desactivada' and not linea_inactiva and backup)     as backup,
       count(*) filter (where estado = 'desactivada' or linea_inactiva)                      as desactivadas,
       (select count(*) from lineas_legado_respaldo)                                          as respaldo_legado,
       (select string_agg(p.proname, ', ') from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
        where p.prosrc ilike '%lineas_legado%' and p.prosrc not ilike '%lineas_legado_respaldo%') as funciones_que_aun_usan_legado
  from lineas;
