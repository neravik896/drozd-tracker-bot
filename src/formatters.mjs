import { STATUSES } from "./parser.mjs";

export function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatMoney(amount) {
  const n = Math.round(Number(amount) || 0);
  return `${new Intl.NumberFormat("ru-RU").format(n)} ₴`;
}

export function formatShortDate(iso, timeZone = "Europe/Kyiv") {
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return String(iso || "").slice(0, 16).replace("T", " ");
  }
}

export function formatOrderCard(order, timeZone = "Europe/Kyiv") {
  const st = STATUSES[order.status] || STATUSES.sent;
  const lines = [
    `<b>Заказ #${order.id}</b> · ${st.emoji} <b>${st.label}</b>`,
    "",
    `👕 Вещь: <b>${escHtml(order.item)}</b>`,
    `👤 Клиент: <b>${escHtml(order.client)}</b>`,
    `💰 Наценка: <b>+${formatMoney(order.markup)}</b>`,
    `📮 ТТН: ${order.ttn ? `<code>${escHtml(order.ttn)}</code>` : "<i>не указана</i>"}`,
  ];
  if (order.note) {
    lines.push(`📝 Заметка: ${escHtml(order.note)}`);
  }
  lines.push("");
  lines.push(`<i>Создан: ${formatShortDate(order.created_at, timeZone)}</i>`);
  return lines.join("\n");
}

export function orderKeyboard(order) {
  const btn = (key) => {
    const info = STATUSES[key];
    const active = order.status === key;
    return {
      text: active ? `• ${info.emoji} ${info.label}` : `${info.emoji} ${info.label}`,
      callback_data: `st:${order.id}:${key}`,
    };
  };

  return {
    inline_keyboard: [
      [btn("sent"), btn("received"), btn("refused")],
      [
        { text: "✏️ ТТН", callback_data: `edit:${order.id}:ttn` },
        { text: "✏️ Наценка", callback_data: `edit:${order.id}:markup` },
        { text: "🗑 Удалить", callback_data: `delask:${order.id}` },
      ],
    ],
  };
}

export function mainReplyKeyboard(tableUrl = "") {
  const row3 = [{ text: "📥 Таблица Excel" }];
  if (tableUrl && tableUrl.startsWith("https://")) {
    row3.push({ text: "📊 Живая таблица", web_app: { url: tableUrl } });
  } else {
    row3.push({ text: "📊 Живая таблица" });
  }
  return {
    keyboard: [
      [{ text: "➕ Добавить заказ" }, { text: "📋 Заказы" }],
      [{ text: "💰 Статистика" }, { text: "🔍 Поиск" }],
      row3,
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

export function formatWelcomeText() {
  return [
    "<b>📦 DROZD TRACKER — Учёт заказов и наценки</b>",
    "",
    "Просто напиши заказ одним сообщением — бот сам разберёт поля и добавит в таблицу:",
    "",
    "<code>Пуховик Corteiz M\n550\nМаксим Іваненко\n20450987654321</code>",
    "",
    "Или в одну строку через запятую:",
    "<code>Худі Nike L, 450, Максим, 20450987654321</code>",
    "",
    "Под каждым заказом сразу есть кнопки: <b>📦 Отправлено</b>, <b>✅ Получено</b>, <b>❌ Отказ</b> — статус мгновенно обновляется в таблице и пересчитывает прибыль.",
  ].join("\n");
}

export function formatStatsText(statsAll, statsMonth, statsWeek, statsToday) {
  const lines = [
    "<b>💰 Статистика наценки и заказов</b>",
    "",
    `<b>Сегодня:</b> +${formatMoney(statsToday.earnedMarkup)} (получено: ${statsToday.receivedCount}, в пути: ${statsToday.sentCount}, отказы: ${statsToday.refusedCount})`,
    `<b>За 7 дней:</b> +${formatMoney(statsWeek.earnedMarkup)} (получено: ${statsWeek.receivedCount}, в пути: ${statsWeek.sentCount}, отказы: ${statsWeek.refusedCount})`,
    `<b>Этот месяц:</b> +${formatMoney(statsMonth.earnedMarkup)} (получено: ${statsMonth.receivedCount}, в пути: ${statsMonth.sentCount}, отказы: ${statsMonth.refusedCount})`,
    "",
    "━━━━━━━━━━━━━━━━━━━━",
    `<b>Всего за всё время (${statsAll.totalCount} зак.):</b>`,
    `✅ Получено (заработано): <b>+${formatMoney(statsAll.earnedMarkup)}</b> (${statsAll.receivedCount} шт.)`,
    `📦 Отправлено (в пути): <b>${formatMoney(statsAll.inTransitMarkup)}</b> (${statsAll.sentCount} шт.)`,
    `❌ Отказ (не в прибыль): <b>${formatMoney(statsAll.refusedMarkup)}</b> (${statsAll.refusedCount} шт.)`,
  ];

  if (statsAll.conversionRate !== null) {
    lines.push(`📈 Выкуп: <b>${statsAll.conversionRate}%</b>`);
  }

  if (statsAll.monthly.length > 0) {
    lines.push("", "<b>По месяцам:</b>");
    for (const m of statsAll.monthly.slice(0, 6)) {
      lines.push(
        `• <b>${m.month}</b>: +${formatMoney(m.earnedMarkup)} (✅${m.received} / 📦${m.sent} / ❌${m.refused})`,
      );
    }
  }

  return lines.join("\n");
}

export function ordersListKeyboard(orders, filter, page, total, pageSize = 8) {
  const tab = (key, label) => ({
    text: filter === key ? `• ${label}` : label,
    callback_data: `list:${key}:0`,
  });

  const rows = [
    [tab("all", "Все"), tab("sent", "📦 В пути"), tab("received", "✅ Получ."), tab("refused", "❌ Отказ")],
  ];

  for (const o of orders) {
    const st = STATUSES[o.status] || STATUSES.sent;
    const shortItem = o.item.length > 22 ? o.item.slice(0, 21) + "…" : o.item;
    const shortClient = o.client.length > 14 ? o.client.slice(0, 13) + "…" : o.client;
    rows.push([
      {
        text: `${st.emoji} #${o.id} ${shortClient} · ${shortItem} (+${o.markup}₴)`,
        callback_data: `open:${o.id}`,
      },
    ]);
  }

  const nav = [];
  if (page > 0) {
    nav.push({ text: "◀️ Назад", callback_data: `list:${filter}:${page - 1}` });
  }
  if ((page + 1) * pageSize < total) {
    nav.push({ text: "Вперёд ▶️", callback_data: `list:${filter}:${page + 1}` });
  }
  if (nav.length) rows.push(nav);

  return { inline_keyboard: rows };
}
