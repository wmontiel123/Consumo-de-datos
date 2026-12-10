-- Paraguay está fijo en UTC-3 desde octubre de 2024; la base todavía tiene el horario viejo
-- (UTC-4 en invierno), así que se usa el desfase fijo.

-- Fin del día (hora de Paraguay)
create or replace function _fin_del_dia(p_fecha date)
returns timestamptz language sql stable as $$
    select ((coalesce(p_fecha, (now() at time zone interval '-03:00')::date) + 1)::timestamp
            at time zone interval '-03:00')
$$;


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

select _fin_del_dia('2026-08-19') as fin_19_agosto_debe_ser_03hs_utc;
