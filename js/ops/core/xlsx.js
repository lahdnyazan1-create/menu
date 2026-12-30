// ============================================================
//  كاتب XLSX بسيط بلا مكتبات خارجية
//  ------------------------------------------------------------
//  * يحزم ملفات OOXML داخل ZIP بطريقة Store (بلا ضغط) عبر CRC32.
//  * كل الخلايا نصوص InlineStr أو أرقام؛ لا SharedStrings ولا معادلات.
//  * كافٍ لتقارير التشغيل: عدة أوراق، رأس مثبّت، تصفية، واتجاه RTL.
// ============================================================

const encoder = new TextEncoder();

function concatBytes(chunks) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

function u16(value) {
    return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function u32(value) {
    const n = value >>> 0;
    return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
}

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c >>> 0;
    }
    return table;
})();

export function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function dosStamp(date = new Date()) {
    const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() / 2) | 0);
    const day = (((date.getFullYear() - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
    return { time, day };
}

/** ZIP بطريقة Store؛ الأسماء ASCII والبيانات UTF-8. */
export function buildZip(files = [], { at = new Date() } = {}) {
    const { time, day } = dosStamp(at);
    const local = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
        const name = encoder.encode(String(file.name));
        const data = file.data instanceof Uint8Array ? file.data : encoder.encode(String(file.data));
        const crc = crc32(data);
        const header = concatBytes([
            u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(time), u16(day),
            u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), name
        ]);
        local.push(header, data);
        central.push(concatBytes([
            u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(time), u16(day),
            u32(crc), u32(data.length), u32(data.length), u16(name.length),
            u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name
        ]));
        offset += header.length + data.length;
    }
    const centralBytes = concatBytes(central);
    const end = concatBytes([
        u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
        u32(centralBytes.length), u32(offset), u16(0)
    ]);
    return concatBytes([...local, centralBytes, end]);
}

export function xmlEscape(value) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function columnName(index) {
    let value = index + 1;
    let name = '';
    while (value > 0) {
        const rem = (value - 1) % 26;
        name = String.fromCharCode(65 + rem) + name;
        value = Math.floor((value - 1) / 26);
    }
    return name;
}

function cellXml(value, ref, style) {
    if (value == null || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value)) {
        return `<c r="${ref}"${style ? ` s="${style}"` : ''}><v>${value}</v></c>`;
    }
    if (typeof value === 'boolean') {
        return `<c r="${ref}" t="b"${style ? ` s="${style}"` : ''}><v>${value ? 1 : 0}</v></c>`;
    }
    return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function sanitizeSheetName(name, index) {
    const cleaned = String(name || `Sheet${index + 1}`).replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31);
    return cleaned || `Sheet${index + 1}`;
}

function sheetXml(sheet) {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const maxCols = rows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
    const widths = Array.from({ length: maxCols }, (_, col) => {
        const longest = rows.reduce((max, row) => {
            const value = Array.isArray(row) ? row[col] : null;
            return Math.max(max, String(value == null ? '' : value).length);
        }, 0);
        return Math.max(9, Math.min(42, longest + 2));
    });
    const lastRef = `${columnName(Math.max(0, maxCols - 1))}${Math.max(1, rows.length)}`;
    const cols = widths.length
        ? `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`
        : '';
    const body = rows.map((row, rowIndex) => {
        const cells = (Array.isArray(row) ? row : []).map((value, colIndex) =>
            cellXml(value, `${columnName(colIndex)}${rowIndex + 1}`, rowIndex === 0 ? 1 : 0)
        ).join('');
        return `<row r="${rowIndex + 1}">${cells}</row>`;
    }).join('');
    const freeze = rows.length > 1
        ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        : '';
    const autoFilter = rows.length > 1 && maxCols
        ? `<autoFilter ref="A1:${columnName(maxCols - 1)}1"/>`
        : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:${lastRef}"/>
<sheetViews><sheetView rightToLeft="1" workbookViewId="0">${freeze}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols}
<sheetData>${body}</sheetData>
${autoFilter}
</worksheet>`;
}

const CONTENT_TYPES = (count) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${Array.from({ length: count }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2">
<font><sz val="11"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><name val="Calibri"/></font>
</fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/**sheets: [{ name, rows: [[...]] }] */
export function buildXlsx(sheets = [], { at = new Date() } = {}) {
    const usedNames = new Set();
    const safe = (Array.isArray(sheets) && sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }]).map((sheet, index) => {
        const base = sanitizeSheetName(sheet?.name, index);
        let name = base;
        let suffix = 2;
        while (usedNames.has(name)) {
            const tail = ` ${suffix++}`;
            name = `${base.slice(0, 31 - tail.length)}${tail}`;
        }
        usedNames.add(name);
        return { name, rows: Array.isArray(sheet?.rows) ? sheet.rows : [] };
    });
    const files = [
        { name: '[Content_Types].xml', data: CONTENT_TYPES(safe.length) },
        { name: '_rels/.rels', data: ROOT_RELS },
        { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${safe.map((sheet, index) => `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets>
</workbook>` },
        { name: 'xl/styles.xml', data: STYLES },
        { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${safe.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${safe.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>` }
    ];
    for (let index = 0; index < safe.length; index += 1) {
        files.push({ name: `xl/worksheets/sheet${index + 1}.xml`, data: sheetXml(safe[index]) });
    }
    return buildZip(files, { at });
}
