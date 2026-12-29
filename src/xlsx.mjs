import { deflateRawSync } from "node:zlib";
import { STATUSES } from "./parser.mjs";
import { computeStats } from "./db.mjs";

function xmlEscape(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colLetter(colIndex) {
  let s = "";
  let n = colIndex + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function strCell(ref, value, style = 0) {
  return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function numCell(ref, value, style = 0) {
  return `<c r="${ref}" s="${style}"><v>${Number(value) || 0}</v></c>`;
}

function formulaCell(ref, formula, cachedValue, style = 0) {
  return `<c r="${ref}" s="${style}"><f>${xmlEscape(formula)}</f><v>${Number(cachedValue) || 0}</v></c>`;
}

function formatDateTime(iso, timeZone = "Europe/Kyiv") {
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return String(iso || "").slice(0, 16).replace("T", " ");
  }
}

/* ---------------- Minimal ZIP builder (DEFLATE, valid standard OOXML) ---------------- */
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const compressed = deflateRawSync(raw);
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/* ---------------- Styles:
   0 = default text
   1 = header (dark navy fill, white bold)
   2 = currency (#,##0 "₴")
   3 = status: Отправлено (soft blue fill, dark blue bold)
   4 = status: Получено (soft green fill, dark green bold)
   5 = status: Отказ (soft red fill, dark red bold)
   6 = total label (bold, soft gray fill)
   7 = total currency (bold, soft gray fill, #,##0 "₴")
   8 = integer centered
   9 = mono/text ТТН
---------------- */
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0 &quot;₴&quot;"/>
    <numFmt numFmtId="165" formatCode="@"/>
  </numFmts>
  <fonts count="6">
    <font><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF1D4ED8"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF15803D"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFB91C1C"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
  </fonts>
  <fills count="7">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="10">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="6" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="5" fillId="6" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

function buildOrdersSheetXml(orders, stats, timeZone) {
  const headers = [
    "№",
    "Дата",
    "Вещь",
    "Клиент",
    "Наценка (₴)",
    "ТТН",
    "Статус",
    "Обновлено",
  ];
  const widths = [8, 18, 30, 24, 15, 20, 16, 18];
  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");

  const rowsXml = [];
  rowsXml.push(
    `<row r="1" ht="26" customHeight="1">${headers
      .map((h, i) => strCell(`${colLetter(i)}1`, h, 1))
      .join("")}</row>`,
  );

  // Порядок в таблице: от старых к новым (удобно читать сверху вниз, новые дописываются внизу)
  const chronological = [...orders].sort((a, b) => a.id - b.id);
  let rowNum = 2;

  for (const o of chronological) {
    const stInfo = STATUSES[o.status] || STATUSES.sent;
    const statusStyle = o.status === "received" ? 4 : o.status === "refused" ? 5 : 3;
    const cells = [
      numCell(`A${rowNum}`, o.id, 8),
      strCell(`B${rowNum}`, formatDateTime(o.created_at, timeZone), 0),
      strCell(`C${rowNum}`, o.item, 0),
      strCell(`D${rowNum}`, o.client, 0),
      numCell(`E${rowNum}`, o.markup, 2),
      strCell(`F${rowNum}`, o.ttn || "—", 9),
      strCell(`G${rowNum}`, stInfo.label, statusStyle),
      strCell(`H${rowNum}`, formatDateTime(o.updated_at, timeZone), 0),
    ];
    rowsXml.push(`<row r="${rowNum}" ht="22" customHeight="1">${cells.join("")}</row>`);
    rowNum += 1;
  }

  const lastDataRow = Math.max(2, rowNum - 1);
  const summaryStart = rowNum + 1;

  if (chronological.length > 0) {
    rowsXml.push(
      `<row r="${summaryStart}" ht="24" customHeight="1">` +
        strCell(`C${summaryStart}`, "ЗАРАБОТАНО (Получено)", 6) +
        strCell(`D${summaryStart}`, `${stats.receivedCount} шт.`, 6) +
        formulaCell(
          `E${summaryStart}`,
          `SUMIF(G2:G${lastDataRow},"Получено",E2:E${lastDataRow})`,
          stats.earnedMarkup,
          7,
        ) +
        `</row>`,
    );
    rowsXml.push(
      `<row r="${summaryStart + 1}" ht="24" customHeight="1">` +
        strCell(`C${summaryStart + 1}`, "В ПУТИ (Отправлено)", 6) +
        strCell(`D${summaryStart + 1}`, `${stats.sentCount} шт.`, 6) +
        formulaCell(
          `E${summaryStart + 1}`,
          `SUMIF(G2:G${lastDataRow},"Отправлено",E2:E${lastDataRow})`,
          stats.inTransitMarkup,
          7,
        ) +
        `</row>`,
    );
    rowsXml.push(
      `<row r="${summaryStart + 2}" ht="24" customHeight="1">` +
        strCell(`C${summaryStart + 2}`, "ОТКАЗЫ (не в прибыль)", 6) +
        strCell(`D${summaryStart + 2}`, `${stats.refusedCount} шт.`, 6) +
        formulaCell(
          `E${summaryStart + 2}`,
          `SUMIF(G2:G${lastDataRow},"Отказ",E2:E${lastDataRow})`,
          stats.refusedMarkup,
          7,
        ) +
        `</row>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView tabSelected="1" workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml.join("")}</sheetData>
  <autoFilter ref="A1:H${lastDataRow}"/>
</worksheet>`;
}

function buildMonthlySheetXml(stats) {
  const headers = [
    "Месяц",
    "Всего заказов",
    "Получено",
    "Отправлено",
    "Отказы",
    "Заработано (₴)",
    "В пути (₴)",
  ];
  const widths = [14, 15, 13, 14, 12, 18, 16];
  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");

  const rowsXml = [];
  rowsXml.push(
    `<row r="1" ht="26" customHeight="1">${headers
      .map((h, i) => strCell(`${colLetter(i)}1`, h, 1))
      .join("")}</row>`,
  );

  let rowNum = 2;
  for (const m of stats.monthly) {
    rowsXml.push(
      `<row r="${rowNum}" ht="22" customHeight="1">` +
        strCell(`A${rowNum}`, m.month, 8) +
        numCell(`B${rowNum}`, m.total, 8) +
        numCell(`C${rowNum}`, m.received, 4) +
        numCell(`D${rowNum}`, m.sent, 3) +
        numCell(`E${rowNum}`, m.refused, 5) +
        numCell(`F${rowNum}`, m.earnedMarkup, 2) +
        numCell(`G${rowNum}`, m.inTransitMarkup, 2) +
        `</row>`,
    );
    rowNum += 1;
  }

  if (stats.monthly.length > 0) {
    const lastRow = rowNum - 1;
    rowsXml.push(
      `<row r="${rowNum}" ht="24" customHeight="1">` +
        strCell(`A${rowNum}`, "ИТОГО", 6) +
        formulaCell(`B${rowNum}`, `SUM(B2:B${lastRow})`, stats.totalCount, 6) +
        formulaCell(`C${rowNum}`, `SUM(C2:C${lastRow})`, stats.receivedCount, 6) +
        formulaCell(`D${rowNum}`, `SUM(D2:D${lastRow})`, stats.sentCount, 6) +
        formulaCell(`E${rowNum}`, `SUM(E2:E${lastRow})`, stats.refusedCount, 6) +
        formulaCell(`F${rowNum}`, `SUM(F2:F${lastRow})`, stats.earnedMarkup, 7) +
        formulaCell(`G${rowNum}`, `SUM(G2:G${lastRow})`, stats.inTransitMarkup, 7) +
        `</row>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml.join("")}</sheetData>
</worksheet>`;
}

/**
 * Генерирует готовый .xlsx Buffer с 2 листами: «Заказы» и «Сводка по месяцам».
 */
export function buildOrdersWorkbook(orders, { timeZone = "Europe/Kyiv" } = {}) {
  const stats = computeStats(orders, { period: "all", timeZone });
  const sheet1 = buildOrdersSheetXml(orders, stats, timeZone);
  const sheet2 = buildMonthlySheetXml(stats);

  const entries = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Заказы" sheetId="1" r:id="rId1"/>
    <sheet name="Сводка по месяцам" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    { name: "xl/styles.xml", content: STYLES_XML },
    { name: "xl/worksheets/sheet1.xml", content: sheet1 },
    { name: "xl/worksheets/sheet2.xml", content: sheet2 },
  ];

  return buildZip(entries);
}
