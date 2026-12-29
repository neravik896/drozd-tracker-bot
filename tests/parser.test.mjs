import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOrderMessage } from "../src/parser.mjs";

test("parses 4-line format: Вещь, Наценка, Клиент, ТТН", () => {
  const res = parseOrderMessage(
    "Пуховик Corteiz M\n550\nМаксим Іваненко\n20450987654321",
  );
  assert.equal(res.ok, true);
  assert.equal(res.order.item, "Пуховик Corteiz M");
  assert.equal(res.order.markup, 550);
  assert.equal(res.order.client, "Максим Іваненко");
  assert.equal(res.order.ttn, "20450987654321");
  assert.equal(res.order.status, "sent");
});

test("parses single-line comma-separated and dash-separated messages", () => {
  const comma = parseOrderMessage(
    "Худі Nike L, +450 грн, Максим, 20 4509 8765 4321",
  );
  assert.equal(comma.ok, true);
  assert.equal(comma.order.item, "Худі Nike L");
  assert.equal(comma.order.markup, 450);
  assert.equal(comma.order.client, "Максим");
  assert.equal(comma.order.ttn, "20450987654321");

  const dash = parseOrderMessage(
    "Кросівки NB 42 - 600 ₴ - Олег - 59000123456789 - получено",
  );
  assert.equal(dash.ok, true);
  assert.equal(dash.order.item, "Кросівки NB 42");
  assert.equal(dash.order.markup, 600);
  assert.equal(dash.order.client, "Олег");
  assert.equal(dash.order.ttn, "59000123456789");
  assert.equal(dash.order.status, "received");
});

test("parses labeled Russian and Ukrainian fields in arbitrary order", () => {
  const res = parseOrderMessage(
    "Клієнт: Андрій\nНацінка: 1 200 грн\nТовар: Куртка Stone Island XL\nТТН: 20450111222333\nСтатус: Отказ",
  );
  assert.equal(res.ok, true);
  assert.equal(res.order.client, "Андрій");
  assert.equal(res.order.markup, 1200);
  assert.equal(res.order.item, "Куртка Stone Island XL");
  assert.equal(res.order.ttn, "20450111222333");
  assert.equal(res.order.status, "refused");
});

test("supports order without TTN yet and rejects incomplete messages cleanly", () => {
  const noTtn = parseOrderMessage("Футболка Stussy M\n300\nМаксим");
  assert.equal(noTtn.ok, true);
  assert.equal(noTtn.order.ttn, "");
  assert.equal(noTtn.order.markup, 300);

  const incomplete = parseOrderMessage("Привет");
  assert.equal(incomplete.ok, false);
  assert.ok(incomplete.missing.includes("markup"));
  assert.ok(incomplete.missing.includes("client"));
});
