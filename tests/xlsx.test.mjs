import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { buildOrdersWorkbook } from "../src/xlsx.mjs";

function readZipEntries(buf) {
  const files = new Map();
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const nameStart = off + 30;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");
    const dataStart = nameStart + nameLen + extraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    files.set(name, inflateRawSync(compressed).toString("utf8"));
    off = dataStart + compSize;
  }
  return files;
}

test("generates a valid 2-sheet OOXML .xlsx file with formulas and text TTN", () => {
  const orders = [
    {
      id: 1,
      item: "Худі Nike & Co <L>",
      markup: 450,
      client: "Максим Іваненко",
      ttn: "20450987654321",
      status: "received",
      note: "",
      created_at: "2026-12-29T10:00:00.000Z",
      updated_at: "2026-12-29T12:00:00.000Z",
    },
    {
      id: 2,
      item: "Пуховик Corteiz M",
      markup: 700,
      client: "Олег",
      ttn: "20450987654322",
      status: "sent",
      note: "",
      created_at: "2026-12-29T14:00:00.000Z",
      updated_at: "2026-12-29T14:00:00.000Z",
    },
  ];

  const buf = buildOrdersWorkbook(orders);
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);

  const files = readZipEntries(buf);
  for (const req of [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/worksheets/sheet1.xml",
    "xl/worksheets/sheet2.xml",
  ]) {
    assert.ok(files.has(req), `missing ${req}`);
  }

  const s1 = files.get("xl/worksheets/sheet1.xml");
  assert.ok(s1.includes("20450987654321"));
  assert.ok(s1.includes("SUMIF("));
  assert.ok(s1.includes("Худі Nike &amp; Co &lt;L&gt;"));

  const s2 = files.get("xl/worksheets/sheet2.xml");
  assert.ok(s2.includes("2026-12"));
  assert.ok(s2.includes("SUM("));
});
