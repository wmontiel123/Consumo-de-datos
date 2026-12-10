-- ════════════════════════════════════════════════════════════════
-- Vista Líneas (menú Consumo SIM) con las líneas de operadoras sin reportes.
--
-- vista_lineas_estado solo mostraba líneas que alguna vez vinieron en un reporte
-- de consumo, así que las de VOX (de VOX no se carga ningún reporte) no aparecían.
-- Ahora se suman las líneas del inventario de las telefonías que no tienen
-- reportes (hoy solo VOX): consumo 0, sin última fecha, con su RC y regional.
-- La app las muestra activas salvo que estén desactivadas en el inventario.
--
-- Se conservan las mismas columnas y tipos; no hace falta cambiar la web.
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

create or replace view vista_lineas_estado as
with disp as (
    select distinct on (d.key) d.key, d.codigo as rc, d.regional
    from (
        select trim(sim1_num)  as key, codigo, regional from dispositivos_ande
         where upper(trim(coalesce(sim1_num, ''))) not in ('', 'M2M')
        union all
        select trim(sim2_num),  codigo, regional from dispositivos_ande
         where upper(trim(coalesce(sim2_num, ''))) not in ('', 'M2M')
        union all
        select trim(sim1_imei), codigo, regional from dispositivos_ande
         where trim(coalesce(sim1_imei, '')) <> ''
        union all
        select trim(sim2_imei), codigo, regional from dispositivos_ande
         where trim(coalesce(sim2_imei, '')) <> ''
    ) d
    where d.key is not null and d.key <> ''
    order by d.key
), tel_con_reporte as (
    select distinct lower(trim(telefonia)) as t from lineas_estado_mv where telefonia is not null
)
select
    l.numero,
    l.imei,
    l.telefonia,
    l.estado_operador,
    l.observacion,
    l.ultima_fecha,
    nullif(coalesce(disp.rc, ''), '')       as rc,        -- null (no '') sin RC: al ordenar queda al final
    nullif(coalesce(disp.regional, ''), '') as regional,
    coalesce(m.mb, 0)           as consumo_mes_mb,
    l.consumo_total_mb,
    p.plan_disponible_mb,
    p.plan_fecha
from lineas_estado_mv l
left join lineas_mes_mv m
       on m.linea_key = l.linea_key
      and m.mes = date_trunc('month', current_date)::date
left join disp on disp.key = l.linea_key
left join lineas_plan_mv p on p.linea_key = l.linea_key

union all

-- Líneas del inventario de telefonías sin reportes de consumo (VOX)
select
    (case when upper(trim(coalesce(i.numero, ''))) in ('', 'M2M') then 'M2M' else trim(i.numero) end)::text,
    nullif(trim(coalesce(i.iccid, '')), '')::text,
    (case when upper(trim(i.telefonia)) = 'VOX' then 'Vox' else initcap(trim(i.telefonia)) end)::text,
    null::text,
    coalesce(nullif(trim(i.observacion), ''), 'Sin reporte de consumo')::text,
    null::date,
    nullif(trim(coalesce(i.rc_codigo, '')), '')::text,
    nullif(coalesce(d.regional, ''), '')::text,
    0::numeric,
    0::numeric,
    i.saldo_mb::numeric,
    i.saldo_fecha::date
from lineas i
left join lateral (
    select regional from dispositivos_ande where codigo = i.rc_codigo limit 1
) d on true
where trim(coalesce(i.telefonia, '')) <> ''
  and lower(trim(i.telefonia)) not in (select t from tel_con_reporte);

notify pgrst, 'reload schema';

-- Resultado: tiene que aparecer VOX con sus líneas del inventario
select telefonia, count(*) as lineas from vista_lineas_estado group by telefonia order by telefonia;
