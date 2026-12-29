import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOrdersWorkbook } from "../src/xlsx.mjs";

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
  // ZIP signature PK\x03\x04
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);

  // Проверяем целостность ZIP и валидность XML каждого файла через встроенный Python zipfile + ElementTree
  const tmpFile = join(tmpdir(), `drozd-test-${Date.now()}.xlsx`);
  writeFileSync(tmpFile, buf);
  try {
    const out = execFileSync(
      "python3",
      [
        "-c",
        `
import zipfile, xml.etree.ElementTree as ET, sys
with zipfile.ZipFile(sys.argv[1], 'r') as z:
    assert z.testzip() is None, 'corrupt zip'
    names = set(z.namelist())
    for req in ['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']:
        assert req in names, f'missing {req}'
        ET.fromstring(z.read(req))
    s1 = z.read('xl/worksheets/sheet1.xml').decode('utf-8')
    assert '20450987654321' in s1
    assert 'SUMIF(' in s1
    assert 'Худі Nike &amp; Co &lt;L&gt;' in s1
    s2 = z.read('xl/worksheets/sheet2.xml').decode('utf-8')
    assert '2026-12' in s2
print('OK')
`,
        tmpFile,
      ],
      { encoding: "utf8" },
    );
    assert.equal(out.trim(), "OK");
  } finally {
    unlinkSync(tmpFile);
  }
});
