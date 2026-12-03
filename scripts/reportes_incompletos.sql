-- ════════════════════════════════════════════════════════════════
-- Aviso de reportes de consumo incompletos o faltantes.
--
-- Algunos días el reporte de una operadora llega cortado (ej. Personal 02/12:
-- 249 de ~828 líneas) y el cargador sube solo lo que trae el archivo. Esta
-- función compara, para cada telefonía y día de los últimos p_dias días, la
-- cantidad de líneas cargadas con lo normal (mediana de los 14 días anteriores
-- con datos):
--   · incompleto: trae menos del 80% de lo normal.
--   · falta:      no hay ninguna línea ese día (solo días anteriores al último
--                 día cargado, para no avisar mientras llegan los de hoy).
-- Tigo M2M se cuenta aparte de Tigo (son archivos distintos).
--
-- El aviso desaparece solo cuando se carga lo que faltaba. Solo la ven los admin
-- (la web la muestra arriba del menú Consumo).
--
-- Ejecutar en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

create or replace function reportes_incompletos(p_dias int default 7)
returns table (telefonia text, fecha date, filas int, esperadas int, estado text)
language sql
stable
security definer
set search_path = public
as $$
    with conteo as (
        select case when upper(trim(coalesce(c.numero, ''))) in ('', 'M2M')
                    then c.telefonia || ' M2M' else c.telefonia end as tel,
               c.fecha_consumo as f, count(*)::int as n
          from consumo_sim c
         where c.fecha_consumo >= current_date - (p_dias + 15)
           and c.telefonia is not null
         group by 1, 2
    ), tope as (
        select max(f) as fmax from conteo
    ), dias as (
        select d::date as f
          from generate_series(current_date - p_dias, (select fmax from tope), interval '1 day') d
    ), tels as (
        select distinct tel from conteo
    ), grilla as (
        select t.tel, d.f, coalesce(c.n, 0) as n
          from tels t cross join dias d
          left join conteo c on c.tel = t.tel and c.f = d.f
    ), esperado as (
        select g.*,
               (select percentile_cont(0.5) within group (order by c.n)
                  from conteo c where c.tel = g.tel and c.f between g.f - 14 and g.f - 1) as e,
               (select count(*) from conteo c where c.tel = g.tel and c.f between g.f - 14 and g.f - 1) as dias_con_datos
          from grilla g
    )
    select tel, f, n, round(e)::int,
           case when n = 0 then 'falta' else 'incompleto' end
      from esperado
     where ((select app_rol()) = 'admin' or auth.role() = 'service_role')
       and dias_con_datos >= 3
       and e >= 20
       and n < e * 0.8
       and (n > 0 or f < (select fmax from tope))
     order by f desc, tel;
$$;

revoke execute on function reportes_incompletos(int) from public, anon;
grant  execute on function reportes_incompletos(int) to authenticated, service_role;

notify pgrst, 'reload schema';

-- Prueba (con los datos de hoy tiene que mostrar Personal 02/12 incompleto y Personal 30/11)
select * from reportes_incompletos(7);
