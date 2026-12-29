import { test } from "node:test";
import assert from "node:assert/strict";
import { SqliteStore } from "../src/db.mjs";

test("SQLite CRUD, status changes, search, and accurate markup statistics", async (t) => {
  const store = new SqliteStore(":memory:");
  t.after(() => store.close());

  const o1 = await store.createOrder({
    item: "Худі Nike L",
    markup: 450,
    client: "Максим Іваненко",
    ttn: "20450987654321",
    status: "sent",
    createdAt: "2026-12-29T10:00:00.000Z",
  });
  const o2 = await store.createOrder({
    item: "Пуховик Corteiz M",
    markup: 800,
    client: "Олег Петренко",
    ttn: "20450987654322",
    status: "received",
    createdAt: "2026-12-29T12:00:00.000Z",
  });
  const o3 = await store.createOrder({
    item: "Джинси Polar 32",
    markup: 500,
    client: "Дмитро",
    ttn: "20450987654323",
    status: "refused",
    createdAt: "2026-11-15T12:00:00.000Z",
  });

  assert.equal(o1.id, 1);
  assert.equal(o2.status, "received");

  // Проверяем статистику до смены статуса o1
  const st1 = await store.getStats({
    period: "all",
    now: new Date("2026-12-29T20:00:00.000Z"),
  });
  assert.equal(st1.totalCount, 3);
  assert.equal(st1.receivedCount, 1);
  assert.equal(st1.sentCount, 1);
  assert.equal(st1.refusedCount, 1);
  assert.equal(st1.earnedMarkup, 800);
  assert.equal(st1.inTransitMarkup, 450);
  assert.equal(st1.refusedMarkup, 500);
  assert.equal(st1.conversionRate, 50);
  assert.equal(st1.monthly.length, 2);
  assert.equal(st1.monthly[0].month, "2026-12");
  assert.equal(st1.monthly[0].earnedMarkup, 800);

  // Меняем o1 на "Получено" — прибыль должна вырасти с 800 до 1250
  const updated = await store.updateOrder(o1.id, { status: "received" });
  assert.equal(updated.status, "received");

  const stMonth = await store.getStats({
    period: "month",
    now: new Date("2026-12-29T20:00:00.000Z"),
  });
  assert.equal(stMonth.totalCount, 2);
  assert.equal(stMonth.earnedMarkup, 1250);
  assert.equal(stMonth.inTransitMarkup, 0);

  // Поиск по имени клиента и по цифрам ТТН
  const byClient = await store.listOrders({ search: "максим" });
  assert.equal(byClient.total, 1);
  assert.equal(byClient.orders[0].id, o1.id);

  const byTtn = await store.listOrders({ search: "654323" });
  assert.equal(byTtn.total, 1);
  assert.equal(byTtn.orders[0].id, o3.id);

  // Удаление
  assert.equal(await store.deleteOrder(o3.id), true);
  assert.equal((await store.listOrders()).total, 2);
});
