// ══════════════════════════════════════════════════════════════════
// ── MEJORAS DE INTERFAZ ───────────────────────────────────────────
//  - Tarjetas de resumen arriba de cada tabla
//  - Filtros plegables y "chips" con los filtros aplicados (✕ para quitar uno)
// Se engancha a funciones de app.js (se carga después) sin cambiar su lógica.
// ══════════════════════════════════════════════════════════════════

// Ejecuta fn después de cada llamada a la función global "nombre" (también si es async)
function _despuesDe(nombre, fn) {
    const orig = window[nombre];
    if (typeof orig !== 'function') return;
    window[nombre] = function (...args) {
        const r = orig.apply(this, args);
        Promise.resolve(r).finally(() => { try { fn(...args); } catch (e) { console.warn('ui-mejoras:', e); } });
        return r;
    };
}

const _mb = v => `${formatearNumero(v)} MB`;
const _pct = (a, b) => !b ? '' : (a > 0 && a * 100 / b < 1) ? '<1%' : `${Math.round(a * 100 / b)}%`;

// ── Tarjetas de resumen ───────────────────────────────────────────

// tarjetas: [{ titulo, valor, detalle, tono }]  tono: azul | verde | rojo | naranja | gris | <telefonía>
function pintarTarjetas(contId, antesDeId, tarjetas) {
    let cont = document.getElementById(contId);
    if (!cont) {
        const ref = document.getElementById(antesDeId);
        if (!ref) return;
        cont = document.createElement('div');
        cont.id = contId;
        cont.className = 'kpi-row';
        ref.parentNode.insertBefore(cont, ref);
    }
    cont.innerHTML = tarjetas.map(t => {
        if (t.separador) return `<div class="kpi-separador">${escHtml(t.separador)}</div>`;
        const marca = TEL_MARCA[t.tono];
        const estilo = marca ? ` style="--kpi-acento:${marca.color}"` : '';
        return `<div class="kpi kpi-${marca ? 'tel' : (t.tono || 'azul')}"${estilo}>
            <div class="kpi-titulo">${escHtml(t.titulo)}</div>
            <div class="kpi-valor">${escHtml(t.valor)}</div>
            ${t.detalle ? `<div class="kpi-detalle">${escHtml(t.detalle)}</div>` : ''}
        </div>`;
    }).join('');
}

function _mayor(obj) {
    const e = Object.entries(obj).sort((a, b) => b[1] - a[1])[0];
    return e ? { clave: e[0], valor: e[1] } : null;
}

let _ultimosTotalesLineas = null;

function kpiConsumo() {
    if (vistaConsumo === 'lineas-bd') {
        const t = _ultimosTotalesLineas;
        if (!t) return pintarTarjetas('kpiConsumo', 'paginacion-info-consumo', []);
        const top = _mayor(t.porTel || {});
        return pintarTarjetas('kpiConsumo', 'paginacion-info-consumo', [
            { titulo: 'Líneas', valor: formatearNumero(t.lineas ?? 0), tono: 'azul' },
            { titulo: 'Activas', valor: formatearNumero((t.lineas ?? 0) - (t.desactivadas ?? 0)), detalle: _pct((t.lineas ?? 0) - (t.desactivadas ?? 0), t.lineas), tono: 'verde' },
            { titulo: 'Desactivadas', valor: formatearNumero(t.desactivadas ?? 0), detalle: _pct(t.desactivadas, t.lineas), tono: 'rojo' },
            { titulo: 'MB este mes', valor: _mb(t.mes), tono: 'azul' },
            { titulo: 'MB total', valor: _mb(t.total), tono: 'gris' },
            top && top.valor > 0 ? { titulo: 'Más consumo este mes', valor: top.clave, detalle: `${_mb(top.valor)} · ${_pct(top.valor, t.mes)}`, tono: top.clave } : null,
        ].filter(Boolean));
    }

    const lineas = consumosFiltrados || [];
    if (vistaConsumo === 'equipos') {
        const rcText   = (document.getElementById('filtroRCBuscar')?.value || '').trim().toLowerCase();
        const regional = (document.getElementById('filtroRCRegional')?.value || '').trim();
        const rcs = buildConsolidado(lineas).filter(x => x.rc && x.rc !== '-' &&
            (!rcText || x.rc.toLowerCase().includes(rcText)) && (!regional || x.regional === regional));
        const total = rcs.reduce((s, x) => s + (x.totalMB || 0), 0);
        const porReg = {};
        rcs.forEach(x => { porReg[x.regional || 'Sin regional'] = (porReg[x.regional || 'Sin regional'] || 0) + (x.totalMB || 0); });
        const top = _mayor(porReg);
        const sinConsumo = rcs.filter(x => !x.totalMB).length;
        return pintarTarjetas('kpiConsumo', 'paginacion-info-consumo', [
            { titulo: 'RC con datos', valor: formatearNumero(rcs.length), tono: 'azul' },
            { titulo: 'Total consumo', valor: _mb(total), tono: 'azul' },
            { titulo: 'Promedio por RC', valor: _mb(rcs.length ? total / rcs.length : 0), tono: 'gris' },
            { titulo: 'RC sin consumo', valor: formatearNumero(sinConsumo), detalle: _pct(sinConsumo, rcs.length), tono: sinConsumo ? 'naranja' : 'verde' },
            top && top.valor > 0 ? { titulo: 'Regional con más consumo', valor: top.clave, detalle: `${_mb(top.valor)} · ${_pct(top.valor, total)}`, tono: 'azul' } : null,
        ].filter(Boolean));
    }

    // Vista Consumo: una fila por línea con el total del período
    const total = lineas.reduce((s, c) => s + (parseFloat(c.consumo_mb) || 0), 0);
    const desact = lineas.filter(c => estadoSimple(estadoConsDisplay(c)) === 'desactivado').length;
    const porTel = {};
    lineas.forEach(c => { const t = c.telefonia || 'Sin dato'; porTel[t] = (porTel[t] || 0) + (parseFloat(c.consumo_mb) || 0); });
    const top = _mayor(porTel);
    pintarTarjetas('kpiConsumo', 'paginacion-info-consumo', [
        { titulo: 'Total consumo', valor: _mb(total), tono: 'azul' },
        { titulo: 'Líneas', valor: formatearNumero(lineas.length), tono: 'gris' },
        { titulo: 'Activas', valor: formatearNumero(lineas.length - desact), detalle: _pct(lineas.length - desact, lineas.length), tono: 'verde' },
        { titulo: 'Desactivadas', valor: formatearNumero(desact), detalle: _pct(desact, lineas.length), tono: 'rojo' },
        top && top.valor > 0 ? { titulo: 'Más consumo', valor: top.clave, detalle: `${_mb(top.valor)} · ${_pct(top.valor, total)}`, tono: top.clave } : null,
    ].filter(Boolean));
}

function kpiInventario() {
    const filas = typeof filasInventario === 'function' ? filasInventario() : [];
    const cuenta = e => filas.filter(l => l.estado === e).length;
    const porTel = {};
    filas.forEach(l => { const t = l.telefonia || 'Sin dato'; porTel[t] = (porTel[t] || 0) + 1; });
    pintarTarjetas('kpiInventario', 'lineasInfo', [
        { separador: 'Por estado' },
        { titulo: 'Líneas', valor: formatearNumero(filas.length), tono: 'azul' },
        { titulo: 'Asignadas', valor: formatearNumero(cuenta('asignada')), detalle: _pct(cuenta('asignada'), filas.length), tono: 'verde' },
        { titulo: 'Disponibles', valor: formatearNumero(cuenta('disponible')), detalle: _pct(cuenta('disponible'), filas.length), tono: 'naranja' },
        { titulo: 'Desactivadas', valor: formatearNumero(cuenta('desactivada')), detalle: _pct(cuenta('desactivada'), filas.length), tono: 'rojo' },
        { separador: 'Por telefonía' },
        ...Object.entries(porTel).sort((a, b) => b[1] - a[1])
            .map(([t, n]) => ({ titulo: t, valor: formatearNumero(n), detalle: _pct(n, filas.length), tono: TEL_MARCA[t] ? t : marcaTelefoniaClave(t) })),
    ]);
}
const marcaTelefoniaClave = t => Object.keys(TEL_MARCA).find(k => k.toLowerCase() === String(t).toLowerCase()) || 'gris';

function kpiActivaciones() {
    const filas = typeof filasActivaciones === 'function' ? filasActivaciones() : [];
    const hace30 = Date.now() - 30 * 86400000;
    const cuenta = fn => filas.filter(fn).length;
    pintarTarjetas('kpiActivaciones', 'activacionesInfo', [
        { titulo: 'Registros', valor: formatearNumero(filas.length), tono: 'azul' },
        { titulo: 'Altas', valor: formatearNumero(cuenta(h => h.estado_nuevo === 'alta')), tono: 'gris' },
        { titulo: 'Activaciones', valor: formatearNumero(cuenta(h => ['activo', 'asignada', 'disponible'].includes(h.estado_nuevo))), tono: 'verde' },
        { titulo: 'Desactivaciones', valor: formatearNumero(cuenta(h => String(h.estado_nuevo).startsWith('desactivad'))), tono: 'rojo' },
        { titulo: 'Últimos 30 días', valor: formatearNumero(cuenta(h => new Date(h.fecha).getTime() >= hace30)), tono: 'naranja' },
    ]);
}

function kpiHistorialSIM() {
    const filas = typeof filasHistorialSIM === 'function' ? filasHistorialSIM() : [];
    const hace30 = Date.now() - 30 * 86400000;
    const porUsuario = {};
    filas.forEach(h => { const u = h.usuario || 'Sin dato'; porUsuario[u] = (porUsuario[u] || 0) + 1; });
    const top = _mayor(porUsuario);
    pintarTarjetas('kpiHistorialSim', 'historialSimInfo', [
        { titulo: 'Cambios de SIM', valor: formatearNumero(filas.length), tono: 'azul' },
        { titulo: 'Últimos 30 días', valor: formatearNumero(filas.filter(h => new Date(h.fecha_cambio).getTime() >= hace30).length), tono: 'naranja' },
        { titulo: 'RC distintos', valor: formatearNumero(new Set(filas.map(h => h.rc_codigo)).size), tono: 'gris' },
        top ? { titulo: 'Más cambios registró', valor: top.clave, detalle: `${formatearNumero(top.valor)} cambio(s)`, tono: 'verde' } : null,
    ].filter(Boolean));
}

// ── Filtros plegables + chips de filtros aplicados ────────────────

const GRUPOS_FILTRO = {
    consumo: {
        cont: () => document.getElementById('filtrosConsumo'), plegable: true,
        aplicar: () => aplicarFiltrosConsumo(),
        campos: [['filtroTelefonia', 'Telefonía'], ['filtroEstadoConsumo', 'Estado'], ['filtroRCConsumo', 'RC'],
                 ['filtroNumConsumo', 'Nº / ICCID'], ['filtroFechaDesde', 'Desde'], ['filtroFechaHasta', 'Hasta'],
                 ['filtroObservacion', 'Observación']],
    },
    lineas: {
        cont: () => document.getElementById('filtroLineasBar'),
        aplicar: () => aplicarFiltrosLineas(),
        campos: [['filtroLineasBuscar', 'Búsqueda'], ['filtroLineasTelefonia', 'Telefonía'], ['filtroLineasEstado', 'Estado']],
    },
    rc: {
        cont: () => document.getElementById('filtroRCBar'),
        aplicar: () => aplicarFiltroRC(),
        campos: [['filtroRCBuscar', 'RC'], ['filtroRCRegional', 'Regional']],
    },
    dispositivos: {
        cont: () => document.querySelector('#tab-dispositivos .filters'), plegable: true,
        aplicar: () => aplicarFiltros(),
        campos: [['filtroRegional', 'Regional'], ['filtroCodigo', 'Código'], ['filtroSim', 'Nº SIM'],
                 ['filtroFecha', 'Fecha activación'], ['filtroEstado', 'Estado'], ['filtroTipo', 'Tipo']],
    },
};

function _valorVisible(el) {
    if (!el || !String(el.value || '').trim()) return '';
    if (el.tagName === 'SELECT') return el.selectedOptions[0]?.text || el.value;
    if (el.type === 'date') return formatearFecha(el.value);
    return el.value.trim();
}

function _plegados() {
    try { return JSON.parse(localStorage.getItem('filtrosPlegados') || '{}'); } catch { return {}; }
}
function _guardarPlegados(p) {
    try { localStorage.setItem('filtrosPlegados', JSON.stringify(p)); } catch { /* sin almacenamiento */ }
}

function prepararGrupoFiltro(clave) {
    const g = GRUPOS_FILTRO[clave];
    const cont = g.cont();
    if (!cont || cont.dataset.mejorado) return;
    cont.dataset.mejorado = '1';

    const chips = document.createElement('div');
    chips.className = 'filtros-activos';
    chips.id = 'chips-' + clave;
    cont.appendChild(chips);

    if (g.plegable) {
        const h2 = cont.querySelector('h2');
        if (h2) {
            h2.classList.add('filtros-titulo');
            h2.setAttribute('role', 'button');
            h2.setAttribute('tabindex', '0');
            h2.title = 'Mostrar u ocultar los filtros';
            h2.insertAdjacentHTML('beforeend', '<span class="filtros-contador"></span><span class="filtros-chevron" aria-hidden="true">▾</span>');
            const alternar = () => {
                const p = _plegados();
                p[clave] = !cont.classList.contains('plegado');
                cont.classList.toggle('plegado', p[clave]);
                h2.setAttribute('aria-expanded', String(!p[clave]));
                _guardarPlegados(p);
            };
            h2.addEventListener('click', alternar);
            h2.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alternar(); } });
            const plegado = !!_plegados()[clave];
            cont.classList.toggle('plegado', plegado);
            h2.setAttribute('aria-expanded', String(!plegado));
        }
    }
    pintarChips(clave);
}

function pintarChips(clave) {
    const g = GRUPOS_FILTRO[clave];
    const cont = g.cont();
    const chips = document.getElementById('chips-' + clave);
    if (!cont || !chips) return;
    const activos = g.campos
        .map(([id, etq]) => ({ id, etq, val: _valorVisible(document.getElementById(id)) }))
        .filter(x => x.val);
    chips.innerHTML = activos.map(x =>
        `<span class="chip-filtro"><span class="chip-etq">${escHtml(x.etq)}:</span> ${escHtml(x.val)}
            <button type="button" class="chip-quitar" title="Quitar este filtro" aria-label="Quitar filtro ${escHtml(x.etq)}"
                    onclick="quitarFiltro('${clave}', '${x.id}')">✕</button></span>`).join('') +
        (activos.length > 1 ? `<button type="button" class="chip-limpiar" onclick="quitarFiltro('${clave}')">Quitar todos</button>` : '');
    chips.style.display = activos.length ? '' : 'none';
    const contador = cont.querySelector('.filtros-contador');
    if (contador) contador.textContent = activos.length ? `${activos.length} activo${activos.length > 1 ? 's' : ''}` : '';
}

function quitarFiltro(clave, id) {
    const g = GRUPOS_FILTRO[clave];
    (id ? [id] : g.campos.map(c => c[0])).forEach(i => { const el = document.getElementById(i); if (el) el.value = ''; });
    g.aplicar();
}

function pintarTodosLosChips() { Object.keys(GRUPOS_FILTRO).forEach(pintarChips); }

// ── Tablas legibles en celular ────────────────────────────────────
// Cada celda recibe data-label con el nombre de su columna: en pantallas
// angostas el CSS muestra cada fila como una tarjeta "Columna: valor".

const TABLAS_RESPONSIVAS = ['#tablaConsumo', '#tablaConsumo2', '#tablaConsolidado', '#tablaLineasBD',
                            '#tab-historial .panel-historial', '#tab-activaciones .panel-historial', '#subtab-inventario .panel-historial',
                            '#tablaCargasSesion'];

function etiquetarTabla(tabla) {
    const titulos = [...tabla.querySelectorAll('thead th')].map(th => th.dataset.titulo ?? th.textContent.replace(/[⇅▲▼]/g, '').trim());
    tabla.querySelectorAll('tbody tr').forEach(tr => {
        [...tr.children].forEach((td, i) => {
            if (td.colSpan > 1) { td.classList.add('td-mensaje'); return; }
            if (titulos[i] && td.dataset.label !== titulos[i]) td.dataset.label = titulos[i];
        });
    });
}

function prepararTablasResponsivas() {
    TABLAS_RESPONSIVAS.forEach(sel => {
        const tabla = document.querySelector(sel);
        if (!tabla || tabla.dataset.responsiva) return;
        tabla.dataset.responsiva = '1';
        tabla.classList.add('tabla-responsiva');
        etiquetarTabla(tabla);
        const tbody = tabla.querySelector('tbody');
        if (tbody) new MutationObserver(() => etiquetarTabla(tabla)).observe(tbody, { childList: true });
    });
}

// ── Tarjetas de resumen al costado de la tabla ────────────────────
// Reacomoda un .table-container: el encabezado arriba y, debajo, una columna
// con las tarjetas (aside) y el resto del contenido a la derecha.
function ponerResumenAlCostado(contenedor, kpiId) {
    if (!contenedor) return;
    const encabezado = contenedor.querySelector(':scope > .table-header-row');
    // El título va en la columna de la tabla, alineado con la primera columna
    const yaArmado = contenedor.querySelector('.inv-principal');
    if (yaArmado) { if (encabezado) yaArmado.prepend(encabezado); return; }
    const layout = document.createElement('div');
    layout.className = 'inv-layout';
    layout.innerHTML = `<aside class="inv-lado" aria-label="Resumen"><div id="${kpiId}" class="kpi-row kpi-lateral"></div></aside>`;
    const principal = document.createElement('div');
    principal.className = 'inv-principal';
    [...contenedor.children].forEach(el => principal.appendChild(el));
    layout.appendChild(principal);
    contenedor.appendChild(layout);
}

// ── Altas: formularios desplegables, elegir cuáles ver y "Cargado en esta sesión" ──

const FORMULARIOS_ALTA = [
    { clave: 'rc',     titulo: 'Nuevo RC' },
    { clave: 'lector', titulo: 'Carga rápida con lector' },
    { clave: 'linea',  titulo: 'Nueva línea' },
];

function _prefsAltas() {
    try { return JSON.parse(localStorage.getItem('prefsAltas') || '{}'); } catch { return {}; }
}
function _guardarPrefsAltas(p) {
    try { localStorage.setItem('prefsAltas', JSON.stringify(p)); } catch { /* sin almacenamiento */ }
}

function prepararFormulariosAlta() {
    const cont = document.getElementById('subtab-altas');
    if (!cont || cont.dataset.mejorado) return;
    cont.dataset.mejorado = '1';
    const tarjetas = [...cont.querySelectorAll(':scope > .filters')];
    const prefs = _prefsAltas();

    // Selector del tipo de alta: se ve un solo formulario a la vez
    const barra = document.createElement('div');
    barra.className = 'altas-barra';
    barra.setAttribute('role', 'radiogroup');
    barra.setAttribute('aria-label', 'Tipo de alta');
    const elegido = FORMULARIOS_ALTA.some(f => f.clave === prefs.elegido) ? prefs.elegido : 'rc';
    barra.innerHTML = '<span class="altas-barra-tit">Tipo de alta:</span>' + FORMULARIOS_ALTA.map(f =>
        `<label class="altas-opcion"><input type="radio" name="tipoAlta" value="${f.clave}" ${f.clave === elegido ? 'checked' : ''}>
         <span>${escHtml(f.titulo)}</span></label>`).join('');
    cont.prepend(barra);

    tarjetas.forEach((card, i) => {
        const f = FORMULARIOS_ALTA[i];
        if (!f) return;
        card.dataset.form = f.clave;
        card.classList.add('alta-card');
    });

    barra.querySelectorAll('input[name="tipoAlta"]').forEach(r => r.addEventListener('change', () => aplicarVisibilidadAltas(true)));
    aplicarVisibilidadAltas(false);

    // Panel con lo cargado en esta sesión, debajo de los formularios
    const panel = document.createElement('div');
    panel.className = 'table-container cargas-sesion';
    panel.innerHTML = `
        <div class="table-header-row">
            <h2>Cargado en esta sesión</h2>
            <div class="header-acciones">
                <span id="cargasSesionResumen" class="cargas-resumen"></span>
                <button type="button" class="btn-accion" onclick="limpiarCargasSesion()">Limpiar lista</button>
            </div>
        </div>
        <div class="historial-sim-lista">
            <table class="panel-historial" id="tablaCargasSesion">
                <thead><tr><th>Hora</th><th>Tipo</th><th>Número / Código</th><th>ICCID</th><th>Telefonía</th><th>Estado</th><th>RC / Detalle</th><th>Origen</th></tr></thead>
                <tbody id="cargasSesionBody"></tbody>
            </table>
        </div>`;
    cont.appendChild(panel);
    pintarCargasSesion();
}

function aplicarVisibilidadAltas(enfocar) {
    const cont = document.getElementById('subtab-altas');
    const elegido = cont.querySelector('.altas-barra input[name="tipoAlta"]:checked')?.value || 'rc';
    cont.querySelectorAll(':scope > .alta-card').forEach(card => {
        card.style.display = card.dataset.form === elegido ? '' : 'none';
    });
    const p = _prefsAltas();
    p.elegido = elegido;
    _guardarPrefsAltas(p);
    // Al cambiar de tipo, el cursor va al primer campo (en el lector, listo para escanear)
    if (enfocar) {
        const campo = elegido === 'lector' ? document.getElementById('escaneoIccid')
                    : cont.querySelector(`.alta-card[data-form="${elegido}"] input:not([type=hidden])`);
        campo?.focus();
    }
}

// Lo cargado se guarda en sessionStorage: sobrevive a recargar la página, no a cerrar la pestaña
let _cargasSesion = [];
try { _cargasSesion = JSON.parse(sessionStorage.getItem('cargasSesion') || '[]'); } catch { _cargasSesion = []; }
let _origenCarga = 'Manual';

function registrarCarga(c) {
    _cargasSesion.unshift({ hora: new Date().toISOString(), ...c });
    try { sessionStorage.setItem('cargasSesion', JSON.stringify(_cargasSesion.slice(0, 500))); } catch { /* sin almacenamiento */ }
    pintarCargasSesion();
}

function limpiarCargasSesion() {
    if (_cargasSesion.length && !confirm('¿Vaciar la lista de lo cargado en esta sesión?\n(No borra nada de la base: solo esta lista.)')) return;
    _cargasSesion = [];
    try { sessionStorage.removeItem('cargasSesion'); } catch { /* sin almacenamiento */ }
    pintarCargasSesion();
}

function pintarCargasSesion() {
    const tbody = document.getElementById('cargasSesionBody');
    if (!tbody) return;
    const rcs = _cargasSesion.filter(c => c.tipo === 'RC').length;
    document.getElementById('cargasSesionResumen').textContent = _cargasSesion.length
        ? `${rcs} RC · ${_cargasSesion.length - rcs} línea(s)` : '';
    if (!_cargasSesion.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="panel-empty">Todavía no cargaste nada en esta sesión. Lo que des de alta arriba aparece acá.</td></tr>';
        return;
    }
    const hora = ts => new Date(ts).toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    tbody.innerHTML = ordenarLista('cargas', _cargasSesion).map(c => `
        <tr>
            <td class="td-fecha">${hora(c.hora)}</td>
            <td><span class="badge-tipo-carga ${c.tipo === 'RC' ? 'carga-rc' : 'carga-linea'}">${escHtml(c.tipo)}</span></td>
            <td>${c.tipo === 'RC'
                    ? `<span class="link-rc" onclick="abrirPanelRC(this.textContent)">${escHtml(c.ref)}</span>`
                    : escHtml(c.ref) || '-'}</td>
            <td class="td-imei">${c.iccid ? iccidVisual(c.iccid) : '-'}</td>
            <td>${c.telefonia ? badgeTelefonia(c.telefonia) : '-'}</td>
            <td>${escHtml(c.estado) || '-'}</td>
            <td>${c.rc && c.tipo !== 'RC' ? `<span class="link-rc" onclick="abrirPanelRC(this.textContent)">${escHtml(c.rc)}</span>` : escHtml(c.rc && c.tipo === 'RC' ? c.rc : '') || '-'}</td>
            <td>${escHtml(c.origen)}</td>
        </tr>`).join('');
}

// Engancha las altas de app.js para anotar lo que se carga
function engancharCargasSesion() {
    const crear = window.crearLineaInventario;
    if (typeof crear === 'function') {
        window.crearLineaInventario = async function (datos) {
            const fila = await crear.call(this, datos);   // si falla, lanza y no se anota
            if (fila) registrarCarga({
                tipo: 'Línea',
                ref: fila.numero || '',
                iccid: fila.iccid || '',
                telefonia: fila.telefonia,
                estado: ESTADO_HIST_LABEL[fila.estado] || fila.estado,
                rc: fila.rc_codigo || '',
                origen: _origenCarga,
            });
            return fila;
        };
    }
    const conOrigen = (nombre, origen) => {
        const orig = window[nombre];
        if (typeof orig !== 'function') return;
        window[nombre] = async function (...args) {
            _origenCarga = origen;
            try { return await orig.apply(this, args); } finally { _origenCarga = 'Manual'; }
        };
    };
    conOrigen('guardarEscaneo', 'Lector');
    conOrigen('guardarAltaLinea', 'Nueva línea');

    const altaRC = window.guardarAltaRC;
    if (typeof altaRC === 'function') {
        window.guardarAltaRC = async function (...args) {
            const v = id => (document.getElementById(id)?.value || '').trim();
            const datos = { codigo: v('altaRcCodigo'), regional: v('altaRcRegional'),
                            sim1: v('altaRcSim1Num'), iccid1: v('altaRcSim1Iccid'), sim2: v('altaRcSim2Num') };
            const antes = todosLosDatos.length;
            const r = await altaRC.apply(this, args);
            const creado = todosLosDatos.length > antes && todosLosDatos.some(d => d.codigo === datos.codigo);
            if (creado) registrarCarga({
                tipo: 'RC',
                ref: datos.codigo,
                iccid: datos.iccid1,
                telefonia: typeof telefoniaDeIccid === 'function' ? telefoniaDeIccid(limpiarIccid(datos.iccid1)) : '',
                estado: 'Activo',
                rc: [datos.regional, datos.sim1 && `SIM 1: ${datos.sim1}`, datos.sim2 && `SIM 2: ${datos.sim2}`].filter(Boolean).join(' · '),
                origen: 'Nuevo RC',
            });
            return r;
        };
    }
}

// ══════════════════════════════════════════════════════════════════
// ── Ordenar por columna y doble clic para filtrar ─────────────────
//  - Clic en el título de una columna: ordena (asc ↔ desc).
//  - Doble clic en un valor: filtra la tabla por ese valor en esa columna.
// ══════════════════════════════════════════════════════════════════

const _txtCelda = td => {
    let t = (td.textContent || '').replace(/●/g, '').replace(/\(SIM [12]\)/g, '').trim();
    if (t.includes('→')) t = t.split('→').pop().trim();   // "anterior → nuevo": se usa el nuevo
    t = t.replace(/\s+MB$/i, '').trim();
    return (t === '-' || t === '—') ? '' : t;
};
const _aISO = t => {
    const s = String(t || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};
// Para filtros de fecha: '' limpia; si no, la fecha tiene que ser válida
const _ponerFecha = (ids, v) => {
    if (!String(v || '').trim()) return ids.every(id => _ponerValor(id, ''));
    const f = _aISO(v);
    return !!f && ids.every(id => _ponerValor(id, f));
};
const _ponerValor = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; return !!el; };
// Elige en un <select> la opción cuyo texto o valor coincide
function _elegirOpcion(id, v) {
    const sel = document.getElementById(id);
    if (!sel) return false;
    if (!String(v || '').trim()) { sel.value = ''; return true; }
    const op = [...sel.options].find(o => o.value && (_norm(o.text) === _norm(v) || _norm(o.value) === _norm(v)));
    if (!op) return false;
    sel.value = op.value;
    return true;
}

let _avisoTimer = null;
function avisoBreve(texto) {
    let el = document.getElementById('avisoBreve');
    if (!el) {
        el = document.createElement('div');
        el.id = 'avisoBreve';
        el.setAttribute('role', 'status');
        document.body.appendChild(el);
    }
    el.textContent = texto;
    el.classList.add('visible');
    clearTimeout(_avisoTimer);
    _avisoTimer = setTimeout(() => el.classList.remove('visible'), 2600);
}

// Comparación natural: números como números, fechas ISO como texto, resto alfabético
const _cmp = (a, b) => {
    const na = typeof a === 'number' ? a : null, nb = typeof b === 'number' ? b : null;
    if (na !== null && nb !== null) return na - nb;
    return String(a ?? '').localeCompare(String(b ?? ''), 'es', { numeric: true, sensitivity: 'base' });
};

const _orden = {};        // clave de tabla → { i: columna, dir: 'asc' | 'desc' }
const _filtrosCol = {};   // clave de tabla → { columna: texto }

function ordenarLista(clave, filas) {
    const conf = TABLAS_INTERACTIVAS[clave];
    const fc = _filtrosCol[clave] || {};
    const activos = Object.entries(fc).filter(([i, t]) => t && conf?.acc?.[i]);
    if (activos.length) {
        filas = filas.filter(f => activos.every(([i, t]) => {
            const v = conf.acc[i](f);
            const txt = _norm(v) + ' ' + _norm(ESTADO_HIST_LABEL?.[v] || '');
            return txt.includes(_norm(t));
        }));
    }
    const st = _orden[clave];
    const acc = conf?.acc?.[st?.i];
    if (!st || !acc) return filas;
    const m = st.dir === 'asc' ? 1 : -1;
    // Vacíos siempre al final
    return [...filas].sort((x, y) => {
        const a = acc(x), b = acc(y);
        const va = a === '' || a == null, vb = b === '' || b == null;
        if (va || vb) return va === vb ? 0 : va ? 1 : -1;
        return _cmp(a, b) * m;
    });
}

const _num = v => parseFloat(v) || 0;

// Configuración de cada tabla.
//  acc: valor para ordenar de cada columna (null = no se ordena) — tablas con datos en memoria
//  servidor: (i, dir) => ordena en la base — tablas paginadas en el servidor
//  dbl: acción del doble clic por columna (devuelve false si no se pudo) + aplicar(): vuelve a buscar
const TABLAS_INTERACTIVAS = {
    consumo: {
        sel: '#tablaConsumo2', yaOrdena: true,
        dbl: {
            Estado:      v => _elegirOpcion('filtroEstadoConsumo', v),
            'Número':    v => _norm(v) !== 'm2m' && _ponerValor('filtroNumConsumo', v),
            ICCID:       v => _ponerValor('filtroNumConsumo', v),
            RC:          v => _ponerValor('filtroRCConsumo', v),
            'Telefonía': v => _elegirOpcion('filtroTelefonia', v),
            Fecha:       v => _ponerFecha(['filtroFechaDesde', 'filtroFechaHasta'], v),
            'Observación': v => _ponerValor('filtroObservacion', v),
        },
        aplicar: () => aplicarFiltrosConsumo(),
    },
    lineasBD: {
        sel: '#tablaLineasBD',
        servidor: ['estado_operador', 'numero', 'imei', 'telefonia', 'rc', 'consumo_mes_mb', 'consumo_total_mb', 'plan_disponible_mb'],
        dbl: {
            Estado:      v => _elegirOpcion('filtroLineasEstado', v),
            'Número':    v => _norm(v) !== 'm2m' && _ponerValor('filtroLineasBuscar', v),
            ICCID:       v => _ponerValor('filtroLineasBuscar', v),
            RC:          v => _ponerValor('filtroLineasBuscar', v),
            'Telefonía': v => _elegirOpcion('filtroLineasTelefonia', v),
        },
        aplicar: () => aplicarFiltrosLineas(),
    },
    rc: {
        sel: '#tablaConsolidado', yaOrdena: true,
        dbl: {
            RC:       v => _ponerValor('filtroRCBuscar', v),
            Regional: v => _elegirOpcion('filtroRCRegional', v),
        },
        aplicar: () => aplicarFiltroRC(),
    },
    dispositivos: {
        sel: '#tablaConsumo',
        acc: [d => estadoDisp(d), d => d.regional, d => d.codigo, d => d.ubicacion,
              d => d.sim1_num, d => normalizarImei(d.sim1_imei), d => d.sim2_num, d => normalizarImei(d.sim2_imei),
              d => String(d.fecha_activacion || '').substring(0, 10)],
        rehacer: () => { paginaActual = 1; mostrarEnTabla(datosFiltrados); },
        dbl: {
            Estado:     v => _elegirOpcion('filtroEstado', v),
            Regional:   v => _elegirOpcion('filtroRegional', v),
            'Código':   v => _ponerValor('filtroCodigo', v),
            'SIM 1 - Num':   v => _norm(v) !== 'm2m' && _ponerValor('filtroSim', v),
            'SIM 1 - ICCID': v => _ponerValor('filtroSim', v),
            'SIM 2 - Num':   v => _norm(v) !== 'm2m' && _ponerValor('filtroSim', v),
            'SIM 2 - ICCID': v => _ponerValor('filtroSim', v),
            'Fecha Activación': v => _ponerFecha(['filtroFecha'], v),
        },
        aplicar: () => aplicarFiltros(),
    },
    inventario: {
        sel: '#subtab-inventario .panel-historial',
        acc: [l => l.numero, l => l.iccid, l => l.telefonia, l => l.estado, l => etiquetaLinea(l),
              l => l.saldo_mb == null ? null : Number(l.saldo_mb),
              l => l.rc_codigo, l => l.creado_en, l => l.creado_por, null],
        rehacer: () => renderInventarioLineas(1),
        dbl: {
            'Número':    v => _ponerValor('lineasBuscar', v),
            ICCID:       v => _ponerValor('lineasBuscar', v),
            RC:          v => _ponerValor('lineasBuscar', v),
            'Telefonía': v => _elegirOpcion('lineasTelefonia', v),
            Estado:      v => _elegirOpcion('lineasEstado', v),
            'Línea':     v => _elegirOpcion('lineasOperativo', _norm(v).startsWith('act') ? 'activo' : _norm(v).startsWith('back') ? 'backup' : 'desactivado'),
        },
        aplicar: () => renderInventarioLineas(1),
    },
    historial: {
        sel: '#tab-historial .panel-historial',
        acc: [h => h.fecha_campo, h => h.fecha_cambio, h => h.rc_codigo, h => h.sim_slot, h => h.numero_nuevo,
              h => normalizarImei(h.imei_nuevo), h => h.usuario, h => h.observacion],
        rehacer: () => renderHistorialSIMLista(1),
        dblTodas: v => _ponerValor('historialSimBuscar', v),
        aplicar: () => renderHistorialSIMLista(1),
    },
    activaciones: {
        sel: '#tab-activaciones .panel-historial',
        acc: [h => h.fecha, h => h.tipo, h => h.referencia, h => h.estado_nuevo, h => h.usuario, h => h.motivo],
        rehacer: () => renderActivaciones(1),
        dbl: { Tipo: v => _elegirOpcion('activacionesTipo', !v ? '' : _norm(v) === 'rc' ? 'rc' : 'linea') },
        dblTodas: v => _ponerValor('activacionesBuscar', v),
        aplicar: () => renderActivaciones(1),
    },
    cargas: {
        sel: '#tablaCargasSesion',
        acc: [c => c.hora, c => c.tipo, c => c.ref, c => c.iccid, c => c.telefonia, c => c.estado, c => c.rc, c => c.origen],
        rehacer: () => pintarCargasSesion(),
    },
};

// Título "limpio" de cada columna (sin flechas ni el chip de filtro)
const _tituloTh = th => th.dataset.titulo ?? th.textContent.replace(/[⇅▲▼]/g, '').trim();
function _titulosDe(tabla) {
    return [...tabla.querySelectorAll('thead th')].map(_tituloTh);
}

// Aplica un filtro de columna: usa el filtro propio de esa columna si existe;
// si no (tablas en memoria), filtra por texto en esa columna.
function filtrarColumna(clave, i, valor) {
    const conf = TABLAS_INTERACTIVAS[clave];
    const tabla = document.querySelector(conf.sel);
    const th = tabla.querySelectorAll('thead th')[i];
    const titulo = _tituloTh(th);
    const accion = conf.dbl?.[titulo] || (conf.acc?.[i] ? null : conf.dblTodas);
    if (accion) {
        if (accion(valor) === false) { avisoBreve(`No se puede filtrar "${titulo}" por "${valor}"`); return false; }
        conf.aplicar();
    } else if (conf.acc?.[i]) {
        _filtrosCol[clave] = { ...(_filtrosCol[clave] || {}), [i]: valor };
        pintarChipColumna(clave, i);
        conf.rehacer();
    } else {
        avisoBreve(`La columna "${titulo}" no se puede filtrar`);
        return false;
    }
    avisoBreve(valor ? `Filtrando por ${titulo}: ${valor}` : `Sin filtro en ${titulo}`);
    return true;
}

// Chip "texto ✕" dentro del título cuando la columna tiene un filtro de texto propio
function pintarChipColumna(clave, i) {
    const th = document.querySelector(TABLAS_INTERACTIVAS[clave].sel).querySelectorAll('thead th')[i];
    th.querySelector('.th-chip')?.remove();
    const t = _filtrosCol[clave]?.[i];
    th.classList.toggle('th-filtrada', !!t);
    if (!t) return;
    const chip = document.createElement('span');
    chip.className = 'th-chip';
    chip.innerHTML = `${escHtml(t)} <button type="button" title="Quitar este filtro" aria-label="Quitar filtro">✕</button>`;
    chip.querySelector('button').addEventListener('click', e => { e.stopPropagation(); filtrarColumna(clave, i, ''); });
    chip.addEventListener('click', e => e.stopPropagation());
    th.appendChild(chip);
}

// Doble clic en un título: aparece un campo para escribir; Enter filtra, Esc cancela
function editarFiltroColumna(clave, i) {
    const conf = TABLAS_INTERACTIVAS[clave];
    const th = document.querySelector(conf.sel).querySelectorAll('thead th')[i];
    if (th.querySelector('.th-input')) return;
    const titulo = _tituloTh(th);
    if (!titulo) return;
    const previo = _filtrosCol[clave]?.[i] || '';
    const guardado = th.innerHTML;
    const anchoMin = Math.max(th.offsetWidth, 120);
    th.innerHTML = '';
    const input = document.createElement('input');
    input.className = 'th-input';
    input.type = 'text';
    input.value = previo;
    input.placeholder = `Filtrar ${titulo}…`;
    input.setAttribute('aria-label', `Filtrar por ${titulo}`);
    th.style.minWidth = anchoMin + 'px';
    th.appendChild(input);
    let listo = false;
    const cerrar = () => {
        if (listo) return;
        listo = true;
        th.innerHTML = guardado;
        th.style.minWidth = '';
        th.querySelector('.th-chip')?.remove();
        pintarChipColumna(clave, i);
    };
    input.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter') { const v = input.value.trim(); cerrar(); filtrarColumna(clave, i, v); }
        if (e.key === 'Escape') cerrar();
    });
    input.addEventListener('click', e => e.stopPropagation());
    input.addEventListener('blur', () => setTimeout(cerrar, 100));
    input.focus();
    input.select();
}

function prepararTablaInteractiva(clave) {
    const conf = TABLAS_INTERACTIVAS[clave];
    const tabla = document.querySelector(conf.sel);
    if (!tabla || tabla.dataset.interactiva) return;
    tabla.dataset.interactiva = '1';
    const ths = [...tabla.querySelectorAll('thead th')];

    ths.forEach((th, i) => {
        th.dataset.titulo = th.textContent.replace(/[⇅▲▼]/g, '').trim();
        if (!th.dataset.titulo) return;
        // Clic: ordenar. Se espera un instante por si es un doble clic (que abre el filtro).
        let ordenar = null;
        if (conf.yaOrdena) {
            const original = th.onclick;          // Consumo y RC ya traen su propio orden
            th.onclick = null;
            if (original) ordenar = () => original.call(th);
        } else if (conf.servidor ? conf.servidor[i] : conf.acc?.[i]) {
            th.classList.add('sortable');
            ordenar = () => {
                const st = _orden[clave];
                const dir = st?.i === i && st.dir === 'asc' ? 'desc' : 'asc';
                _orden[clave] = { i, dir };
                ths.forEach(x => x.classList.remove('sort-asc', 'sort-desc'));
                th.classList.add(dir === 'asc' ? 'sort-asc' : 'sort-desc');
                if (conf.servidor) {
                    sortLineasBD = { col: conf.servidor[i], dir };
                    paginaLineasBD = 1;
                    cargarLineasBD();
                } else {
                    conf.rehacer();
                }
            };
        }
        const filtrable = !!(conf.dbl?.[th.dataset.titulo] || conf.acc?.[i] || conf.dblTodas);
        th.title = [ordenar && 'Clic: ordenar', filtrable && 'Doble clic: escribir un filtro'].filter(Boolean).join(' · ');
        let timer = null;
        th.addEventListener('click', e => {
            if (e.target.closest('.th-input, .th-chip')) return;
            clearTimeout(timer);
            if (ordenar) timer = setTimeout(ordenar, 260);
        });
        if (filtrable) th.addEventListener('dblclick', e => {
            if (e.target.closest('.th-input, .th-chip')) return;
            clearTimeout(timer);
            window.getSelection()?.removeAllRanges();
            editarFiltroColumna(clave, i);
        });
    });

    // Doble clic en un valor → filtrar
    if (conf.dbl || conf.dblTodas) {
        const tbody = tabla.querySelector('tbody');
        tbody.classList.add('con-doble-clic');
        tbody.addEventListener('dblclick', e => {
            const td = e.target.closest('td');
            if (!td || td.colSpan > 1 || e.target.closest('button, input, select')) return;
            const titulo = _titulosDe(tabla)[td.cellIndex] || '';
            const accion = conf.dbl?.[titulo] || conf.dblTodas;
            window.getSelection()?.removeAllRanges();
            if (!accion) return avisoBreve(`No se puede filtrar por "${titulo}"`);
            const valor = _txtCelda(td);
            if (!valor) return avisoBreve('Esa celda está vacía');
            // Un doble clic sobre un link también lo abre: cerrar ese panel
            if (e.target.closest('.link-num, .link-rc') && typeof cerrarPanel === 'function') setTimeout(cerrarPanel, 50);
            if (accion(valor) === false) return avisoBreve(`No se puede filtrar por "${valor}" en ${titulo}`);
            conf.aplicar();
            avisoBreve(`Filtrando por ${titulo}: ${valor}`);
        });
    }
}

// ── Botón "Limpiar filtros" en cada tabla ─────────────────────────
// Quita los filtros de la pantalla y los escritos en los títulos de columna.

const _vaciar = ids => ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });

function _quitarFiltrosColumna(clave) {
    const tenia = Object.values(_filtrosCol[clave] || {}).some(Boolean);
    _filtrosCol[clave] = {};
    const tabla = document.querySelector(TABLAS_INTERACTIVAS[clave]?.sel);
    tabla?.querySelectorAll('thead th').forEach(th => { th.querySelector('.th-chip')?.remove(); th.classList.remove('th-filtrada'); });
    return tenia;
}

const LIMPIAR_TABLA = {
    consumo: () => {
        if (vistaConsumo === 'lineas-bd') limpiarFiltrosLineas();
        else if (vistaConsumo === 'equipos') limpiarFiltroRC();
        else limpiarFiltrosConsumo();
    },
    dispositivos: () => { _quitarFiltrosColumna('dispositivos'); limpiarFiltros(); },
    historial:    () => { _quitarFiltrosColumna('historial'); _vaciar(['historialSimBuscar']); renderHistorialSIMLista(1); },
    activaciones: () => {
        _quitarFiltrosColumna('activaciones');
        _vaciar(['activacionesBuscar', 'activacionesTipo']);
        const ocultar = document.getElementById('activacionesOcultarSistema');
        if (ocultar) ocultar.checked = true;   // vuelve al valor de siempre
        renderActivaciones(1);
    },
    inventario:   () => { _quitarFiltrosColumna('inventario'); _vaciar(['lineasBuscar', 'lineasEstado', 'lineasOperativo', 'lineasTelefonia']); renderInventarioLineas(1); },
    cargas:       () => { _quitarFiltrosColumna('cargas'); pintarCargasSesion(); },
};

function limpiarFiltrosTabla(clave) {
    LIMPIAR_TABLA[clave]?.();
    avisoBreve('Filtros limpiados');
}

// Dónde va el botón: en el encabezado de cada tabla, antes de "Reporte" (o al final)
const BOTON_LIMPIAR_EN = {
    consumo:      () => document.querySelector('#tab-consumo .consumo-header-right'),
    dispositivos: () => document.getElementById('tablaConsumo')?.closest('.table-container')?.querySelector('.header-acciones'),
    historial:    () => document.querySelector('#tab-historial .table-header-row'),
    activaciones: () => document.querySelector('#tab-activaciones .table-header-row'),
    inventario:   () => document.querySelector('#subtab-inventario .table-header-row'),
    cargas:       () => document.querySelector('.cargas-sesion .header-acciones'),
};

function agregarBotonesLimpiar() {
    Object.entries(BOTON_LIMPIAR_EN).forEach(([clave, donde]) => {
        const cont = donde();
        if (!cont || cont.querySelector('.btn-limpiar-filtros')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-accion btn-limpiar-filtros no-print';
        btn.title = 'Quitar todos los filtros de esta tabla';
        btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/><line x1="17" y1="17" x2="23" y2="23"/><line x1="23" y1="17" x2="17" y2="23"/></svg> Limpiar filtros';
        btn.addEventListener('click', () => limpiarFiltrosTabla(clave));
        const ref = cont.querySelector(':scope > .btn-reporte, :scope > .btn-accion');
        // En los encabezados simples (título + Reporte) el botón va junto a Reporte, a la derecha
        if (cont.classList.contains('table-header-row')) {
            let grupo = cont.querySelector(':scope > .header-acciones');
            if (!grupo) {
                grupo = document.createElement('div');
                grupo.className = 'header-acciones';
                [...cont.children].filter(el => el.tagName !== 'H2').forEach(el => grupo.appendChild(el));
                cont.appendChild(grupo);
            }
            grupo.prepend(btn);
        } else if (ref) {
            cont.insertBefore(btn, ref);
        } else {
            cont.prepend(btn);
        }
    });
}

function prepararTablasInteractivas() {
    Object.keys(TABLAS_INTERACTIVAS).forEach(prepararTablaInteractiva);
    // Las listas en memoria se devuelven ordenadas (tabla, paginado y reporte usan el mismo orden)
    [['filasInventario', 'inventario'], ['filasActivaciones', 'activaciones'], ['filasHistorialSIM', 'historial']]
        .forEach(([fn, clave]) => {
            const orig = window[fn];
            if (typeof orig === 'function') window[fn] = (...a) => ordenarLista(clave, orig(...a));
        });
    const mostrar = window.mostrarEnTabla;
    if (typeof mostrar === 'function') window.mostrarEnTabla = datos => mostrar(ordenarLista('dispositivos', datos));
}

// ── Ir a los gráficos / volver a la tabla ─────────────────────────
function irAGraficos(tab) {
    const destino = tab === 'consumo' ? 'seccionGraficosConsumo' : 'seccionGraficosDispositivos';
    document.getElementById(destino)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function irATabla(tab) {
    const cont = tab === 'consumo' ? document.querySelector('#tab-consumo .table-container')
                                   : document.getElementById('tablaConsumo')?.closest('.table-container');
    cont?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Panel de un número: acceso directo para activar / desactivar la línea (solo rol admin) ──
// Usa el mismo estado del inventario de líneas (disponible / asignada / desactivada).

async function _lineaInventarioDe(numero, iccid) {
    let n = String(numero || '').trim(), i = claveIccid(iccid);
    if (!i && /^89\d{16,18}$/.test(n)) { i = claveIccid(n); n = ''; }   // llegó un ICCID como número
    // ICCID de 19 dígitos: en el inventario puede estar con el dígito verificador (20)
    const condI = !i ? [] : /^89\d{17}$/.test(i) ? [`iccid.eq.${i}`, `iccid.like.${i}_`] : [`iccid.eq.${i}`];
    const conds = [...(n && _norm(n) !== 'm2m' ? [`numero.eq.${n}`] : []), ...condI];
    if (!conds.length) return null;
    const { data, error } = await window.clienteSupabase.from('lineas').select('*').or(conds.join(',')).limit(1);
    if (error) throw error;
    return data?.[0] || null;
}

function engancharPanelSIM() {
    const orig = window.abrirPanelSIM;
    if (typeof orig !== 'function') return;
    window.abrirPanelSIM = async function (numero, imei = null) {
        const r = await orig.call(this, numero, imei);
        if (typeof esAdmin !== 'function' || !esAdmin()) return r;
        const acciones = document.querySelector('#panelCuerpo .panel-actions');
        if (!acciones) return r;
        const caja = document.createElement('div');
        caja.className = 'panel-linea-estado';
        caja.innerHTML = '<span class="panel-loading" style="padding:0">⏳ Inventario…</span>';
        acciones.parentElement.insertBefore(caja, acciones);
        try {
            const linea = await _lineaInventarioDe(numero, imei);
            if (!linea) {
                caja.innerHTML = '<span class="panel-linea-txt">No está en el inventario.</span>';
                return r;
            }
            const desact = linea.estado === 'desactivada' || estadoOperativoLinea(linea) === 'desactivado';
            caja.innerHTML = `
                <span class="panel-linea-txt">Inventario:
                    <span class="badge-estado ${LINEA_ESTADO_CLS[linea.estado] || ''}">${escHtml(ESTADO_HIST_LABEL[linea.estado] || linea.estado)}</span>
                    ${linea.rc_codigo ? `· ${escHtml(linea.rc_codigo)}` : ''}</span>
                <button type="button" class="btn-panel btn-panel-estado ${desact ? 'btn-panel-activar' : 'btn-panel-desactivar'}">
                    ${desact ? '✅ Activar línea' : '⛔ Desactivar línea'}</button>`;
            const cargarSuLista = async () => {
                if (!inventarioLineas.some(l => l.id === linea.id)) await cargarLineas();
            };
            caja.querySelector('.btn-panel-estado').addEventListener('click', async () => {
                await cargarSuLista();
                await cambiarEstadoLinea(linea.id, desact);   // pide el motivo y registra en Activaciones
                window.abrirPanelSIM(numero, imei);                          // refresca el panel con el estado nuevo
            });
        } catch (e) {
            caja.innerHTML = `<span class="panel-linea-txt" style="color:#dc2626">No se pudo leer el inventario: ${escHtml(e.message)}</span>`;
        }
        return r;
    };
}

// ── Enganches ─────────────────────────────────────────────────────

function iniciarMejorasUI() {
    prepararFormulariosAlta();
    engancharCargasSesion();
    engancharPanelSIM();
    prepararTablasInteractivas();
    agregarBotonesLimpiar();
    prepararTablasResponsivas();
    Object.keys(GRUPOS_FILTRO).forEach(prepararGrupoFiltro);

    ['aplicarFiltrosConsumo', 'limpiarFiltrosConsumo', 'cargarConsumos', 'aplicarFiltrosLineas', 'limpiarFiltrosLineas',
     'aplicarFiltroRC', 'limpiarFiltroRC', 'aplicarFiltros', 'limpiarFiltros', 'cambiarVista']
        .forEach(n => _despuesDe(n, pintarTodosLosChips));

    _despuesDe('actualizarTotalesLineas', t => { _ultimosTotalesLineas = t; kpiConsumo(); });
    ['actualizarTotalConsumo', 'mostrarConsolidado', 'aplicarFiltroRC', 'limpiarFiltroRC', 'cambiarVista']
        .forEach(n => _despuesDe(n, () => kpiConsumo()));
    _despuesDe('renderActivaciones', kpiActivaciones);
    _despuesDe('renderHistorialSIMLista', kpiHistorialSIM);
    _despuesDe('cargarConsumos', force => kpiLineasActivas(force));
    _despuesDe('cargarConsumos', force => avisoReportesIncompletos(force));
}

// ── Aviso de reportes incompletos o faltantes (solo admin) ─────────
// reportes_incompletos() (scripts/reportes_incompletos.sql) compara las líneas cargadas
// por telefonía y día con lo normal. Se cachea 5 minutos.
let _avisoReportesEn = 0;
async function avisoReportesIncompletos(force = false) {
    const caja = document.getElementById('avisoReportes');
    if (!caja || !window.clienteSupabase) return;
    if (!esAdmin()) { caja.hidden = true; return; }
    if (!force && Date.now() - _avisoReportesEn < 5 * 60 * 1000) return;
    _avisoReportesEn = Date.now();
    const { data, error } = await window.clienteSupabase.rpc('reportes_incompletos', { p_dias: 7 });
    if (error) { console.warn('⚠️ No se pudieron revisar los reportes:', error.message); caja.hidden = true; return; }
    if (!data?.length) { caja.hidden = true; caja.innerHTML = ''; return; }
    const fecha = f => { const [a, m, d] = String(f).split('-'); return `${d}/${m}/${a}`; };
    const fmt = n => formatearNumero(n);
    const items = data.map(r => r.estado === 'falta'
        ? `<li><b>${escHtml(r.telefonia)} ${fecha(r.fecha)}</b>: no se cargó el reporte (lo normal son ~${fmt(r.esperadas)} líneas).</li>`
        : `<li><b>${escHtml(r.telefonia)} ${fecha(r.fecha)}</b>: ${fmt(r.filas)} de ~${fmt(r.esperadas)} líneas (incompleto).</li>`);
    caja.innerHTML = `<strong>⚠️ Reportes de consumo incompletos o faltantes (últimos 7 días)</strong>
        <ul>${items.join('')}</ul>
        <div class="aviso-pie">Conseguí el archivo completo y dejalo en la carpeta de la operadora en el equipo del bot:
        se carga solo lo que falta. El aviso se va cuando el día queda completo.</div>`;
    caja.hidden = false;
}

// ── Tarjetero de líneas activas (menú Consumo) ────────────────────
// Activa = igual que en el Inventario (estadoOperativoLinea === 'activo'). Se cachea 5 minutos.
let _lineasActivasCache = null, _lineasActivasEn = 0, _lineasActivasPromesa = null;

async function kpiLineasActivas(force = false) {
    if (!document.getElementById('kpiLineasActivas') || !window.clienteSupabase) return;
    if (!force && _lineasActivasCache && Date.now() - _lineasActivasEn < 5 * 60 * 1000)
        return pintarLineasActivas(_lineasActivasCache);
    if (!_lineasActivasPromesa) {
        const traer = t => traerTodasEnParalelo(o => window.clienteSupabase.from(t)
            .select('telefonia,estado,backup,linea_inactiva', o?.head ? { count: 'exact', head: true } : undefined)
            .neq('estado', 'desactivada').order('id', { ascending: true }))
            // Misma regla que las tarjetas del Inventario: ni desactivada, ni inactiva, ni backup
            .then(filas => filas.filter(l => estadoOperativoLinea(l) === 'activo'));
        _lineasActivasPromesa = traer('lineas')
            .then(activas => {
                const porTel = {};
                activas.forEach(f => {
                    const k = Object.keys(TEL_MARCA).find(x => x.toLowerCase() === String(f.telefonia || '').trim().toLowerCase()) || 'Desconocida';
                    porTel[k] = (porTel[k] || 0) + 1;
                });
                _lineasActivasCache = { total: activas.length, porTel };
                _lineasActivasEn = Date.now();
                return _lineasActivasCache;
            })
            .catch(e => { console.warn('⚠️ No se pudieron contar las líneas activas:', e.message); return null; })
            .finally(() => { _lineasActivasPromesa = null; });
    }
    const datos = await _lineasActivasPromesa;
    if (datos) pintarLineasActivas(datos);
}

function pintarLineasActivas(d) {
    const fmt = n => formatearNumero(n);
    const tels = Object.entries(d.porTel).sort((a, b) => b[1] - a[1]);
    const pct = n => d.total ? `${Math.round(n * 100 / d.total)}% del total` : '';
    pintarTarjetas('kpiLineasActivas', null, [
        { titulo: 'Líneas activas', valor: fmt(d.total), detalle: 'Inventario completo', tono: 'azul' },
        ...tels.map(([tel, n]) => ({ titulo: tel, valor: fmt(n), detalle: pct(n), tono: tel })),
    ]);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarMejorasUI);
else iniciarMejorasUI();

// ── Ayuda: manual de usuario (todos) y de administrador (solo admin) ─────────
// El manual de administrador no está en el sitio: se lee de la tabla "manuales", que por RLS
// solo devuelve filas a un admin. Un viewer no ve la opción ni puede leerlo aunque lo pida.
function abrirAyuda(ev) {
    ev?.stopPropagation();
    if (!esAdmin()) { window.open('manual-ande.html', '_blank', 'noopener'); return; }
    const menu = document.getElementById('menuAyuda');
    menu.hidden = !menu.hidden;
    if (!menu.hidden) document.addEventListener('click', () => { menu.hidden = true; }, { once: true });
}

let _manualAdminUrl = null;
async function abrirManualAdmin() {
    if (!esAdmin()) return;
    const ov = document.getElementById('manualAdminOverlay');
    const fr = document.getElementById('manualAdminFrame');
    const est = document.getElementById('manualAdminEstado');
    document.getElementById('menuAyuda').hidden = true;
    ov.hidden = false;
    if (_manualAdminUrl) { if (!fr.src) fr.src = _manualAdminUrl; return; }
    est.textContent = 'Cargando…';
    const { data, error } = await window.clienteSupabase.from('manuales')
        .select('contenido, actualizado_en').eq('id', 'admin').maybeSingle();
    if (error || !data?.contenido) {
        est.textContent = '❌ No se pudo cargar el manual' + (error ? ': ' + error.message : ' (no está cargado en la base)');
        return;
    }
    est.textContent = data.actualizado_en ? 'Actualizado: ' + formatearFechaHora(data.actualizado_en) : '';
    _manualAdminUrl = URL.createObjectURL(new Blob([data.contenido], { type: 'text/html;charset=utf-8' }));
    fr.src = _manualAdminUrl;
}

// Leer el manual cuenta como actividad: los eventos dentro del iframe no llegan a la página
document.getElementById('manualAdminFrame')?.addEventListener('load', e => {
    const w = e.target.contentWindow;
    if (!w) return;
    let ultima = 0;
    const alActuar = () => { const t = Date.now(); if (t - ultima > 5000) { ultima = t; marcarActividad(); } };
    ['mousemove', 'mousedown', 'keydown', 'wheel', 'scroll', 'touchstart']
        .forEach(ev => w.addEventListener(ev, alActuar, { passive: true, capture: true }));
});

function imprimirManualAdmin() {
    try { document.getElementById('manualAdminFrame').contentWindow.print(); } catch (_) {}
}

function cerrarManualAdmin() {
    document.getElementById('manualAdminOverlay').hidden = true;
}

document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const ov = document.getElementById('manualAdminOverlay');
    if (ov && !ov.hidden) cerrarManualAdmin();
});

// ── Inventario → Cierre mensual (solo admin) ─────────────────────
// Tabla cierres_mensuales (scripts/cierre_mensual.sql): una fila por mes con Legados (ITEM 1),
// Activados (ITEM 3) y backup. El cierre del mes lo guarda pg_cron el día 1; acá se ve,
// se actualiza el mes en curso, se carga/corrige un mes a mano y se exporta a Excel.
let _cierres = [];
const _MESES_ES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto',
                   'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const _mesTexto = m => { const [a, mm] = String(m).split('-'); return `${_MESES_ES[+mm - 1]} ${a}`; };
const _mesEnCurso = () => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit' })
        .formatToParts(new Date());
    return `${p.find(x => x.type === 'year').value}-${p.find(x => x.type === 'month').value}-01`;
};
const _ORIGEN_CIERRE = {
    'inventario (cierre)':  'Cierre automático',
    'inventario (parcial)': 'Mes en curso (parcial)',
    'planilla':             'Planilla anterior',
    'reportes de consumo':  'Reportes de consumo',
    'carga manual':         'Carga manual',
};

async function cargarCierres() {
    const body = document.getElementById('cierreBody');
    if (!body || !esAdmin()) return;
    const { data, error } = await window.clienteSupabase.from('cierres_mensuales')
        .select('*').order('mes', { ascending: false });
    if (error) {
        body.innerHTML = `<tr><td colspan="8" class="panel-empty">No se pudo leer el cierre mensual: ${escHtml(error.message)}</td></tr>`;
        return;
    }
    _cierres = data || [];
    pintarCierres();
}

function pintarCierres() {
    const body = document.getElementById('cierreBody');
    const fmt = n => n == null ? '–' : formatearNumero(n);
    const total = c => (c.legados || 0) + (c.activados || 0);
    if (!_cierres.length) {
        body.innerHTML = '<tr><td colspan="8" class="panel-empty">Todavía no hay meses cargados.</td></tr>';
        document.getElementById('cierreResumen').textContent = '';
        return;
    }
    body.innerHTML = _cierres.map((c, i) => {
        const prev = _cierres[i + 1];
        const v = prev ? total(c) - total(prev) : null;
        const varTxt = v == null ? '' : `<span class="${v > 0 ? 'var-sube' : v < 0 ? 'var-baja' : ''}">${v > 0 ? '+' : ''}${formatearNumero(v)}</span>`;
        const origen = _ORIGEN_CIERRE[c.fuente] || c.fuente || '';
        const titulo = [c.nota, c.actualizado_por && `por ${c.actualizado_por}`].filter(Boolean).join(' · ');
        return `<tr>
            <td><b>${_mesTexto(c.mes)}</b></td>
            <td class="num">${fmt(c.legados)}</td>
            <td class="num">${fmt(c.activados)}</td>
            <td class="num cierre-total">${fmt(total(c))}</td>
            <td class="num">${varTxt}</td>
            <td class="num">${fmt(c.backup)}</td>
            <td class="cierre-origen" title="${escHtml(titulo)}">${escHtml(origen)}</td>
            <td class="td-editar"><button class="btn-lapiz" onclick="editarCierre('${c.mes}')" title="Corregir este mes" aria-label="Corregir ${_mesTexto(c.mes)}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></button></td>
        </tr>`;
    }).join('');
    const u = _cierres[0];
    document.getElementById('cierreResumen').textContent = `· ${_mesTexto(u.mes)}: ${formatearNumero(total(u))} activos`;
}

async function actualizarMesEnCurso() {
    if (!esAdmin()) return;
    const { error } = await window.clienteSupabase.rpc('cerrar_mes', { p_mes: _mesEnCurso(), p_parcial: true });
    if (error) { alert('No se pudo actualizar el mes en curso: ' + error.message); return; }
    document.getElementById('cierreMensual').open = true;
    await cargarCierres();
}

// Formulario para cargar un mes nuevo (sin parámetro) o corregir uno existente
function editarCierre(mes) {
    if (!esAdmin()) return;
    const caja = document.getElementById('cierreForm');
    const c = _cierres.find(x => x.mes === mes) || {};
    document.getElementById('cierreMensual').open = true;
    caja.innerHTML = `
        <label>Mes<input type="month" name="mes" value="${(mes || '').slice(0, 7)}" ${mes ? 'disabled' : ''} required></label>
        <label>ITEM 1 - Legados<input type="number" name="legados" min="0" step="1" value="${c.legados ?? ''}" required></label>
        <label>ITEM 3 - Activados<input type="number" name="activados" min="0" step="1" value="${c.activados ?? ''}" required></label>
        <label>Backup<input type="number" name="backup" min="0" step="1" value="${c.backup ?? ''}"></label>
        <label>Nota<input type="text" name="nota" maxlength="200" value="${escHtml(c.nota || '')}" placeholder="De dónde salen los números"></label>
        <button onclick="guardarCierre()">Guardar</button>
        <button class="btn-accion" onclick="cerrarFormCierre()">Cancelar</button>`;
    caja.hidden = false;
    caja.querySelector(mes ? '[name=legados]' : '[name=mes]').focus();
}

function cerrarFormCierre() {
    const caja = document.getElementById('cierreForm');
    caja.hidden = true; caja.innerHTML = '';
}

async function guardarCierre() {
    const caja = document.getElementById('cierreForm');
    const v = n => caja.querySelector(`[name=${n}]`).value.trim();
    const mes = v('mes'), leg = v('legados'), act = v('activados'), bk = v('backup');
    if (!/^\d{4}-\d{2}$/.test(mes)) { alert('Elegí el mes.'); return; }
    if (!/^\d+$/.test(leg) || !/^\d+$/.test(act)) { alert('Legados y Activados tienen que ser números enteros.'); return; }
    if (bk && !/^\d+$/.test(bk)) { alert('Backup tiene que ser un número entero o quedar vacío.'); return; }
    const existe = _cierres.some(x => x.mes === mes + '-01');
    if (!caja.querySelector('[name=mes]').disabled && existe &&
        !confirm(`${_mesTexto(mes + '-01')} ya está cargado. ¿Reemplazar sus valores?`)) return;
    const fila = {
        mes: mes + '-01', legados: +leg, activados: +act, backup: bk === '' ? null : +bk,
        nota: v('nota') || null, fuente: 'carga manual', por_telefonia: null,
        actualizado_por: (typeof usuarioActual !== 'undefined' && usuarioActual) || null,
        actualizado_en: new Date().toISOString(),
    };
    const { error } = await window.clienteSupabase.from('cierres_mensuales').upsert(fila, { onConflict: 'mes' });
    if (error) { alert('No se pudo guardar: ' + error.message); return; }
    cerrarFormCierre();
    await cargarCierres();
}

function exportarCierres() {
    if (!_cierres.length) { alert('No hay meses para exportar.'); return; }
    const filas = [..._cierres].reverse();
    const aoa = [['Mes', 'ITEM 1 - Legados', 'ITEM 3 - Activados', 'Total activos', 'Backup', 'Origen', 'Nota']];
    filas.forEach((c, i) => {
        const r = i + 2;
        aoa.push([_mesTexto(c.mes), c.legados, c.activados, { f: `B${r}+C${r}`, v: c.legados + c.activados, t: 'n' },
                  c.backup ?? '', _ORIGEN_CIERRE[c.fuente] || c.fuente || '', c.nota || '']);
    });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 18 }, { wch: 16 }, { wch: 18 }, { wch: 14 }, { wch: 10 }, { wch: 24 }, { wch: 60 }];
    for (let r = 2; r <= aoa.length; r++) ['B', 'C', 'D', 'E'].forEach(c => { if (ws[c + r]) ws[c + r].z = '#,##0'; });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Cierre mensual');
    XLSX.writeFile(wb, `Cierre mensual de SIM ${new Date().toISOString().slice(0, 10)}.xlsx`);
}

_despuesDe('cambiarTab', tab => { if (tab === 'inventario') cargarCierres(); });
