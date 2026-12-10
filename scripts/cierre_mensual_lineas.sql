-- ════════════════════════════════════════════════════════════════
-- Cierre mensual con detalle por línea.
--
-- cierres_mensuales_lineas guarda, para cada mes cerrado, qué líneas estaban
-- activas (ITEM 1 - Legado / ITEM 3 - Activado), con su telefonía y RC. La usa el
-- reporte "Líneas activas por mes" (Inventario → Cierre mensual → Reporte).
--
-- cerrar_mes() ahora guarda los totales Y la lista de líneas del mes. El cierre
-- automático del día 1 (pg_cron) no cambia.
--
-- Requiere scripts/cierre_mensual.sql. Solo admin.
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

create table if not exists cierres_mensuales_lineas (
    mes        date   not null references cierres_mensuales (mes) on delete cascade,
    linea_id   bigint not null,
    numero     text,
    iccid      text,
    telefonia  text,
    tipo       text   not null check (tipo in ('legado', 'activado')),
    rc_codigo  text,
    primary key (mes, linea_id)
);

alter table cierres_mensuales_lineas enable row level security;
drop policy if exists cierres_lineas_admin_leer on cierres_mensuales_lineas;
create policy cierres_lineas_admin_leer on cierres_mensuales_lineas for select to authenticated
    using ((select app_rol()) = 'admin');
revoke all on cierres_mensuales_lineas from anon, authenticated;
grant select on cierres_mensuales_lineas to authenticated;


-- ── cerrar_mes: totales + detalle de líneas activas ──────────────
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

-- Detalle del mes en curso (foto de hoy)
select cerrar_mes(date_trunc('month', now() at time zone interval '-03:00')::date, true);

notify pgrst, 'reload schema';

-- Resultado: el detalle tiene que sumar lo mismo que el total del mes
select to_char(c.mes, 'MM/YYYY') as mes, c.legados + c.activados as total_activos,
       (select count(*) from cierres_mensuales_lineas d where d.mes = c.mes) as lineas_en_detalle
  from cierres_mensuales c order by c.mes desc limit 3;
