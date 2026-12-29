import { loadDotEnv, loadConfig } from "./config.mjs";
import { createStore } from "./db.mjs";
import { createBotHandler, createTelegramClient, startPolling } from "./bot.mjs";
import { createHttpServer } from "./web.mjs";

loadDotEnv();
const config = loadConfig();

if (!config.botToken) {
  console.error("Ошибка: не задан BOT_TOKEN в .env или переменных окружения.");
  process.exit(1);
}

const store = createStore(config);
const tg = createTelegramClient(config.botToken);
const botHandler = createBotHandler({ store, config, tg });
const server = createHttpServer({ store, config, botHandler });
const ac = new AbortController();

server.listen(config.port, config.host, async () => {
  console.log(
    `DROZD TRACKER listening on http://${config.host}:${config.port} (storage=${store.backend})`,
  );

  await tg
    .call("setMyCommands", {
      commands: [
        { command: "start", description: "Главное меню и инструкция" },
        { command: "add", description: "Добавить заказ по шагам" },
        { command: "orders", description: "Список заказов и статусы" },
        { command: "stats", description: "Наценка и статистика прибыли" },
        { command: "export", description: "Скачать таблицу Excel (.xlsx)" },
        { command: "table", description: "Открыть живую таблицу" },
        { command: "search", description: "Поиск по клиенту, вещи или ТТН" },
        { command: "allow", description: "Добавить доступ по @username" },
      ],
    })
    .catch((err) => console.warn("setMyCommands warning:", err.message));

  if (config.useWebhook) {
    const webhookUrl = `${config.publicUrl}/telegram`;
    try {
      await tg.call("setWebhook", {
        url: webhookUrl,
        secret_token: config.webhookSecret,
        drop_pending_updates: false,
        allowed_updates: ["message", "callback_query"],
      });
      console.log(`Webhook configured: ${webhookUrl}`);
    } catch (err) {
      console.error("Failed to configure webhook:", err.message);
    }
  } else {
    startPolling({ tg, handler: botHandler, signal: ac.signal });
  }
});

function shutdown() {
  ac.abort();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
