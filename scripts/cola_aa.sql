-- ════════════════════════════════════════════════════════════════
-- Cola de Automation Anywhere para las solicitudes de activar / desactivar líneas
--
-- La Edge Function "cola-aa" agrega un ítem en la cola del Control Room por cada
-- solicitud activar_linea / desactivar_linea y lo registra acá (una fila por solicitud,
-- así nunca se manda dos veces). Si el envío falla queda estado 'error' y se reintenta
-- en el próximo llamado.
-- La web (admin) la lee para mostrar el estado en Activaciones.
-- Ejecutar en el SQL Editor de Supabase.
-- ════════════════════════════════════════════════════════════════
create table if not exists cola_aa (
    id            bigint generated always as identity primary key,
    solicitud_id  bigint not null unique references solicitudes(id) on delete cascade,
    estado        text   not null default 'pendiente' check (estado in ('pendiente', 'enviado', 'error')),
    workitem_id   text,
    ticket        text,
    datos         jsonb,
    error         text,
    intentos      int    not null default 0,
    creado_en     timestamptz not null default now(),
    enviado_en    timestamptz
);

alter table cola_aa enable row level security;
drop policy if exists cola_aa_admin_lee on cola_aa;
create policy cola_aa_admin_lee on cola_aa for select to authenticated
    using ((select app_rol()) = 'admin');

notify pgrst, 'reload schema';
