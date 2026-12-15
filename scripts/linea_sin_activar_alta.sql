-- ════════════════════════════════════════════════════════════════
-- "Sin activar" como estado de alta de las líneas Disponibles
--
-- Una línea que se carga como Disponible entra "Sin activar" (marca linea_inactiva):
-- no cuenta como activa ni como desactivada hasta que se la activa a mano
-- (botón Activar) o se le asigna un RC. Las que entran solas desde los
-- reportes de consumo (creado_por = 'sistema') están en uso: entran activas.
-- Si a una línea activa después se le saca el RC, vuelve a Disponible activa
-- (ya no es "sin activar": eso es solo para las recién cargadas).
--
-- Reemplaza la regla anterior (disponible sin activa_manual).
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ════════════════════════════════════════════════════════════════

-- ── Estado: sin_activar = disponible + marca de línea inactiva ────
create or replace function _estado_historico(p_estado text, p_inactiva boolean, p_backup boolean, p_activa_manual timestamptz)
returns text language sql immutable as $$
    select case when p_estado = 'desactivada' then 'inactiva'
                when p_estado = 'disponible' and not coalesce(p_backup, false)
                     and coalesce(p_inactiva, false) then 'sin_activar'
                when coalesce(p_inactiva, false) then 'inactiva'
                when coalesce(p_backup, false) then 'backup'
                else 'activa' end
$$;


-- ── Alta y asignación ─────────────────────────────────────────────
create or replace function trg_lineas_sin_activar()
returns trigger
language plpgsql
as $$
begin
    if tg_op = 'INSERT' then
        -- Disponible recién cargada a mano → Sin activar
        if new.estado = 'disponible' and new.rc_codigo is null
           and coalesce(new.creado_por, '') not in ('sistema', 'carga legado') then
            new.linea_inactiva := true;
        end if;
    elsif new.estado = 'asignada' and old.estado is distinct from 'asignada'
          and coalesce(old.linea_inactiva, false) and new.linea_inactiva is not distinct from old.linea_inactiva then
        -- Se le asignó un RC a una línea sin activar → queda activa
        new.linea_inactiva := false;
    end if;
    return new;
end;
$$;

drop trigger if exists lineas_sin_activar on lineas;
create trigger lineas_sin_activar
    before insert or update on lineas
    for each row execute function trg_lineas_sin_activar();


-- ── Las Disponibles de hoy sin activar: marcarlas ─────────────────
-- (las de stock cargadas a mano; no las que entraron desde los reportes,
--  ni las que alguien ya activó a mano)
update lineas
   set linea_inactiva = true
 where estado = 'disponible'
   and not coalesce(linea_inactiva, false)
   and not coalesce(backup, false)
   and activa_manual is null
   and coalesce(creado_por, '') not in ('sistema', 'carga legado');

select cerrar_mes(date_trunc('month', now() at time zone interval '-03:00')::date, true);

-- Resultado: Disponibles por estado de la línea
select telefonia,
       count(*) filter (where linea_inactiva)     as sin_activar,
       count(*) filter (where not linea_inactiva) as disponibles_activas
  from lineas
 where estado = 'disponible'
 group by telefonia
 order by telefonia;
