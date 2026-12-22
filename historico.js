// ════════════════════════════════════════════════════════════════
// Inventario → Histórico: cuántas y cuáles líneas estaban activas en cualquier fecha.
// Datos: tabla lineas_historico (tramos de estado por línea) y las funciones
// lineas_al / resumen_lineas_fechas / cambios_lineas (scripts/lineas_historico.sql).
// Un viewer también lo ve, pero sin las líneas en backup: la base no se las
// devuelve (scripts/historico_viewer.sql) y acá no se muestran tarjeta ni columnas.
// ════════════════════════════════════════════════════════════════

const HIST_ESTADOS = { activa: 'Activa', inactiva: 'Inactiva', backup: 'Backup', sin_activar: 'Sin activar' };
const HIST_ORIGEN = { reporte: 'Reporte de consumo', inventario: 'Inventario', excel: 'Reporte mensual' };
const HIST_INICIO = '2026-01-01';                        // primer mes cargado
const _MESES_ES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto',
                   'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const _mesTexto = m => { const [a, mm] = String(m).split('-'); return `${_MESES_ES[+mm - 1]} ${a}`; };
const _histTel = t => String(t ?? '').trim() || 'Sin telefonía';
const _histEst = e => e ? (HIST_ESTADOS[e] || e) : 'No figuraba';
// Los cambios del inventario tienen hora; los de los reportes, solo el día
const _histFecha = (origen, f) => origen === 'inventario' ? formatearFechaHora(f) : formatearFecha(f);
const _histHoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Asuncion' });

// ── Sub-pestañas de Inventario ────────────────────────────────────
function verSubInventario(sub) {
    const hist = sub === 'historico';
    document.getElementById('subtab-inventario').hidden = hist;
    document.getElementById('subtab-historico').hidden = !hist;
    document.getElementById('subBtnInventario').classList.toggle('subtab-activa', !hist);
    document.getElementById('subBtnHistorico').classList.toggle('subtab-activa', hist);
    if (hist) {
        const f = document.getElementById('histFecha');
        if (!f.value) { f.value = _histHoy(); f.max = _histHoy(); document.getElementById('histComparar').max = _histHoy(); }
        if (!document.getElementById('histTarjetas').innerHTML) consultarHistorico();
        cargarEvolucionHistorico();
    }
}

// Todas las filas de una función (PostgREST devuelve de a 1000)
const _histRPC = (fn, args) => traerTodasLasFilas(() => window.clienteSupabase.rpc(fn, args));

const _histResumen = fechas => _histRPC('resumen_lineas_fechas', { p_fechas: fechas });

// ── Consulta: fecha (y comparación opcional) ──────────────────────
async function consultarHistorico() {
    const fecha = document.getElementById('histFecha').value || _histHoy();
    const comp = document.getElementById('histComparar').value;
    const tel = document.getElementById('histTelefonia').value;
    const tarjetas = document.getElementById('histTarjetas');
    const tabla = document.getElementById('histTablaTel');
    const conBackup = !esViewer();
    tarjetas.classList.toggle('sin-backup', !conBackup);
    tarjetas.innerHTML = '<div class="panel-empty">Consultando…</div>';
    tabla.innerHTML = '';
    try {
        const fechas = comp && comp !== fecha ? [fecha, comp] : [fecha];
        const filas = (await _histResumen(fechas)).filter(r => !tel || _norm(r.telefonia) === _norm(tel));
        const de = f => filas.filter(r => r.fecha === f);
        const suma = (rs, k) => rs.reduce((s, r) => s + (r[k] || 0), 0);
        const a = de(fecha), b = comp && comp !== fecha ? de(comp) : null;

        // Tarjetas
        const tarjeta = (titulo, k, clase) => {
            const n = suma(a, k);
            const dif = b ? n - suma(b, k) : null;
            return `<div class="hist-tarjeta ${clase}">
                <span class="hist-tarjeta-tit">${titulo}</span>
                <span class="hist-tarjeta-n">${formatearNumero(n)}</span>
                ${b ? `<span class="hist-tarjeta-dif">${dif > 0 ? '+' : ''}${formatearNumero(dif)} vs ${formatearFecha(comp)} (${formatearNumero(suma(b, k))})</span>` : ''}
            </div>`;
        };
        tarjetas.innerHTML = `<div class="hist-tarjetas-tit">Al ${formatearFecha(fecha)}${tel ? ' · ' + escHtml(tel) : ''}</div>` +
            tarjeta('Activas', 'activas', 'hist-activas') + tarjeta('Inactivas', 'inactivas', 'hist-inactivas') +
            (conBackup ? tarjeta('Backup', 'backup', 'hist-backup') : '') + tarjeta('Sin activar (stock)', 'sin_activar', 'hist-sin-activar');

        // Por telefonía
        document.getElementById('histTituloTel').textContent = `Por telefonía · al ${formatearFecha(fecha)}`;
        const tels = [...new Set([...a, ...(b || [])].map(r => _histTel(r.telefonia)))].sort();
        const fila = (rs, t) => rs.find(r => _histTel(r.telefonia) === t) || {};
        const num = v => `<td class="num">${formatearNumero(v || 0)}</td>`;
        const difTd = v => `<td class="num ${v > 0 ? 'hist-sube' : v < 0 ? 'hist-baja' : ''}">${v > 0 ? '+' : ''}${formatearNumero(v)}</td>`;
        const cab = `<thead><tr><th>Telefonía</th><th class="num">Activas</th><th class="num">Inactivas</th>${conBackup ? '<th class="num">Backup</th>' : ''}<th class="num">Sin activar</th>
            ${b ? `<th class="num">Activas al ${formatearFecha(comp)}</th><th class="num">Diferencia</th>` : ''}</tr></thead>`;
        const cuerpo = tels.map(t => {
            const x = fila(a, t), y = b ? fila(b, t) : null;
            return `<tr><td>${escHtml(t)}</td>${num(x.activas)}${num(x.inactivas)}${conBackup ? num(x.backup) : ''}${num(x.sin_activar)}
                ${b ? num(y.activas) + difTd((x.activas || 0) - (y.activas || 0)) : ''}</tr>`;
        }).join('');
        const total = `<tr class="hist-total"><td>Total</td>${num(suma(a, 'activas'))}${num(suma(a, 'inactivas'))}${conBackup ? num(suma(a, 'backup')) : ''}${num(suma(a, 'sin_activar'))}
            ${b ? num(suma(b, 'activas')) + difTd(suma(a, 'activas') - suma(b, 'activas')) : ''}</tr>`;
        tabla.innerHTML = cab + `<tbody>${tels.length ? cuerpo + total
            : '<tr><td colspan="7" class="panel-empty">No hay líneas registradas a esa fecha.</td></tr>'}</tbody>`;

        await _histCambios(b ? (comp < fecha ? comp : fecha) : null, b ? (comp < fecha ? fecha : comp) : null, tel);
    } catch (e) {
        console.error('Histórico:', e);
        tarjetas.innerHTML = `<div class="panel-empty">No se pudo consultar el histórico: ${escHtml(e.message || e)}</div>`;
    }
}

// ── Altas y bajas entre las dos fechas ────────────────────────────
async function _histCambios(desde, hasta, tel) {
    const caja = document.getElementById('histCambiosCaja');
    if (!desde) { caja.hidden = true; return; }
    caja.hidden = false;
    // Cambios ocurridos DESPUÉS del día "desde" y hasta el final del día "hasta"
    const sig = new Date(desde + 'T12:00:00'); sig.setDate(sig.getDate() + 1);
    const desdeSig = sig.toLocaleDateString('en-CA');
    document.getElementById('histTituloCambios').textContent = `Altas y bajas del ${formatearFecha(desdeSig)} al ${formatearFecha(hasta)}`;
    const t = document.getElementById('histTablaCambios');
    const info = document.getElementById('histCambiosInfo');
    t.innerHTML = '<tbody><tr><td class="panel-empty">Cargando…</td></tr></tbody>';
    const filas = desdeSig > hasta ? [] : (await _histRPC('cambios_lineas', { p_desde: desdeSig, p_hasta: hasta }))
        .filter(r => !tel || _norm(r.telefonia) === _norm(tel));
    const cuenta = k => filas.filter(r => r.estado_nuevo === k).length;
    info.textContent = filas.length
        ? `${formatearNumero(filas.length)} cambio(s): ${cuenta('activa')} a activa, ${cuenta('inactiva')} a inactiva, ${esViewer() ? '' : `${cuenta('backup')} a backup, `}${cuenta('sin_activar')} a sin activar.` +
          (filas.length > 300 ? ' Se muestran los últimos 300; el detalle completo sale en Reporte → "Altas y bajas entre fechas".' : '')
        : 'Sin cambios de estado entre esas fechas.';
    const ver = filas.slice(-300).reverse();
    t.innerHTML = filas.length ? `<thead><tr><th>Fecha</th><th>Número</th><th>ICCID</th><th>Telefonía</th><th>RC</th><th>Antes</th><th>Después</th><th>Origen</th><th>Por</th></tr></thead>
        <tbody>${ver.map(r => `<tr>
            <td>${_histFecha(r.origen, r.fecha)}</td>
            <td>${escHtml(r.numero || '')}</td><td>${escHtml(r.iccid || '')}</td><td>${escHtml(_histTel(r.telefonia))}</td>
            <td>${escHtml(r.rc_codigo || '')}</td>
            <td><span class="hist-est hist-est-${r.estado_anterior || 'nuevo'}">${_histEst(r.estado_anterior)}</span></td>
            <td><span class="hist-est hist-est-${r.estado_nuevo}">${_histEst(r.estado_nuevo)}</span></td>
            <td>${escHtml(HIST_ORIGEN[r.origen] || r.origen || '')}</td><td>${escHtml(r.usuario || '')}</td></tr>`).join('')}</tbody>` : '';
}

// ── Evolución: activas al último día de cada mes ──────────────────
function _histFinesDeMes(desde = HIST_INICIO, hasta = _histHoy()) {
    const fechas = [];
    let [a, m] = desde.split('-').map(Number);
    for (;;) {
        const fin = new Date(a, m, 0).toLocaleDateString('en-CA');   // último día del mes
        if (fin >= hasta) { fechas.push(hasta); break; }
        fechas.push(fin);
        if (++m > 12) { m = 1; a++; }
    }
    return fechas;
}

async function cargarEvolucionHistorico() {
    const t = document.getElementById('histTablaEvol');
    try {
        const fechas = _histFinesDeMes();
        const filas = await _histResumen(fechas);
        const tels = [...new Set(filas.filter(r => r.activas).map(r => _histTel(r.telefonia)))].sort();
        let anterior = null;
        const cuerpo = fechas.map((f, i) => {
            const rs = filas.filter(r => r.fecha === f);
            const tot = rs.reduce((s, r) => s + r.activas, 0);
            const dif = anterior === null ? null : tot - anterior;
            anterior = tot;
            const esHoy = i === fechas.length - 1 && f === _histHoy();
            return `<tr><td>${_mesTexto(f.substring(0, 7) + '-01')}${esHoy ? ' <span class="hist-hoy">(hoy)</span>' : ''}</td>
                ${tels.map(tl => `<td class="num">${formatearNumero(rs.find(r => _histTel(r.telefonia) === tl)?.activas || 0)}</td>`).join('')}
                <td class="num"><strong>${formatearNumero(tot)}</strong></td>
                <td class="num ${dif > 0 ? 'hist-sube' : dif < 0 ? 'hist-baja' : ''}">${dif === null ? '' : (dif > 0 ? '+' : '') + formatearNumero(dif)}</td>
                ${esViewer() ? '' : `<td class="num">${formatearNumero(rs.reduce((s, r) => s + r.backup, 0))}</td>`}</tr>`;
        }).reverse().join('');
        t.innerHTML = `<thead><tr><th>Mes</th>${tels.map(tl => `<th class="num">${escHtml(tl)}</th>`).join('')}
            <th class="num">Total activas</th><th class="num">Variación</th>${esViewer() ? '' : '<th class="num">Backup</th>'}</tr></thead><tbody>${cuerpo}</tbody>`;
    } catch (e) {
        console.error('Histórico (evolución):', e);
        t.innerHTML = `<tbody><tr><td class="panel-empty">No se pudo cargar: ${escHtml(e.message || e)}</td></tr></tbody>`;
    }
}
