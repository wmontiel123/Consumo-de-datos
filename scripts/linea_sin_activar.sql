-- ════════════════════════════════════════════════════════════════
-- Líneas "Sin activar": una línea Disponible (stock) no cuenta como activa
-- hasta que alguien la active a mano (activa_manual) o le asigne un RC.
--
-- Mismo criterio que la web (estadoOperativoLinea en app.js):
--   desactivada                                  → inactiva
--   disponible, sin backup, sin activar a mano    → sin_activar
--     (o marcada como línea inactiva)
--   asignada marcada como línea inactiva          → inactiva
--   backup                                        → backup
--   resto                                         → activa
--
-- Cambia: el estado del histórico (trigger y tramos abiertos), resumen_lineas_fechas
-- (nueva columna sin_activar) y cerrar_mes (no cuenta las sin activar).
--
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

alter table lineas_historico drop constraint if exists lineas_historico_estado_check;
alter table lineas_historico add constraint lineas_historico_estado_check
    check (estado in ('activa', 'inactiva', 'backup', 'sin_activar'));

create or replace function _estado_historico(p_estado text, p_inactiva boolean, p_backup boolean, p_activa_manual timestamptz)
returns text language sql immutable as $$
    select case when p_estado = 'desactivada' then 'inactiva'
                when p_estado = 'disponible' and not coalesce(p_backup, false)
                     and (coalesce(p_inactiva, false) or p_activa_manual is null) then 'sin_activar'
                when coalesce(p_inactiva, false) then 'inactiva'
                when coalesce(p_backup, false) then 'backup'
                else 'activa' end
$$;


-- ── Trigger: ahora también mira la activación manual ──────────────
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

    v_est := _estado_historico(new.estado, new.linea_inactiva, new.backup, new.activa_manual);

    if tg_op = 'UPDATE'
       and v_est = _estado_historico(old.estado, old.linea_inactiva, old.backup, old.activa_manual)
       and new.telefonia is not distinct from old.telefonia
       and new.numero    is not distinct from old.numero
       and new.iccid     is not distinct from old.iccid
       and new.rc_codigo is not distinct from old.rc_codigo then
        return new;
    end if;

    update lineas_historico set hasta = now() where linea_id = new.id and hasta is null;
    insert into lineas_historico (linea_id, numero, iccid, telefonia, rc_codigo, estado, desde, origen, usuario)
    values (new.id, new.numero, new.iccid, new.telefonia, new.rc_codigo, v_est, now(), 'inventario',
            coalesce((select app_usuario()), 'sistema'));
    return new;
end;
$$;

drop function if exists _estado_historico(text, boolean, boolean);


-- ── Tramos abiertos: pasar al estado nuevo ────────────────────────
-- Si el tramo viene de los reportes (antes del 21/11) se corta el 21/11 y se abre
-- uno nuevo; si es del inventario, se le cambia el estado.
do $$
declare
    v_corte timestamptz := '2026-11-21 03:00:00+00';
begin
    create temp table _cambio on commit drop as
    select h.id, h.linea_id, h.desde, _estado_historico(l.estado, l.linea_inactiva, l.backup, l.activa_manual) as nuevo
      from lineas_historico h
      join lineas l on l.id = h.linea_id
     where h.hasta is null
       and h.estado <> _estado_historico(l.estado, l.linea_inactiva, l.backup, l.activa_manual);

    update lineas_historico h set hasta = v_corte
      from _cambio c where h.id = c.id and c.desde < v_corte;
    insert into lineas_historico (linea_id, numero, iccid, telefonia, rc_codigo, estado, desde, origen, usuario)
    select l.id, l.numero, l.iccid, l.telefonia, l.rc_codigo, c.nuevo, v_corte, 'inventario', 'sistema'
      from _cambio c join lineas l on l.id = c.linea_id
     where c.desde < v_corte;

    update lineas_historico h set estado = c.nuevo
      from _cambio c where h.id = c.id and c.desde >= v_corte;
end $$;


-- ── Resumen por fecha con la columna sin_activar ──────────────────
drop function if exists resumen_lineas_fechas(date[]);
create function resumen_lineas_fechas(p_fechas date[])
returns table (fecha date, telefonia text, activas int, inactivas int, backup int, sin_activar int)
language sql
stable
security definer
set search_path = public
as $$
    select f.fecha,
           coalesce(nullif(trim(h.telefonia), ''), 'Sin telefonía'),
           count(*) filter (where h.estado = 'activa')::int,
           count(*) filter (where h.estado = 'inactiva')::int,
           count(*) filter (where h.estado = 'backup')::int,
           count(*) filter (where h.estado = 'sin_activar')::int
      from unnest(p_fechas) as f(fecha)
      join lineas_historico h
        on h.desde < _fin_del_dia(f.fecha)
       and (h.hasta is null or h.hasta >= _fin_del_dia(f.fecha))
     where _historico_permitido()
     group by 1, 2
     order by 1, 2;
$$;
revoke execute on function resumen_lineas_fechas(date[]) from public, anon;
grant  execute on function resumen_lineas_fechas(date[]) to authenticated, service_role;


-- ── cerrar_mes: mismo criterio ────────────────────────────────────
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
               _estado_historico(estado, linea_inactiva, backup, activa_manual) as est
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

    delete from cierres_mensuales_lineas where mes = v_mes;
    insert into cierres_mensuales_lineas (mes, linea_id, numero, iccid, telefonia, tipo, rc_codigo)
    select v_mes, id, numero, iccid, telefonia,
           case when creado_por = 'carga legado' then 'legado' else 'activado' end,
           rc_codigo
      from lineas
     where _estado_historico(estado, linea_inactiva, backup, activa_manual) = 'activa';

    return to_jsonb(v_fila);
end;
$$;

revoke execute on function cerrar_mes(date, boolean) from public, anon;
grant  execute on function cerrar_mes(date, boolean) to authenticated, service_role;

select cerrar_mes(date_trunc('month', now() at time zone interval '-03:00')::date, true);

notify pgrst, 'reload schema';

-- Resultado: cantidades de hoy por telefonía
select * from resumen_lineas_fechas(array[(now() at time zone interval '-03:00')::date]);
