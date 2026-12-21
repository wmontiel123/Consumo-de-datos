-- ════════════════════════════════════════════════════════════════
-- Cambiar la contraseña estando logueado
--
-- cambiar_mi_password(actual, nueva) → { ok, error?, sesiones_cerradas? }
--   · El usuario sale del JWT (auth.uid()), nunca de un parámetro.
--   · Pide la contraseña actual. Los fallos cuentan en intentos_login, con el
--     mismo bloqueo que el login (5 fallos en 15 minutos).
--   · Mismas reglas que el reseteo: 12 a 128 caracteres, letras, números y un
--     símbolo, que no contenga el usuario y que no sea la misma de antes.
--   · Cierra las otras sesiones abiertas de ese usuario (la actual sigue).
--   · Queda registrado en auditoria_seguridad ('password_cambiada').
--
-- Devuelve el error en el JSON en lugar de lanzar una excepción, para que el
-- intento fallido quede guardado (una excepción desharía el insert).
-- ════════════════════════════════════════════════════════════════
create or replace function cambiar_mi_password(p_actual text, p_nueva text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
    u          usuarios_app;
    v_hdr      json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
    v_ip       text := nullif(split_part(coalesce(v_hdr ->> 'x-forwarded-for', ''), ',', 1), '');
    v_sesion   uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    v_desde    timestamptz;
    v_cerradas int := 0;
begin
    select * into u from usuarios_app where auth_id = auth.uid() and activo is true for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'SIN_SESION'); end if;

    v_desde := greatest(now() - interval '15 minutes', coalesce(u.password_cambiado_en, '-infinity'));
    if (select count(*) from intentos_login
         where usuario = lower(u.usuario) and not exito and fecha > v_desde) >= 5 then
        return jsonb_build_object('ok', false, 'error', 'BLOQUEADO');
    end if;

    if u.password_hash is null or p_actual is null
       or u.password_hash <> crypt(p_actual, u.password_hash) then
        insert into intentos_login (usuario, exito, ip) values (lower(u.usuario), false, v_ip);
        insert into auditoria_seguridad (evento, usuario, detalle, ip)
        values ('cambio_password_fallido', u.usuario, '{}'::jsonb, v_ip);
        return jsonb_build_object('ok', false, 'error', 'ACTUAL_INCORRECTA');
    end if;

    if p_nueva is null or char_length(p_nueva) < 12 or char_length(p_nueva) > 128
       or p_nueva !~ '[A-Za-z]' or p_nueva !~ '[0-9]' or p_nueva !~ '[^A-Za-z0-9]' then
        return jsonb_build_object('ok', false, 'error', 'PASSWORD_DEBIL');
    end if;
    if position(lower(u.usuario) in lower(p_nueva)) > 0 then
        return jsonb_build_object('ok', false, 'error', 'PASSWORD_CONTIENE_USUARIO');
    end if;
    if u.password_hash = crypt(p_nueva, u.password_hash) then
        return jsonb_build_object('ok', false, 'error', 'PASSWORD_REPETIDA');
    end if;

    update usuarios_app
       set password_hash = crypt(p_nueva, gen_salt('bf', 12)),
           password_cambiado_en = now()
     where id = u.id;

    -- Cerrar las otras sesiones (la que hizo el cambio sigue abierta)
    delete from auth.sessions where user_id = u.auth_id and id is distinct from v_sesion;
    get diagnostics v_cerradas = row_count;

    insert into auditoria_seguridad (evento, usuario, detalle, ip)
    values ('password_cambiada', u.usuario, jsonb_build_object('sesiones_cerradas', v_cerradas), v_ip);
    return jsonb_build_object('ok', true, 'sesiones_cerradas', v_cerradas);
end;
$$;

revoke all     on function cambiar_mi_password(text, text) from public, anon;
grant  execute on function cambiar_mi_password(text, text) to authenticated;

notify pgrst, 'reload schema';
