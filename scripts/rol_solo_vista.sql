-- ═══════════════════════════════════════════════════════════
-- Rol "solo_vista": ve lo mismo que un viewer (usuarios de la ANDE) pero no puede hacer solicitudes.
--
-- · app_rol() lo informa como 'viewer', así hereda todos los permisos de lectura actuales y futuros
--   sin tocar cada política. No escribe nada: eso ya es solo de admin.
-- · Un trigger en solicitudes rechaza cualquier pedido suyo, venga de la web o de una Edge Function.
-- · mi_perfil() y el login devuelven el rol real, para que la web oculte los botones.
--
-- Ejecutar TODO junto en el SQL Editor de Supabase (se puede repetir).
-- ═══════════════════════════════════════════════════════════

begin;

-- ── 1. Admitir el rol nuevo (reemplaza el check de la columna rol, si lo hay) ──
do $$
declare c record;
begin
    for c in
        select con.conname
          from pg_constraint con
         where con.conrelid = 'public.usuarios_app'::regclass and con.contype = 'c'
           and con.conkey = array[(select a.attnum from pg_attribute a
                                    where a.attrelid = con.conrelid and a.attname = 'rol')]
    loop
        execute format('alter table public.usuarios_app drop constraint %I', c.conname);
    end loop;
end $$;
alter table usuarios_app add constraint usuarios_app_rol_check check (rol in ('viewer', 'admin', 'solo_vista'));

-- ── 2. Permisos de lectura: los mismos que viewer ──
create or replace function app_rol() returns text
language sql stable security definer set search_path = public as $$
    select case when rol = 'solo_vista' then 'viewer' else rol end
      from usuarios_app where auth_id = auth.uid() and activo is true
$$;
revoke all on function app_rol() from public, anon;
grant execute on function app_rol() to authenticated;

-- ── 3. No puede crear solicitudes ──
create or replace function solicitudes_bloquear_solo_vista() returns trigger
language plpgsql security definer set search_path = public as $$
begin
    if exists (select 1 from usuarios_app
                where rol = 'solo_vista'
                  and (usuario = new.usuario or auth_id = auth.uid())) then
        raise exception 'Tu usuario es de solo vista: no puede hacer solicitudes';
    end if;
    return new;
end;
$$;
revoke all on function solicitudes_bloquear_solo_vista() from public, anon, authenticated;
drop trigger if exists trg_solicitudes_solo_vista on solicitudes;
create trigger trg_solicitudes_solo_vista before insert on solicitudes
    for each row execute function solicitudes_bloquear_solo_vista();

commit;
notify pgrst, 'reload schema';

-- Resultado: usuarios por rol
select usuario, rol, activo from usuarios_app order by rol, usuario;

-- Para pasar un usuario a solo vista (después de publicar la web):
--   update usuarios_app set rol = 'solo_vista' where usuario = 'nombre';
