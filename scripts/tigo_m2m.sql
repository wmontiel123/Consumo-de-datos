-- ═══════════════════════════════════════════════════════════
-- Tigo M2M y Tigo Convencional por separado.
--
-- No cambia ningún dato: la telefonía guardada sigue siendo "Tigo". El tipo se deduce de la línea:
--   Tigo M2M           número "M2M", o sin número y con ICCID de la serie M2M (895950404…)
--   Tigo Convencional  el resto
-- La web usa la misma regla (tipoTelefonia en app.js).
--
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- Requiere historico_viewer.sql y gestiones_lineas.sql ya instalados.
-- ═══════════════════════════════════════════════════════════

create or replace function tipo_telefonia(p_telefonia text, p_numero text, p_iccid text) returns text
language sql immutable as $$
    select case
        when lower(trim(p_telefonia)) is distinct from 'tigo' then p_telefonia
        when lower(trim(p_numero)) = 'm2m'
          or (coalesce(trim(p_numero), '') = '' and trim(p_iccid) like '895950404%') then 'Tigo M2M'
        else 'Tigo Convencional'
    end
$$;
grant execute on function tipo_telefonia(text, text, text) to authenticated, service_role;


-- ── Consumo: total y MB por día y telefonía (gráfico y total de la pestaña Consumo) ──
create or replace function consumo_diario_telefonia(
    p_telefonia text    default null,
    p_estados   text[]  default null,
    p_desde     date    default null,
    p_hasta     date    default null,
    p_numeros   text[]  default null,
    p_imeis     text[]  default null,
    p_num_like  text    default null
) returns json
language sql stable
as $$
    with d as (
        select c.fecha_consumo as fecha,
               tipo_telefonia(c.telefonia, c.numero, c.imei) as telefonia,
               sum(coalesce(c.consumo_mb, 0)) as total_mb
        from consumo_sim c
        where (p_telefonia is null
               or (c.telefonia = case when p_telefonia like 'Tigo %' then 'Tigo' else p_telefonia end
                   and (p_telefonia not like 'Tigo %'
                        or tipo_telefonia(c.telefonia, c.numero, c.imei) = p_telefonia)))
          and (p_desde     is null or c.fecha_consumo >= p_desde)
          and (p_hasta     is null or c.fecha_consumo <= p_hasta)
          and (p_estados   is null or c.estado = any(p_estados))
          and (p_num_like  is null or c.numero ilike '%' || p_num_like || '%'
                                   or c.imei   ilike '%' || p_num_like || '%')
          and ((p_numeros is null and p_imeis is null)
               or c.numero = any(coalesce(p_numeros, '{}'))
               or c.imei   = any(coalesce(p_imeis,   '{}')))
        group by 1, 2
    )
    select json_build_object(
        'total_mb',  coalesce((select sum(total_mb) from d), 0),
        'historico', coalesce((select json_agg(d order by d.fecha, d.telefonia) from d), '[]'::json));
$$;
revoke execute on function consumo_diario_telefonia(text, text[], date, date, text[], text[], text) from public, anon;
grant  execute on function consumo_diario_telefonia(text, text[], date, date, text[], text[], text) to authenticated, service_role;


-- ── Histórico de líneas: cantidades por telefonía, con Tigo separado ──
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
revoke execute on function resumen_lineas_fechas(date[]) from public, anon;
grant  execute on function resumen_lineas_fechas(date[]) to authenticated, service_role;


-- ── Gestiones: al bot van solo las Tigo M2M ──
-- (una Tigo convencional todavía sin número va por mail, antes iba al bot)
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

notify pgrst, 'reload schema';

-- Resultado: líneas de Tigo del inventario por tipo
select tipo_telefonia(telefonia, numero, iccid) as tipo, count(*) as lineas
  from lineas where telefonia = 'Tigo' group by 1 order by 1;
