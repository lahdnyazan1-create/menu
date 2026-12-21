// ============================================================
//  Lamsa Ops — مكوّنات واجهة مشتركة (تُنتج HTML نصياً)
//  كل الدوال نقية ولا تلمس DOM، لذلك تُختبر في Node.
// ============================================================
import { esc } from '../../ui-utils.js';
import { format, formatCompact, fromMinor } from '../core/money.js';

export { esc };

export function money(minor, currencyCode = 'ILS', compact = false) {
    return compact ? formatCompact(minor, { currencyCode }) : format(minor, { currencyCode });
}

export function plainMoney(minor, currencyCode = 'ILS') {
    return format(minor, { currencyCode, withSymbol: false });
}

export function num(value, digits = 0) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '0';
    return new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

export function qty(value, unit = '') {
    const n = Number(value) || 0;
    const text = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(n);
    return unit ? `${text} ${unitLabel(unit)}` : text;
}

const UNIT_AR = { kg: 'كغ', g: 'غ', l: 'ل', ml: 'مل', piece: 'حبة', pack: 'عبوة', box: 'صندوق' };
export function unitLabel(unit) {
    return UNIT_AR[unit] || unit || '';
}

export function pctText(value, digits = 1) {
    const n = Number(value) || 0;
    return `${n.toFixed(digits)}%`;
}

export function kpiCard({ label, value, hint = '', icon = 'chart-simple', tone = 'default', delta = null, action = null }) {
    const deltaHtml = delta == null ? '' : `<span class="kpi-delta ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)}%</span>`;
    return `
    <div class="kpi ${tone}">
        <div class="kpi-top">
            <span class="kpi-label">${esc(label)}</span>
            <span class="kpi-icon"><i class="fa-solid fa-${icon}"></i></span>
        </div>
        <div class="kpi-value">${value}</div>
        <div class="kpi-foot">${deltaHtml}<span>${esc(hint)}</span>${action ? `<button class="kpi-action" data-act="${esc(action.act)}">${esc(action.label)}</button>` : ''}</div>
    </div>`;
}

export function panel({ title = '', subtitle = '', actions = '', body = '', className = '', icon = '' }) {
    return `
    <section class="panel ${className}">
        ${title || actions ? `
        <header class="panel-head">
            <div>
                <h3>${icon ? `<i class="fa-solid fa-${icon}"></i> ` : ''}${esc(title)}</h3>
                ${subtitle ? `<p class="panel-sub">${esc(subtitle)}</p>` : ''}
            </div>
            <div class="panel-actions">${actions}</div>
        </header>` : ''}
        <div class="panel-body">${body}</div>
    </section>`;
}

export function badge(text, tone = 'default', icon = '') {
    return `<span class="badge ${tone}">${icon ? `<i class="fa-solid fa-${icon}"></i> ` : ''}${esc(text)}</span>`;
}

export function statusBadge(status, map = {}) {
    const item = map[status] || { label: status, tone: 'default' };
    return badge(item.label, item.tone, item.icon);
}

export function button({ label, act = '', tone = 'primary', icon = '', disabled = false, size = '', attrs = '', type = 'button' }) {
    return `<button type="${type}" class="btn ${tone} ${size}" ${act ? `data-act="${esc(act)}"` : ''} ${disabled ? 'disabled' : ''} ${attrs}>${icon ? `<i class="fa-solid fa-${icon}"></i>` : ''}<span>${esc(label)}</span></button>`;
}

export function iconButton({ act, icon, title = '', tone = 'ghost', attrs = '' }) {
    return `<button type="button" class="icon-btn ${tone}" data-act="${esc(act)}" title="${esc(title)}" aria-label="${esc(title)}" ${attrs}><i class="fa-solid fa-${icon}"></i></button>`;
}

export function table({ columns = [], rows = [], emptyText = 'لا توجد بيانات', footer = '', rowAttrs = null }) {
    if (!rows.length) {
        return `<div class="empty-inline"><i class="fa-regular fa-folder-open"></i><span>${esc(emptyText)}</span></div>`;
    }
    const head = columns.map(c => `<th class="${c.align || ''} ${c.className || ''}" style="${c.width ? `width:${c.width}` : ''}">${esc(c.label)}</th>`).join('');
    const body = rows.map((row, idx) => {
        const cells = columns.map(c => {
            const value = typeof c.render === 'function' ? c.render(row, idx) : esc(row[c.key] ?? '—');
            return `<td class="${c.align || ''} ${c.className || ''}">${value}</td>`;
        }).join('');
        const attrs = rowAttrs ? rowAttrs(row, idx) : '';
        return `<tr ${attrs}>${cells}</tr>`;
    }).join('');
    return `<div class="table-wrap"><table class="tbl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${footer}`;
}

export function progressBar(value, { tone = 'accent', label = '' } = {}) {
    const v = Math.max(0, Math.min(100, Number(value) || 0));
    return `<div class="progress"><div class="progress-fill ${tone}" style="width:${v}%"></div></div>${label ? `<span class="progress-label">${esc(label)}</span>` : ''}`;
}

export function tabs({ items, active, act = 'tab' }) {
    return `<div class="tabs">${items.map(item => `
        <button type="button" class="tab ${item.id === active ? 'active' : ''}" data-act="${act}" data-tab="${esc(item.id)}">
            ${item.icon ? `<i class="fa-solid fa-${item.icon}"></i>` : ''}${esc(item.label)}
            ${item.count != null ? `<span class="tab-count">${item.count}</span>` : ''}
        </button>`).join('')}</div>`;
}

export function field({ label, name, type = 'text', value = '', placeholder = '', required = false, hint = '', min = null, max = null, step = null, attrs = '', dir = '' }) {
    return `
    <label class="field">
        <span class="field-label">${esc(label)}${required ? ' <b>*</b>' : ''}</span>
        <input type="${type}" name="${esc(name)}" value="${value == null ? '' : esc(value)}"
            placeholder="${esc(placeholder)}" ${required ? 'required' : ''}
            ${min != null ? `min="${min}"` : ''} ${max != null ? `max="${max}"` : ''} ${step != null ? `step="${step}"` : ''}
            ${dir ? `dir="${dir}"` : ''} ${attrs}>
        ${hint ? `<span class="field-hint">${esc(hint)}</span>` : ''}
    </label>`;
}

export function selectField({ label, name, options = [], value = '', required = false, hint = '', attrs = '', placeholder = '' }) {
    const opts = options.map(o => {
        const val = typeof o === 'string' ? o : o.value;
        const text = typeof o === 'string' ? o : o.label;
        return `<option value="${esc(val)}" ${String(val) === String(value) ? 'selected' : ''}>${esc(text)}</option>`;
    }).join('');
    return `
    <label class="field">
        <span class="field-label">${esc(label)}${required ? ' <b>*</b>' : ''}</span>
        <select name="${esc(name)}" ${required ? 'required' : ''} ${attrs}>
            ${placeholder ? `<option value="">${esc(placeholder)}</option>` : ''}
            ${opts}
        </select>
        ${hint ? `<span class="field-hint">${esc(hint)}</span>` : ''}
    </label>`;
}

export function textareaField({ label, name, value = '', placeholder = '', rows = 3, hint = '' }) {
    return `
    <label class="field">
        <span class="field-label">${esc(label)}</span>
        <textarea name="${esc(name)}" rows="${rows}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>
        ${hint ? `<span class="field-hint">${esc(hint)}</span>` : ''}
    </label>`;
}

export function toggleField({ label, name, checked = false, hint = '' }) {
    return `
    <label class="toggle-field">
        <input type="checkbox" name="${esc(name)}" ${checked ? 'checked' : ''}>
        <span class="toggle-track"><span class="toggle-thumb"></span></span>
        <span class="toggle-text"><b>${esc(label)}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</span>
    </label>`;
}

export function emptyState(icon, title, text = '', action = '') {
    return `<div class="empty-state">
        <div class="empty-icon"><i class="fa-solid fa-${icon}"></i></div>
        <h4>${esc(title)}</h4>
        ${text ? `<p>${esc(text)}</p>` : ''}
        ${action}
    </div>`;
}

export function svgLine(values = [], { height = 120, color = '#c8a24a', fill = 'rgba(200,162,74,0.16)', showArea = true, labels = [] } = {}) {
    const data = (values || []).map(v => Number(v) || 0);
    if (data.length < 2) return `<div class="chart-empty">لا توجد بيانات كافية</div>`;
    const w = 600;
    const h = height;
    const pad = 8;
    const max = Math.max(...data, 1);
    const min = Math.min(...data, 0);
    const range = max - min || 1;
    const stepX = (w - pad * 2) / (data.length - 1);
    const points = data.map((v, i) => {
        const x = pad + i * stepX;
        const y = h - pad - ((v - min) / range) * (h - pad * 2);
        return [x, y];
    });
    const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const area = `${line} L${points[points.length - 1][0].toFixed(1)},${h - pad} L${points[0][0].toFixed(1)},${h - pad} Z`;
    return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="رسم بياني">
        ${showArea ? `<path d="${area}" fill="${fill}"></path>` : ''}
        <path d="${line}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"></path>
        ${points.map((p, i) => i === data.length - 1 ? `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="${color}"></circle>` : '').join('')}
    </svg>`;
}

export function svgBars(items = [], { height = 140, color = '#c8a24a', currencyCode = 'ILS' } = {}) {
    if (!items.length) return `<div class="chart-empty">لا توجد بيانات</div>`;
    const max = Math.max(...items.map(i => i.value), 1);
    return `<div class="bars" style="height:${height}px">
        ${items.map(i => `
            <div class="bar-col" title="${esc(i.label)}: ${money(i.value, currencyCode)}">
                <div class="bar-fill" style="height:${Math.max(2, (i.value / max) * 100)}%; background:${i.color || color}"></div>
                <span class="bar-label">${esc(i.label)}</span>
            </div>`).join('')}
    </div>`;
}

export function svgDonut(segments = [], { size = 120, thickness = 16 } = {}) {
    const total = segments.reduce((a, s) => a + (s.value || 0), 0);
    if (!total) return `<div class="chart-empty">لا توجد بيانات</div>`;
    const r = (size - thickness) / 2;
    const c = 2 * Math.PI * r;
    let offset = 0;
    const circles = segments.map(s => {
        const len = (s.value / total) * c;
        const el = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${s.color}"
            stroke-width="${thickness}" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-offset}"
            transform="rotate(-90 ${size / 2} ${size / 2})"></circle>`;
        offset += len;
        return el;
    }).join('');
    return `<div class="donut-wrap">
        <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${circles}</svg>
        <div class="donut-center"><b>${segments.length}</b><small>فئات</small></div>
    </div>`;
}

export function legend(items = []) {
    return `<div class="legend">${items.map(i => `<span class="legend-item"><i style="background:${i.color}"></i>${esc(i.label)}</span>`).join('')}</div>`;
}

export function chartCard({ title, value, hint, chart, extra = '' }) {
    return `<div class="chart-card">
        <div class="chart-head"><div><span>${esc(title)}</span><b>${value}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</div>${extra}</div>
        ${chart}
    </div>`;
}

export function toolbar({ left = '', right = '' }) {
    return `<div class="toolbar">${left}${right}</div>`;
}

export function searchBox({ value = '', placeholder = 'بحث…', act = 'search', name = 'q' }) {
    return `<div class="search-box"><i class="fa-solid fa-magnifying-glass"></i>
        <input type="search" name="${esc(name)}" value="${esc(value)}" placeholder="${esc(placeholder)}" data-act="${esc(act)}">
    </div>`;
}

export function tabsWithPanels({ items, active, act = 'tab', contents = {} }) {
    return `${tabs({ items, active, act })}
    <div class="tab-panel">${contents[active] || ''}</div>`;
}

export function infoBanner({ icon = 'circle-info', title, text = '', tone = 'info', action = '' }) {
    return `<div class="banner ${tone}">
        <i class="fa-solid fa-${icon}"></i>
        <div class="banner-text"><b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ''}</div>
        ${action}
    </div>`;
}

export function avatar(name = '', { size = 36, tone = 0 } = {}) {
    const initials = String(name).trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('');
    const tones = ['#c8a24a', '#2f7d76', '#8a5a44', '#4a6fa5', '#7a5c9e'];
    const color = tones[Math.abs(tone) % tones.length];
    return `<span class="avatar" style="width:${size}px;height:${size}px;background:${color};font-size:${Math.round(size / 2.6)}px">${esc(initials || '?')}</span>`;
}

export function keyValueList(rows = []) {
    return `<dl class="kv">${rows.map(r => `<div><dt>${esc(r.label)}</dt><dd>${r.value}</dd></div>`).join('')}</dl>`;
}

export function exportCsv(filename, rows) {
    const csv = '\ufeff' + rows.map(r => r.map(cell => `"${String(cell == null ? '' : cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
}

export { fromMinor };
