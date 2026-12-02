-- ⚠️ DESDE EL 02/12/2026 HAY UN SOLO INVENTARIO (scripts/unificar_inventario.sql):
--    lineas_legado ya no existe. NO volver a correr este archivo: sus funciones leen
--    lineas_legado. La versión vigente de cada función está en unificar_inventario.sql.
-- Estado de línea "Backup" en el inventario (columna Línea y tarjeta Backup).
-- Una línea marcada backup que no está desactivada se muestra como "Backup".
-- Ejecutar en el SQL Editor de Supabase.
alter table lineas        add column if not exists backup boolean not null default false;
alter table lineas_legado add column if not exists backup boolean not null default false;
notify pgrst, 'reload schema';
