import {
  STATUSES,
  normalizeTtn,
  parseMarkup,
  parseOrderMessage,
} from "./parser.mjs";
import { buildOrdersWorkbook } from "./xlsx.mjs";
import {
  escHtml,
  formatMoney,
  formatOrderCard,
  formatStatsText,
  formatWelcomeText,
  mainReplyKeyboard,
  orderKeyboard,
  ordersListKeyboard,
} from "./formatters.mjs";

const PAGE_SIZE = 8;

export function createTelegramClient(botToken, fetchImpl = fetch) {
  const apiBase = `https://api.telegram.org/bot${botToken}`;

  async function call(method, payload = {}) {
    const res = await fetchImpl(`${apiBase}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000),
    });
    const data = await res.json();
    if (!data.ok) {
      const err = new Error(
        `Telegram API ${method} failed: ${data.description || res.status}`,
      );
      err.code = data.error_code;
      throw err;
    }
    return data.result;
  }

  async function sendDocument(chatId, filename, buffer, caption = "", replyMarkup = undefined) {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    if (caption) {
      form.set("caption", caption);
      form.set("parse_mode", "HTML");
    }
    if (replyMarkup) {
      form.set("reply_markup", JSON.stringify(replyMarkup));
    }
    form.set(
      "document",
      new Blob([new Uint8Array(buffer)], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      filename,
    );
    const res = await fetchImpl(`${apiBase}/sendDocument`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    if (!data.ok) {
      throw new Error(`Telegram sendDocument failed: ${data.description || res.status}`);
    }
    return data.result;
  }

  return { call, sendDocument };
}

export function createBotHandler({ store, config, tg }) {
  // Простое состояние диалога (шаги добавления, редактирования, поиска) по userId
  const sessions = new Map();

  function tableUrl() {
    if (!config.publicUrl) return "";
    return `${config.publicUrl}/table?key=${encodeURIComponent(config.tableSecret)}`;
  }

  async function getExtraUsernames() {
    const raw = await store.getSetting("extra_usernames");
    if (!raw) return [];
    return raw
      .split(",")
      .map((s) => s.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean);
  }

  async function isAuthorized(user) {
    if (!user || !user.id) return false;
    const uid = Number(user.id);
    const uname = String(user.username || "").trim().replace(/^@/, "").toLowerCase();

    if (config.allowedUserIds.includes(uid)) return true;
    if (uname && config.allowedUsernames.includes(uname)) return true;

    const extras = await getExtraUsernames();
    if (uname && extras.includes(uname)) return true;

    const ownerId = await store.getSetting("owner_user_id");
    if (ownerId && Number(ownerId) === uid) return true;

    const hasStaticRules =
      config.allowedUserIds.length > 0 || config.allowedUsernames.length > 0;
    if ((!hasStaticRules || config.autoBindOwner) && !ownerId) {
      await store.setSetting("owner_user_id", String(uid));
      return true;
    }

    return false;
  }

  async function sendText(chatId, text, replyMarkup = undefined) {
    return tg.call("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  async function sendStats(chatId) {
    const tz = config.timezone;
    const [all, month, week, today] = await Promise.all([
      store.getStats({ period: "all", timeZone: tz }),
      store.getStats({ period: "month", timeZone: tz }),
      store.getStats({ period: "week", timeZone: tz }),
      store.getStats({ period: "today", timeZone: tz }),
    ]);
    const inlineRows = [
      [{ text: "📥 Скачать Excel", callback_data: "export:xlsx" }],
    ];
    const url = tableUrl();
    if (url.startsWith("https://")) {
      inlineRows[0].push({ text: "📊 Живая таблица", web_app: { url } });
    }
    await sendText(
      chatId,
      formatStatsText(all, month, week, today),
      { inline_keyboard: inlineRows },
    );
  }

  async function sendOrdersList(chatId, filter = "all", page = 0, editMessageId = null) {
    const { orders, total } = await store.listOrders({
      status: filter,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    });
    const filterTitle =
      filter === "all"
        ? "Все заказы"
        : `${STATUSES[filter]?.emoji || ""} ${STATUSES[filter]?.label || filter}`;

    const text =
      total === 0
        ? `<b>📋 ${filterTitle}</b>\n\nЗаказов пока нет. Просто напиши заказ сообщением или нажми <b>«➕ Добавить заказ»</b>.`
        : `<b>📋 ${filterTitle}</b> (всего: ${total})\nНажми на заказ, чтобы изменить статус или ТТН:`;

    const markup = ordersListKeyboard(orders, filter, page, total, PAGE_SIZE);

    if (editMessageId) {
      await tg
        .call("editMessageText", {
          chat_id: chatId,
          message_id: editMessageId,
          text,
          parse_mode: "HTML",
          reply_markup: markup,
        })
        .catch(() => {});
    } else {
      await sendText(chatId, text, markup);
    }
  }

  async function sendExcelExport(chatId) {
    const { orders } = await store.listOrders({ limit: 50000 });
    const stats = await store.getStats({ period: "all", timeZone: config.timezone });
    const buf = buildOrdersWorkbook(orders, { timeZone: config.timezone });
    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `drozd-orders-${dateTag}.xlsx`;
    const caption =
      `📊 <b>Таблица заказов (${stats.totalCount} шт.)</b>\n` +
      `✅ Получено: <b>+${formatMoney(stats.earnedMarkup)}</b> (${stats.receivedCount})\n` +
      `📦 В пути: <b>${formatMoney(stats.inTransitMarkup)}</b> (${stats.sentCount})\n` +
      `❌ Отказ: ${stats.refusedCount}`;
    await tg.sendDocument(chatId, filename, buf, caption);
  }

  async function handleSessionInput(chatId, userId, text) {
    const session = sessions.get(userId);
    if (!session) return false;

    if (/^(?:\/cancel|отмена|скасувати)$/i.test(text)) {
      sessions.delete(userId);
      await sendText(chatId, "Действие отменено.", mainReplyKeyboard(tableUrl()));
      return true;
    }

    if (session.mode === "add") {
      if (session.step === "item") {
        session.draft.item = text.slice(0, 200);
        session.step = "markup";
        await sendText(chatId, "2/4 · Введи <b>наценку в грн</b> (например: <code>450</code>):");
        return true;
      }
      if (session.step === "markup") {
        const val = parseMarkup(text);
        if (val === null) {
          await sendText(chatId, "Укажи число наценки в гривнах, например: <code>450</code>.");
          return true;
        }
        session.draft.markup = val;
        session.step = "client";
        await sendText(chatId, "3/4 · Введи <b>имя клиента</b> (например: <code>Максим Іваненко</code>):");
        return true;
      }
      if (session.step === "client") {
        session.draft.client = text.slice(0, 120);
        session.step = "ttn";
        await sendText(
          chatId,
          "4/4 · Введи <b>номер ТТН</b> (14 цифр) или напиши <code>-</code>, если ТТН пока нет:",
        );
        return true;
      }
      if (session.step === "ttn") {
        const isSkip = /^(?:-|—|нет|нема|немає|пропустить)$/i.test(text);
        session.draft.ttn = isSkip ? "" : normalizeTtn(text) || text.slice(0, 32);
        sessions.delete(userId);
        const order = await store.createOrder({
          ...session.draft,
          status: "sent",
          createdBy: userId,
        });
        await sendText(
          chatId,
          `✨ Добавлено в таблицу!\n\n${formatOrderCard(order, config.timezone)}`,
          orderKeyboard(order),
        );
        return true;
      }
    }

    if (session.mode === "edit") {
      const { orderId, field } = session;
      let patch = {};
      if (field === "ttn") {
        const isClear = /^(?:-|—|нет|удалить|очистить)$/i.test(text);
        patch.ttn = isClear ? "" : normalizeTtn(text) || text.slice(0, 32);
      } else if (field === "markup") {
        const val = parseMarkup(text);
        if (val === null) {
          await sendText(chatId, "Введи корректное число наценки, например: <code>500</code>.");
          return true;
        }
        patch.markup = val;
      }
      sessions.delete(userId);
      const updated = await store.updateOrder(orderId, patch);
      if (!updated) {
        await sendText(chatId, `Заказ #${orderId} не найден.`);
        return true;
      }
      await sendText(
        chatId,
        `✅ Обновлено!\n\n${formatOrderCard(updated, config.timezone)}`,
        orderKeyboard(updated),
      );
      return true;
    }

    if (session.mode === "search") {
      sessions.delete(userId);
      const { orders, total } = await store.listOrders({ search: text, limit: PAGE_SIZE });
      if (!total) {
        await sendText(
          chatId,
          `По запросу <b>«${escHtml(text)}»</b> ничего не найдено.`,
          mainReplyKeyboard(tableUrl()),
        );
        return true;
      }
      const rows = orders.map((o) => {
        const st = STATUSES[o.status] || STATUSES.sent;
        return [
          {
            text: `${st.emoji} #${o.id} ${o.client} · ${o.item} (+${o.markup}₴)`,
            callback_data: `open:${o.id}`,
          },
        ];
      });
      await sendText(
        chatId,
        `🔍 Найдено по запросу <b>«${escHtml(text)}»</b>: ${total}`,
        { inline_keyboard: rows },
      );
      return true;
    }

    return false;
  }

  async function handleMessage(msg) {
    const chatId = msg.chat?.id;
    const user = msg.from;
    if (!chatId || !user || user.is_bot || msg.chat?.type !== "private") {
      return "ignored";
    }

    if (!(await isAuthorized(user))) {
      await sendText(chatId, "⛔ Доступ ограничен. Этот бот предназначен только для владельца.");
      return "denied";
    }

    const text = String(msg.text || "").trim();
    if (!text) return "ignored";

    const cmd = text.split(/\s+/)[0].replace(/@\w+$/, "").toLowerCase();

    // Команды и кнопки главного меню всегда сбрасывают текущий диалог
    if (cmd === "/start" || cmd === "/help") {
      sessions.delete(user.id);
      await sendText(chatId, formatWelcomeText(), mainReplyKeyboard(tableUrl()));
      return "welcome";
    }

    if (cmd === "/add" || text === "➕ Добавить заказ") {
      sessions.set(user.id, { mode: "add", step: "item", draft: {} });
      await sendText(
        chatId,
        "1/4 · Напиши <b>название вещи</b> (например: <code>Худі Nike L</code>):\n<i>Для отмены напиши /cancel</i>",
      );
      return "add_start";
    }

    if (cmd === "/orders" || cmd === "/list" || text === "📋 Заказы") {
      sessions.delete(user.id);
      await sendOrdersList(chatId, "all", 0);
      return "list";
    }

    if (cmd === "/stats" || text === "💰 Статистика") {
      sessions.delete(user.id);
      await sendStats(chatId);
      return "stats";
    }

    if (cmd === "/export" || cmd === "/excel" || text === "📥 Таблица Excel") {
      sessions.delete(user.id);
      await sendExcelExport(chatId);
      return "export";
    }

    if (cmd === "/table" || text === "📊 Живая таблица") {
      sessions.delete(user.id);
      const url = tableUrl();
      if (url) {
        const btn = url.startsWith("https://")
          ? { text: "📊 Открыть таблицу", web_app: { url } }
          : { text: "📊 Открыть таблицу", url };
        await sendText(
          chatId,
          "Открой живую таблицу — все заказы, фильтры, статусы и подсчёт наценки синхронизируются с ботом в реальном времени:",
          { inline_keyboard: [[btn]] },
        );
      } else {
        await sendText(
          chatId,
          `Локальная веб-таблица доступна по адресу: <code>http://localhost:${config.port}/table?key=${escHtml(config.tableSecret)}</code>\nА в чате всегда можно скачать Excel по кнопке <b>«📥 Таблица Excel»</b>.`,
        );
      }
      return "table";
    }

    if (cmd === "/allow") {
      sessions.delete(user.id);
      const target = text.slice(cmd.length).trim().replace(/^@/, "").toLowerCase();
      if (!target || !/^[a-z0-9_]{3,32}$/.test(target)) {
        const extras = await getExtraUsernames();
        const allAllowed = [...new Set([...config.allowedUsernames, ...extras])];
        await sendText(
          chatId,
          `👥 Доступ открыт для: ${allAllowed.length ? allAllowed.map((u) => `@${escHtml(u)}`).join(", ") : "владельца"}.\n\nЧтобы добавить пользователя: <code>/allow @username</code>`,
        );
        return "allow_help";
      }
      const extras = await getExtraUsernames();
      if (!extras.includes(target)) {
        extras.push(target);
        await store.setSetting("extra_usernames", extras.join(","));
      }
      await sendText(chatId, `✅ Пользователь <b>@${escHtml(target)}</b> добавлен в доступ.`);
      return "allowed";
    }

    if (cmd === "/search" || text === "🔍 Поиск") {
      const arg = text.startsWith("/search") ? text.slice(7).trim() : "";
      if (arg) {
        sessions.set(user.id, { mode: "search" });
        await handleSessionInput(chatId, user.id, arg);
        return "search";
      }
      sessions.set(user.id, { mode: "search" });
      await sendText(
        chatId,
        "🔍 Напиши имя клиента, вещь или цифры ТТН для поиска (например: <code>Максим</code>):",
      );
      return "search_prompt";
    }

    // Если активен пошаговый ввод / редактирование / поиск
    if (await handleSessionInput(chatId, user.id, text)) {
      return "session";
    }

    // Иначе — умный разбор свободного сообщения о заказе
    const parsed = parseOrderMessage(text);
    if (parsed.ok) {
      const order = await store.createOrder({
        ...parsed.order,
        createdBy: user.id,
      });
      await sendText(
        chatId,
        `✨ Добавлено в таблицу!\n\n${formatOrderCard(order, config.timezone)}`,
        orderKeyboard(order),
      );
      return "created";
    }

    const fieldNames = {
      item: "вещь",
      markup: "наценку (число в грн)",
      client: "имя клиента",
    };
    const missingText = parsed.missing.map((k) => fieldNames[k] || k).join(", ");
    await sendText(
      chatId,
      `Не хватило данных: <b>${missingText}</b>.\n\nНапиши в таком формате:\n<code>Худі Nike L\n450\nМаксим\n20450987654321</code>\n\nИли нажми <b>«➕ Добавить заказ»</b> по шагам.`,
      mainReplyKeyboard(tableUrl()),
    );
    return "parse_help";
  }

  async function handleCallback(cb) {
    const user = cb.from;
    const chatId = cb.message?.chat?.id;
    const msgId = cb.message?.message_id;
    if (!user || !chatId) return "ignored";

    if (!(await isAuthorized(user))) {
      await tg
        .call("answerCallbackQuery", {
          callback_query_id: cb.id,
          text: "⛔ Нет доступа",
          show_alert: true,
        })
        .catch(() => {});
      return "denied";
    }

    const data = String(cb.data || "");

    // Смена статуса: st:<id>:<sent|received|refused>
    const stMatch = /^st:(\d+):(sent|received|refused)$/.exec(data);
    if (stMatch) {
      const id = Number(stMatch[1]);
      const nextStatus = stMatch[2];
      const updated = await store.updateOrder(id, { status: nextStatus });
      if (!updated) {
        await tg
          .call("answerCallbackQuery", {
            callback_query_id: cb.id,
            text: "Заказ не найден",
          })
          .catch(() => {});
        return "not_found";
      }
      const info = STATUSES[nextStatus];
      const note =
        nextStatus === "received"
          ? `${info.emoji} ${info.label} (+${formatMoney(updated.markup)} в прибыль)`
          : `${info.emoji} ${info.label}`;
      await tg
        .call("answerCallbackQuery", { callback_query_id: cb.id, text: note })
        .catch(() => {});
      if (msgId) {
        await tg
          .call("editMessageText", {
            chat_id: chatId,
            message_id: msgId,
            text: formatOrderCard(updated, config.timezone),
            parse_mode: "HTML",
            reply_markup: orderKeyboard(updated),
          })
          .catch(() => {});
      }
      return `status:${nextStatus}`;
    }

    // Пагинация / фильтры списка заказов: list:<filter>:<page>
    const listMatch = /^list:(all|sent|received|refused):(\d+)$/.exec(data);
    if (listMatch) {
      await tg.call("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
      await sendOrdersList(chatId, listMatch[1], Number(listMatch[2]), msgId);
      return "list";
    }

    // Открыть карточку заказа из списка: open:<id>
    const openMatch = /^open:(\d+)$/.exec(data);
    if (openMatch) {
      await tg.call("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
      const order = await store.getOrder(Number(openMatch[1]));
      if (!order) {
        await sendText(chatId, "Заказ не найден.");
        return "not_found";
      }
      await sendText(
        chatId,
        formatOrderCard(order, config.timezone),
        orderKeyboard(order),
      );
      return "open";
    }

    // Редактирование поля заказа: edit:<id>:<ttn|markup>
    const editMatch = /^edit:(\d+):(ttn|markup)$/.exec(data);
    if (editMatch) {
      const orderId = Number(editMatch[1]);
      const field = editMatch[2];
      sessions.set(user.id, { mode: "edit", orderId, field });
      await tg.call("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
      await sendText(
        chatId,
        field === "ttn"
          ? `Введи новый номер <b>ТТН</b> для заказа <b>#${orderId}</b> (или <code>-</code>, чтобы очистить):`
          : `Введи новую <b>наценку (в грн)</b> для заказа <b>#${orderId}</b>:`,
      );
      return "edit_prompt";
    }

    // Запрос подтверждения удаления: delask:<id>
    const delAskMatch = /^delask:(\d+)$/.exec(data);
    if (delAskMatch) {
      const id = Number(delAskMatch[1]);
      await tg.call("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
      await sendText(chatId, `Точно удалить заказ <b>#${id}</b> из таблицы?`, {
        inline_keyboard: [
          [
            { text: "🗑 Да, удалить", callback_data: `del:${id}` },
            { text: "Отмена", callback_data: `open:${id}` },
          ],
        ],
      });
      return "delete_confirm";
    }

    // Подтверждённое удаление: del:<id>
    const delMatch = /^del:(\d+)$/.exec(data);
    if (delMatch) {
      const id = Number(delMatch[1]);
      const ok = await store.deleteOrder(id);
      await tg
        .call("answerCallbackQuery", {
          callback_query_id: cb.id,
          text: ok ? `Заказ #${id} удалён` : "Уже удалён",
        })
        .catch(() => {});
      if (msgId) {
        await tg
          .call("editMessageText", {
            chat_id: chatId,
            message_id: msgId,
            text: ok ? `🗑 Заказ <b>#${id}</b> удалён из таблицы.` : `Заказ #${id} не найден.`,
            parse_mode: "HTML",
          })
          .catch(() => {});
      }
      return "deleted";
    }

    // Выгрузка Excel из инлайн-кнопки
    if (data === "export:xlsx") {
      await tg
        .call("answerCallbackQuery", {
          callback_query_id: cb.id,
          text: "Готовлю Excel…",
        })
        .catch(() => {});
      await sendExcelExport(chatId);
      return "export";
    }

    await tg.call("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
    return "ignored";
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== "object") return "ignored";
    if (update.message) return handleMessage(update.message);
    if (update.callback_query) return handleCallback(update.callback_query);
    return "ignored";
  }

  return { handleUpdate, isAuthorized };
}

export async function startPolling({ tg, handler, signal }) {
  await tg.call("deleteWebhook", { drop_pending_updates: false });
  const me = await tg.call("getMe");
  console.log(`Polling started as @${me.username} (id=${me.id})`);

  let offset = 0;
  while (!signal?.aborted) {
    try {
      const updates = await tg.call("getUpdates", {
        offset,
        timeout: 20,
        allowed_updates: ["message", "callback_query"],
      });
      for (const u of updates) {
        offset = Math.max(offset, Number(u.update_id) + 1);
        try {
          await handler.handleUpdate(u);
        } catch (err) {
          console.error("Update handler error:", err.message);
        }
      }
    } catch (err) {
      if (signal?.aborted) break;
      console.error("Polling error:", err.message);
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
}
