import { test } from "node:test";
import assert from "node:assert/strict";
import { SqliteStore } from "../src/db.mjs";
import { createBotHandler } from "../src/bot.mjs";
import { createHttpServer } from "../src/web.mjs";

test("End-to-end bot flow: free-form add, status buttons, stats, Excel export, auth, and live web table", async (t) => {
  const store = new SqliteStore(":memory:");
  t.after(() => store.close());

  const calls = [];
  const docs = [];
  const tg = {
    async call(method, payload) {
      calls.push({ method, payload });
      return { message_id: calls.length };
    },
    async sendDocument(chatId, filename, buffer, caption) {
      docs.push({ chatId, filename, size: buffer.length, caption });
      return { message_id: 999 };
    },
  };

  const config = {
    botToken: "12345:TEST",
    publicUrl: "https://tracker.example.com",
    useWebhook: true,
    webhookSecret: "secret-webhook-token-1234567890",
    tableSecret: "secret-table-key-1234567890",
    allowedUsernames: ["drozdmanager"],
    allowedUserIds: [],
    timezone: "Europe/Kyiv",
    port: 0,
  };

  const handler = createBotHandler({ store, config, tg });

  // 1. Посторонний пользователь получает отказ
  const denied = await handler.handleUpdate({
    message: {
      chat: { id: 999, type: "private" },
      from: { id: 999, username: "stranger" },
      text: "/start",
    },
  });
  assert.equal(denied, "denied");

  // 2. Авторизованный владелец отправляет свободное сообщение с заказом
  const created = await handler.handleUpdate({
    message: {
      chat: { id: 100, type: "private" },
      from: { id: 100, username: "drozdmanager" },
      text: "Пуховик Corteiz M\n550\nМаксим Іваненко\n20450987654321",
    },
  });
  assert.equal(created, "created");
  const lastMsg = calls.at(-1);
  assert.equal(lastMsg.method, "sendMessage");
  assert.match(lastMsg.payload.text, /Пуховик Corteiz M/);
  assert.match(lastMsg.payload.text, /550 ₴/);
  assert.match(lastMsg.payload.text, /20450987654321/);

  // 3. Нажимает кнопку «✅ Получено» под заказом #1
  const stRes = await handler.handleUpdate({
    callback_query: {
      id: "cb1",
      from: { id: 100, username: "drozdmanager" },
      message: { chat: { id: 100, type: "private" }, message_id: 2 },
      data: "st:1:received",
    },
  });
  assert.equal(stRes, "status:received");
  assert.equal((await store.getOrder(1)).status, "received");

  // 4. Запрашивает статистику
  const statRes = await handler.handleUpdate({
    message: {
      chat: { id: 100, type: "private" },
      from: { id: 100, username: "drozdmanager" },
      text: "💰 Статистика",
    },
  });
  assert.equal(statRes, "stats");
  assert.match(calls.at(-1).payload.text, /550 ₴/);

  // 5. Выгружает Excel прямо в чат
  const expRes = await handler.handleUpdate({
    message: {
      chat: { id: 100, type: "private" },
      from: { id: 100, username: "drozdmanager" },
      text: "📥 Таблица Excel",
    },
  });
  assert.equal(expRes, "export");
  assert.equal(docs.length, 1);
  assert.match(docs[0].filename, /^drozd-orders-\d{4}-\d{2}-\d{2}\.xlsx$/);
  assert.ok(docs[0].size > 500);

  // 6. Проверяем HTTP сервер (живая таблица + API + webhook + healthz)
  const server = createHttpServer({ store, config, botHandler: handler });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const health = await (await fetch(`${base}/healthz`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.orders, 1);

  // Без ключа API закрыт
  assert.equal((await fetch(`${base}/api/orders`)).status, 401);

  // С ключом возвращает заказы и статистику
  const apiRes = await (
    await fetch(`${base}/api/orders?key=${config.tableSecret}`)
  ).json();
  assert.equal(apiRes.orders.length, 1);
  assert.equal(apiRes.stats.earnedMarkup, 550);

  // Меняем статус через API веб-таблицы на "Отказ" -> прибыль становится 0
  const patchRes = await (
    await fetch(`${base}/api/orders/1?key=${config.tableSecret}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "refused" }),
    })
  ).json();
  assert.equal(patchRes.order.status, "refused");
  assert.equal((await store.getStats()).earnedMarkup, 0);

  // Вебхук без правильного секрета даёт 403
  assert.equal(
    (await fetch(`${base}/telegram`, { method: "POST", body: "{}" })).status,
    403,
  );

  // Экспорт Excel через веб-таблицу
  const xlsxRes = await fetch(
    `${base}/api/export.xlsx?key=${config.tableSecret}`,
  );
  assert.equal(xlsxRes.status, 200);
  const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
  assert.equal(xlsxBytes[0], 0x50);
  assert.equal(xlsxBytes[1], 0x4b);
});
