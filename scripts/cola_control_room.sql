-- ════════════════════════════════════════════════════════════════
-- Cola del Control Room (Automation Anywhere) para las líneas M2M aprobadas
--
--  · configuracion_aa : dirección, usuario y cola. La API key se guarda cifrada en Supabase Vault:
--    se carga desde la web (admin) y ninguna función de la web la devuelve.
--  · gestiones_lineas : se agrega cuándo se cargó en la cola y el ID del ítem.
-- Solo la Edge Function "cola-control-room" (service_role) usa estas funciones.
-- Ejecutar TODO junto en el SQL Editor, después de gestiones_lineas.sql. Se puede repetir.
-- ════════════════════════════════════════════════════════════════
create extension if not exists supabase_vault with schema vault;

alter table gestiones_lineas add column if not exists workitem_id text;
alter table gestiones_lineas add column if not exists cargado_en  timestamptz;

create table if not exists configuracion_aa (
    id              int primary key default 1 check (id = 1),
    url             text not null,
    usuario         text not null,
    cola_id         text,
    clave_secreto   uuid not null,          -- id del secreto en vault.secrets
    clave_en        timestamptz not null default now(),
    actualizado_por text,
    actualizado_en  timestamptz not null default now()
);
alter table configuracion_aa enable row level security;   -- sin políticas: nadie la lee desde la web
revoke all on configuracion_aa from anon, authenticated;

-- p_clave null = conservar la que está. Si cambia la dirección o el usuario hay que cargarla de
-- nuevo, así nadie puede mandar la clave guardada a otro servidor.
create or replace function guardar_configuracion_aa(
    p_url text, p_usuario text, p_cola text, p_clave text, p_por text
) returns void
language plpgsql security definer set search_path = public as $$
declare c configuracion_aa; v_secreto uuid;
begin
    select * into c from configuracion_aa where id = 1 for update;
    if p_clave is null and (c.id is null or c.url <> p_url or c.usuario <> p_usuario) then
        raise exception 'FALTA_CLAVE' using errcode = 'P0001';
    end if;
    v_secreto := c.clave_secreto;
    if p_clave is not null then
        if v_secreto is not null and exists (select 1 from vault.secrets where id = v_secreto) then
            perform vault.update_secret(v_secreto, p_clave);
        else
            v_secreto := vault.create_secret(p_clave, 'aa_api_key_' || gen_random_uuid(), 'API key del Control Room');
        end if;
    end if;
    insert into configuracion_aa (id, url, usuario, cola_id, clave_secreto, actualizado_por)
    values (1, p_url, p_usuario, p_cola, v_secreto, p_por)
    on conflict (id) do update
       set url = excluded.url, usuario = excluded.usuario, cola_id = excluded.cola_id,
           clave_secreto = excluded.clave_secreto,
           clave_en = case when p_clave is null then configuracion_aa.clave_en else now() end,
           actualizado_por = excluded.actualizado_por, actualizado_en = now();
    insert into auditoria_seguridad (evento, usuario, detalle)
    values ('configuracion_aa', p_por,
            jsonb_build_object('url', p_url, 'usuario_aa', p_usuario, 'cola', p_cola, 'cambio_clave', p_clave is not null));
end;
$$;

create or replace function leer_configuracion_aa() returns jsonb
language sql stable security definer set search_path = public as $$
    select jsonb_build_object('url', c.url, 'usuario', c.usuario, 'cola_id', c.cola_id, 'clave_en', c.clave_en,
                              'clave', (select decrypted_secret from vault.decrypted_secrets where id = c.clave_secreto))
      from configuracion_aa c where c.id = 1
$$;
revoke all on function guardar_configuracion_aa(text, text, text, text, text) from public, anon, authenticated;
revoke all on function leer_configuracion_aa()                                from public, anon, authenticated;
grant execute on function guardar_configuracion_aa(text, text, text, text, text) to service_role;
grant execute on function leer_configuracion_aa()                                to service_role;

-- La cola ya no se pide por REST: si algo sigue llamando a "siguiente" recibe este aviso,
-- así una línea no se procesa dos veces. "resultado" sigue funcionando igual.
create or replace function bot_siguiente_gestion() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
    raise exception 'Las lineas ahora se toman de la cola del Control Room';
end;
$$;
drop function if exists reintentar_gestion_bot(bigint);

notify pgrst, 'reload schema';
