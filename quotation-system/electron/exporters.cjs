/**
 * 零依赖 XLSX 生成器：直接写出 Office Open XML + ZIP（store 模式）。
 * 使用内联字符串与自定义样式，支持合并单元格、LOGO 图片、A4 横向打印。
 * 不依赖 exceljs，避免打包后间接依赖缺失。
 */
const fs = require('node:fs');

const NAVY = 'FF0B3B72';
const BORDER = 'FFC9D6E6';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colName(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function textCell(ref, style, text) {
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
}

function numCell(ref, style, value) {
  const n = Number.isFinite(value) ? value : 0;
  return `<c r="${ref}" s="${style}"><v>${n}</v></c>`;
}

function row(r, height, cells) {
  const attr = height ? ` ht="${height}" customHeight="1"` : '';
  return `<row r="${r}"${attr}>${cells.join('')}</row>`;
}

/* ---------------- ZIP（store，无需压缩库） ---------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(entries) {
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, end]);
}

/* ---------------- XLSX 内容 ---------------- */

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00&quot;%&quot;"/></numFmts>
<fonts count="12">
<font><sz val="10"/><name val="Microsoft YaHei"/></font>
<font><b/><sz val="22"/><color rgb="${NAVY}"/><name val="Microsoft YaHei"/></font>
<font><sz val="9"/><color rgb="FF7B8BA1"/><name val="Microsoft YaHei"/></font>
<font><sz val="9"/><color rgb="FF33475B"/><name val="Microsoft YaHei"/></font>
<font><sz val="10"/><color rgb="FF44566C"/><name val="Microsoft YaHei"/></font>
<font><b/><sz val="10"/><color rgb="FF1F2937"/><name val="Microsoft YaHei"/></font>
<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
<font><sz val="9.5"/><color rgb="FF1F2937"/><name val="Microsoft YaHei"/></font>
<font><b/><sz val="10"/><color rgb="${NAVY}"/><name val="Microsoft YaHei"/></font>
<font><b/><sz val="12"/><color rgb="${NAVY}"/><name val="Microsoft YaHei"/></font>
<font><sz val="9.5"/><color rgb="FF33475B"/><name val="Microsoft YaHei"/></font>
<font><sz val="8.5"/><color rgb="FF8A99AB"/><name val="Microsoft YaHei"/></font>
</fonts>
<fills count="5">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="${NAVY}"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF2F6FB"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFEEF3FA"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="4">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="${BORDER}"/></left><right style="thin"><color rgb="${BORDER}"/></right><top style="thin"><color rgb="${BORDER}"/></top><bottom style="thin"><color rgb="${BORDER}"/></bottom><diagonal/></border>
<border><left/><right/><top style="thin"><color rgb="FF6B7C93"/></top><bottom/><diagonal/></border>
<border><left/><right/><top/><bottom style="medium"><color rgb="${NAVY}"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="21">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="4" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="6" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="4" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="164" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="8" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="4" fontId="9" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="10" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="10" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="left" vertical="bottom"/></xf>
<xf numFmtId="0" fontId="11" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="3" xfId="0" applyBorder="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="4" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="7" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function buildSheet(quote, logo) {
  const rows = [];
  const merges = [];

  const itemCount = quote.items.length;
  const totalRows = 17 + itemCount;
  const lastRow = Math.max(totalRows + 14, 30);

  merges.push('A1:B4', 'C1:L1', 'C2:L2', 'C3:L3');

  // 抬头
  const titleRow = [];
  for (let c = 1; c <= 12; c++) {
    const ref = `${colName(c)}1`;
    if (c <= 2) continue;
    titleRow.push(textCell(ref, 1, c === 3 ? '报价单' : ''));
  }
  rows[0] = row(1, 30, titleRow);

  const subRow = [];
  for (let c = 3; c <= 12; c++) subRow.push(textCell(`${colName(c)}2`, 2, c === 3 ? 'QUOTATION' : ''));
  rows.push(row(2, 20, subRow));

  const noRow = [];
  for (let c = 3; c <= 12; c++) {
    noRow.push(
      textCell(
        `${colName(c)}3`,
        3,
        c === 3 ? `单号：${quote.quoteNo}    版本：${quote.version}` : '',
      ),
    );
  }
  rows.push(row(3, 20, noRow));
  rows.push(row(4, 10, []));

  const lineRow = [];
  for (let c = 1; c <= 12; c++) lineRow.push(`<c r="${colName(c)}5" s="17"/>`);
  rows.push(row(5, 4, lineRow));

  const meta = [
    ['客户名称', quote.customerName, '联系人', quote.contact],
    ['报价人', quote.quoter, '审批人', quote.approver],
    ['报价单号', quote.quoteNo, '日期', quote.date],
    ['版本', quote.version, '币种', quote.currency === 'CNY' ? '人民币（CNY）' : quote.currency],
    ['联系电话', quote.phone, '报价有效期', quote.validDays > 0 ? `${quote.validDays} 天` : '长期有效'],
  ];
  meta.forEach((m, i) => {
    const r = 6 + i;
    const cells = [];
    for (let c = 1; c <= 12; c++) {
      const ref = `${colName(c)}${r}`;
      if (c <= 2) cells.push(textCell(ref, 4, c === 1 ? m[0] : ''));
      else if (c <= 6) cells.push(textCell(ref, 5, c === 3 ? String(m[1] ?? '') : ''));
      else if (c <= 8) cells.push(textCell(ref, 4, c === 7 ? m[2] : ''));
      else cells.push(textCell(ref, 5, c === 9 ? String(m[3] ?? '') : ''));
    }
    rows.push(row(r, 22, cells));
    merges.push(`A${r}:B${r}`, `C${r}:F${r}`, `G${r}:H${r}`, `I${r}:L${r}`);
  });

  rows.push(row(11, 6, []));

  const headers = ['序号', '产品', '零件号', '零件名称', '规格型号', '单位', '数量', '标准成本', '加成', '单价', '金额', '备注'];
  rows.push(
    row(
      12,
      24,
      headers.map((h, i) => textCell(`${colName(i + 1)}12`, 6, h)),
    ),
  );

  const start = 13;
  if (itemCount === 0) {
    rows.push(row(start, 26, [textCell(`A${start}`, 7, '暂无报价明细')]));
    merges.push(`A${start}:L${start}`);
  } else {
    quote.items.forEach((it, idx) => {
      const r = start + idx;
      const cells = [
        textCell(`A${r}`, 8, String(idx + 1)),
        textCell(`B${r}`, 7, it.productName),
        textCell(`C${r}`, 7, it.partNo),
        textCell(`D${r}`, 7, it.partName),
        textCell(`E${r}`, 7, it.spec),
        textCell(`F${r}`, 8, it.unit),
        numCell(`G${r}`, 20, it.qty),
        numCell(`H${r}`, 9, it.standardCost),
        numCell(`I${r}`, 10, it.markupRate),
        numCell(`J${r}`, 9, it.unitPrice),
        numCell(`K${r}`, 9, it.amount),
        textCell(`L${r}`, 7, it.remark),
      ];
      rows.push(row(r, 20, cells));
    });
  }
  const lastItemRow = itemCount > 0 ? start + itemCount - 1 : start;

  const standardTotal = quote.items.reduce((s, it) => s + it.standardCost * it.qty, 0);
  const quoteTotal = quote.items.reduce((s, it) => s + it.amount, 0);
  const markupTotal = quoteTotal - standardTotal;

  let r = lastItemRow + 1;
  const totals = [
    { label: '标准成本合计', value: standardTotal, grand: false },
    { label: '加成金额', value: markupTotal, grand: false },
    { label: '报价合计（元）', value: quoteTotal, grand: true },
  ];
  for (const t of totals) {
    const cells = [];
    for (let c = 7; c <= 12; c++) {
      const ref = `${colName(c)}${r}`;
      if (c <= 8) cells.push(textCell(ref, t.grand ? 11 : 18, c === 7 ? t.label : ''));
      else cells.push(numCell(ref, t.grand ? 12 : 19, t.value));
    }
    rows.push(row(r, t.grand ? 26 : 20, cells));
    merges.push(`G${r}:H${r}`, `I${r}:L${r}`);
    r++;
  }

  rows.push(row(r, 22, [textCell(`A${r}`, 16, chineseLine(quote, quoteTotal))]));
  merges.push(`A${r}:L${r}`);
  r++;

  const noteText = `备注：${quote.remark || '—'}\n报价有效期：${quote.validDays > 0 ? `自报价之日起 ${quote.validDays} 天内有效` : '长期有效'}`;
  rows.push(row(r, 40, [textCell(`A${r}`, 13, noteText)]));
  merges.push(`A${r}:L${r}`);
  r += 2;

  const signCells = [];
  for (let c = 1; c <= 12; c++) {
    const ref = `${colName(c)}${r}`;
    let text = '';
    if (c === 1) text = `报价人：${quote.quoter}`;
    if (c === 4) text = `审批人：${quote.approver}`;
    if (c === 7) text = '客户确认（签字/盖章）：';
    signCells.push(textCell(ref, 14, text));
  }
  rows.push(row(r, 34, signCells));
  merges.push(`A${r}:C${r}`, `D${r}:F${r}`, `G${r}:L${r}`);
  r += 2;

  const company = quote.companyName || 'BESTE';
  const contact = [quote.companyAddress, quote.companyPhone, quote.companyEmail].filter(Boolean).join(' · ');
  rows.push(
    row(r, 20, [
      textCell(`A${r}`, 15, `${company}${contact ? ' · ' + contact : ''}    本报价单由 ${company} 报价系统生成`),
    ]),
  );
  merges.push(`A${r}:L${r}`);

  const cols = [6, 16, 14, 20, 22, 8, 9, 12, 10, 13, 15, 16]
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
    : '';

  const drawing = logo
    ? '<drawing r:id="rId1"/>'
    : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:L${lastRow}"/>
<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="16"/>
<cols>${cols}</cols>
<sheetData>${rows.join('')}</sheetData>
${mergeXml}
<pageMargins left="0.4" right="0.4" top="0.45" bottom="0.45" header="0.2" footer="0.2"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
${drawing}
</worksheet>`;
}

function chineseLine(quote, total) {
  if (quote.currency !== 'CNY') return `报价合计（${quote.currency || 'CNY'}）：${total.toFixed(2)}`;
  return `报价合计（大写）：${amountToChinese(total)}`;
}

function amountToChinese(value) {
  const fraction = ['角', '分'];
  const digit = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
  const unit = [
    ['元', '万', '亿'],
    ['', '拾', '佰', '仟'],
  ];
  let n = Math.abs(Number.isFinite(value) ? value : 0);
  const head = value < 0 ? '负' : '';
  let s = '';
  for (let i = 0; i < fraction.length; i++) {
    const d = Math.floor(n * 10 * Math.pow(10, i)) % 10;
    s += (digit[d] + fraction[i]).replace(/零./, '');
  }
  s = s || '整';
  n = Math.floor(n);
  for (let i = 0; i < unit[0].length && n > 0; i++) {
    let p = '';
    for (let j = 0; j < unit[1].length && n > 0; j++) {
      p = digit[n % 10] + unit[1][j] + p;
      n = Math.floor(n / 10);
    }
    s = p.replace(/(零.)*零$/, '').replace(/^$/, '零') + unit[0][i] + s;
  }
  return head + s.replace(/(零.)*零元/, '元').replace(/(零.)+/g, '零').replace(/^整$/, '零元整');
}

const DRAWING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<xdr:oneCellAnchor>
<xdr:from><xdr:col>0</xdr:col><xdr:colOff>60000</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>60000</xdr:rowOff></xdr:from>
<xdr:ext cx="1540000" cy="508000"/>
<xdr:pic>
<xdr:nvPicPr><xdr:cNvPr id="1" name="logo.png"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>
<xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1540000" cy="508000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>
</xdr:pic>
<xdr:clientData/>
</xdr:oneCellAnchor>
</xdr:wsDr>`;

/**
 * 生成报价单 Excel。
 * @param {object} quote 报价单（含公司信息字段可空）
 * @param {object} settings 系统设置
 * @param {string} logoPath LOGO 文件路径
 * @returns {Promise<Buffer>}
 */
async function buildQuoteWorkbook(quote, settings, logoPath) {
  const company = settings.companyName || 'BESTE';
  const enriched = {
    ...quote,
    companyName: company,
    companyAddress: settings.address || '',
    companyPhone: settings.phone || '',
    companyEmail: settings.email || '',
  };

  let logo = null;
  try {
    if (logoPath && fs.existsSync(logoPath)) logo = fs.readFileSync(logoPath);
  } catch {
    logo = null;
  }

  const sheet = buildSheet(enriched, logo);

  const entries = [
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${logo ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
    },
    {
      name: 'docProps/core.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:creator>${esc(company)} 报价系统</dc:creator>
<cp:lastModifiedBy>${esc(company)} 报价系统</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:created>
</cp:coreProperties>`,
    },
    {
      name: 'docProps/app.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
<Application>${esc(company)} Quotation</Application>
</Properties>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="报价单" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    { name: 'xl/styles.xml', data: STYLES },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ];

  if (logo) {
    entries.push(
      {
        name: 'xl/worksheets/_rels/sheet1.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`,
      },
      { name: 'xl/drawings/drawing1.xml', data: DRAWING },
      {
        name: 'xl/drawings/_rels/drawing1.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>`,
      },
      { name: 'xl/media/image1.png', data: logo },
    );
  }

  return zipStore(entries);
}

module.exports = { buildQuoteWorkbook };
