-- ════════════════════════════════════════════════════════════════
-- Cierre mensual del inventario de SIM (Legados / Activados / Total activos).
--
-- cierres_mensuales guarda una fila por mes:
--   · legados   = líneas activas del inventario cargadas como "carga legado" (ITEM 1)
--   · activados = el resto de las líneas activas (ITEM 3)
--   · backup    = líneas backup (no cuentan en el total)
--   Activa = igual que en la web: ni desactivada, ni inactiva, ni backup.
--
-- cerrar_mes(mes) saca la foto del inventario en ese momento y la guarda para ese
-- mes. pg_cron la corre sola el día 1 a las 00:05 (hora de Paraguay) para el mes
-- que terminó. Desde la web (Inventario → Cierre mensual) un admin puede:
--   · actualizar el mes en curso (foto parcial; el cierre automático la reemplaza),
--   · cargar o corregir un mes a mano (ej. meses anteriores al sistema).
--
-- Solo los admin ven y editan esta tabla.
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

create table if not exists cierres_mensuales (
    mes             date primary key check (extract(day from mes) = 1),
    legados         int  not null default 0 check (legados   >= 0),
    activados       int  not null default 0 check (activados >= 0),
    backup          int           check (backup >= 0),
    por_telefonia   jsonb,
    fuente          text not null default 'carga manual',
    nota            text,
    actualizado_por text,
    actualizado_en  timestamptz not null default now()
);

alter table cierres_mensuales enable row level security;

drop policy if exists cierres_admin_leer     on cierres_mensuales;
drop policy if exists cierres_admin_insertar on cierres_mensuales;
drop policy if exists cierres_admin_editar   on cierres_mensuales;
drop policy if exists cierres_admin_borrar   on cierres_mensuales;
create policy cierres_admin_leer     on cierres_mensuales for select to authenticated using ((select app_rol()) = 'admin');
create policy cierres_admin_insertar on cierres_mensuales for insert to authenticated with check ((select app_rol()) = 'admin');
create policy cierres_admin_editar   on cierres_mensuales for update to authenticated
    using ((select app_rol()) = 'admin') with check ((select app_rol()) = 'admin');
create policy cierres_admin_borrar   on cierres_mensuales for delete to authenticated using ((select app_rol()) = 'admin');

revoke all on cierres_mensuales from anon;
grant select, insert, update, delete on cierres_mensuales to authenticated;


-- ── Foto del inventario para un mes ───────────────────────────────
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

    return to_jsonb(v_fila);
end;
$$;

revoke execute on function cerrar_mes(date, boolean) from public, anon;
grant  execute on function cerrar_mes(date, boolean) to authenticated, service_role;


-- ── Cierre automático: día 1 a las 00:05 de Paraguay (03:05 UTC) ──
select cron.unschedule('cierre-mensual-inventario')
 where exists (select 1 from cron.job where jobname = 'cierre-mensual-inventario');
select cron.schedule('cierre-mensual-inventario', '5 3 1 * *', $$select cerrar_mes()$$);


-- ── Meses anteriores (solo si todavía no están cargados) ─────────
insert into cierres_mensuales (mes, legados, activados, backup, fuente, nota, actualizado_por) values
    ('2026-01-01', 1929, 1629, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-02-01', 1580, 1383, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-03-01', 1647, 1445, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-04-01', 1671, 1214, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-05-01', 1683, 1233, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-06-01', 1682, 1236, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-07-01', 1702, 1256, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-08-01', 1752, 1270, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-09-01', 1791, 1278, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-10-01', 1809, 1284, null, 'planilla', 'Cargado desde la planilla de cierres mensuales', 'sistema'),
    ('2026-11-01', 1711, 1453, 256,  'reportes de consumo',
     'SIM en los reportes de consumo al cierre (Personal 29/11, resto 30/11), sin backup', 'sistema')
on conflict (mes) do nothing;

-- Mes en curso (foto parcial; el cierre automático del 01/01 la reemplaza)
select cerrar_mes(date_trunc('month', now() at time zone interval '-03:00')::date, true);

notify pgrst, 'reload schema';

-- Resultado
select to_char(mes, 'MM/YYYY') as mes, legados, activados, legados + activados as total_activos, backup, fuente
  from cierres_mensuales order by mes;
