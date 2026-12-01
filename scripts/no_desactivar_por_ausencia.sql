-- ════════════════════════════════════════════════════════════════
-- Una línea que NO viene en un reporte ya no se marca desactivada.
--
-- Antes el cargador, al procesar un reporte, marcaba "desactivado" a toda línea
-- de esa telefonía (y tipo M2M / con número) que no figuraba en el archivo. Como
-- los reportes a veces llegan incompletos (ej. Tigo M2M 30/11: 349 líneas contra
-- 814 del día anterior), líneas en uso quedaban desactivadas.
--
-- Ahora:
--   1. consumo_sim: no se puede pasar una fila a 'desactivado' salvo que el último
--      reporte de esa línea sea Personal con "backup" en la observación (eso sí lo
--      informa el operador). Vale para el cargador ya instalado: no hace falta
--      reinstalarlo.
--   2. sim_estados: el cargador ('script') no puede registrar 'desactivado' para
--      una línea que no vino en el reporte de ese día.
--   3. Se corrige lo ya cargado: las filas desactivadas por ausencia vuelven a
--      activo / sin_consumo según su último reporte, y se quitan del historial los
--      "Desactivado" por ausencia (antes se copian a sim_estados_respaldo_ausencia).
--   4. Se recalculan las vistas y los estados de los RC.
--
-- Activar / desactivar una línea queda manual (inventario). Sigue igual la
-- reactivación automática de una línea desactivada que vuelve a consumir.
--
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

-- ── Clave de línea: número, o ICCID si es M2M / sin número ─────────
create or replace function _clave_linea_consumo(p_numero text, p_imei text)
returns text language sql immutable as $$
    select case when upper(trim(coalesce(p_numero, ''))) not in ('', 'M2M')
                then trim(p_numero) else trim(p_imei) end
$$;

-- ¿El último reporte de esta línea es Personal + "backup"?
create or replace function _ultimo_reporte_es_backup(p_numero text, p_imei text)
returns boolean language sql stable set search_path = public as $$
    select coalesce((
        select c.telefonia = 'Personal' and coalesce(c.observacion, '') ilike '%backup%'
          from consumo_sim c
         where (upper(trim(coalesce(p_numero, ''))) not in ('', 'M2M') and c.numero = p_numero)
            or (upper(trim(coalesce(p_numero, ''))) in ('', 'M2M') and c.imei = p_imei)
         order by c.fecha_consumo desc nulls last, c.id desc
         limit 1), false)
$$;


-- ── 1. consumo_sim: no desactivar por ausencia ─────────────────────
create or replace function trg_consumo_no_desactivar_por_ausencia()
returns trigger language plpgsql set search_path = public as $$
begin
    if new.estado = 'desactivado' and old.estado is distinct from 'desactivado'
       and not _ultimo_reporte_es_backup(new.numero, new.imei) then
        new.estado          := old.estado;
        new.estado_operador := old.estado_operador;
    end if;
    return new;
end;
$$;

drop trigger if exists consumo_no_desactivar_por_ausencia on consumo_sim;
create trigger consumo_no_desactivar_por_ausencia
    before update of estado, estado_operador on consumo_sim
    for each row execute function trg_consumo_no_desactivar_por_ausencia();


-- ── 2. sim_estados: sin "Desactivado" para líneas que no vinieron ──
create or replace function trg_sim_estados_no_desactivar_por_ausencia()
returns trigger language plpgsql set search_path = public as $$
begin
    if new.estado = 'desactivado' and new.usuario = 'script'
       and not exists (
            select 1 from consumo_sim c
             where c.fecha_consumo = new.fecha_consumo
               and ((new.numero is not null and c.numero = new.numero)
                 or (new.imei   is not null and c.imei   = new.imei))) then
        return null;   -- no se inserta
    end if;
    return new;
end;
$$;

drop trigger if exists sim_estados_no_desactivar_por_ausencia on sim_estados;
create trigger sim_estados_no_desactivar_por_ausencia
    before insert on sim_estados
    for each row execute function trg_sim_estados_no_desactivar_por_ausencia();


-- ── 3a. Historial: respaldar y quitar los "Desactivado" por ausencia ──
create table if not exists sim_estados_respaldo_ausencia as
    select * from sim_estados where false;

insert into sim_estados_respaldo_ausencia
select s.* from sim_estados s
 where s.estado = 'desactivado' and s.usuario = 'script'
   and not exists (
        select 1 from consumo_sim c
         where c.fecha_consumo = s.fecha_consumo
           and ((s.numero is not null and c.numero = s.numero)
             or (s.imei   is not null and c.imei   = s.imei)))
   and not exists (select 1 from sim_estados_respaldo_ausencia r where r.id = s.id);

delete from sim_estados s
 using sim_estados_respaldo_ausencia r
 where r.id = s.id;

alter table sim_estados_respaldo_ausencia enable row level security;   -- sin políticas: solo service_role


-- ── 3b. consumo_sim: volver al estado del último reporte ───────────
-- (Personal no se toca: todas sus filas desactivadas son por "backup")
with afectadas as (
    select distinct _clave_linea_consumo(numero, imei) as k
      from consumo_sim
     where estado = 'desactivado' and telefonia <> 'Personal'
), ult as (
    select distinct on (k) k, consumo_mb
      from (select _clave_linea_consumo(c.numero, c.imei) as k, c.consumo_mb, c.fecha_consumo, c.id
              from consumo_sim c
             where c.telefonia <> 'Personal'
               and _clave_linea_consumo(c.numero, c.imei) in (select k from afectadas)) x
     order by k, fecha_consumo desc nulls last, id desc
)
update consumo_sim c
   set estado          = case when coalesce(u.consumo_mb, 0) > 0 then 'activo' else 'sin_consumo' end,
       estado_operador = case when c.estado_operador = 'desactivado' then null else c.estado_operador end
  from ult u
 where c.estado = 'desactivado' and c.telefonia <> 'Personal'
   and _clave_linea_consumo(c.numero, c.imei) = u.k;


-- ── 4. Recalcular vistas y estados de los RC ───────────────────────
select refresh_lineas_estado();

-- Resultado
select (select count(*) from sim_estados_respaldo_ausencia)                     as historial_quitado,
       (select count(*) from consumo_sim where estado = 'desactivado' and telefonia <> 'Personal') as desactivadas_no_personal;
