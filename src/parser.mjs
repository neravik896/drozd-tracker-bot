/**
 * Умный парсер сообщений для учёта заказов:
 * извлекает Вещь, Наценку, Клиента, ТТН и (опционально) Статус.
 */

export const STATUSES = {
  sent: { key: "sent", label: "Отправлено", emoji: "📦" },
  received: { key: "received", label: "Получено", emoji: "✅" },
  refused: { key: "refused", label: "Отказ", emoji: "❌" },
};

export const STATUS_KEYS = Object.keys(STATUSES);

const LABEL_PATTERNS = [
  { field: "item", re: /^(?:вещь|товар|річ|позиція|позиция|модель|назва|название)\s*[:=\-—]\s*(.+)$/i },
  { field: "markup", re: /^(?:наценка|націнка|маржа|прибыль|прибуток|доход|дохід|заработок|заробіток|плюс)\s*[:=\-—]\s*(.+)$/i },
  { field: "client", re: /^(?:клиент|клієнт|покупатель|покупець|получатель|отримувач|имя|ім'?я|фио|піб|кому)\s*[:=\-—]\s*(.+)$/i },
  { field: "ttn", re: /^(?:ттн|ttn|накладная|накладна|трек|нп|пошта|почта)\s*[:=\-—]\s*(.+)$/i },
  { field: "status", re: /^(?:статус|стан|доставка)\s*[:=\-—]\s*(.+)$/i },
  { field: "note", re: /^(?:комментарий|коментар|заметка|нотатка|примітка)\s*[:=\-—]\s*(.+)$/i },
];

export function parseStatusKeyword(text) {
  const s = String(text || "").trim().toLowerCase();
  if (!s) return null;
  if (/^(?:✅\s*)?(?:получено|отримано|забрал|забрав|забрали|доставлено|приехало|приїхало|виконано|выполнено|received)$/i.test(s)) {
    return "received";
  }
  if (/^(?:❌\s*)?(?:отказ|відмова|не\s*забрал|не\s*забрав|возврат|повернення|отмена|скасовано|refused)$/i.test(s)) {
    return "refused";
  }
  if (/^(?:📦\s*)?(?:отправлено|відправлено|едет|їде|в\s*пути|в\s*дорозі|sent)$/i.test(s)) {
    return "sent";
  }
  return null;
}

export function normalizeTtn(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (/^(?:нет|нема|немає|без|-|—|none)$/i.test(text)) return "";
  const digits = text.replace(/\D/g, "");
  if (digits.length >= 11 && digits.length <= 16) return digits;
  return "";
}

export function parseMarkup(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  // Не перепутать 11-16-значную ТТН с суммой наценки
  const allDigits = text.replace(/\D/g, "");
  if (allDigits.length >= 11) return null;

  const cleaned = text
    .replace(/^(?:наценка|націнка|маржа|прибыль|прибуток)\s*[:=\-—]?\s*/i, "")
    .replace(/\s*(?:грн\.?|₴|uah|гр)\.?\s*$/i, "")
    .replace(/[\s_]+/g, "")
    .replace(",", ".");

  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const num = Math.round(Number(cleaned));
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) return null;
  return num;
}

function splitFreeForm(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length >= 2) return lines;

  const single = lines[0] || "";
  if (single.includes("|")) {
    return single.split("|").map((p) => p.trim()).filter(Boolean);
  }
  if (single.includes(";")) {
    return single.split(";").map((p) => p.trim()).filter(Boolean);
  }
  if (single.includes(",")) {
    return single.split(",").map((p) => p.trim()).filter(Boolean);
  }
  if (/\s+[—–-]\s+/.test(single)) {
    return single.split(/\s+[—–-]\s+/).map((p) => p.trim()).filter(Boolean);
  }
  return lines;
}

/**
 * Разбирает сообщение пользователя в структурированный заказ.
 * Возвращает { ok: true, order } или { ok: false, missing, partial }.
 */
export function parseOrderMessage(rawText) {
  const text = String(rawText || "").trim();
  if (!text) {
    return { ok: false, missing: ["item", "markup", "client"], partial: {} };
  }

  const result = {
    item: "",
    markup: null,
    client: "",
    ttn: "",
    status: "sent",
    note: "",
  };

  const segments = splitFreeForm(text);
  const leftovers = [];

  for (const seg of segments) {
    let matchedLabel = false;
    for (const { field, re } of LABEL_PATTERNS) {
      const m = re.exec(seg);
      if (!m) continue;
      matchedLabel = true;
      const val = m[1].trim();
      if (field === "markup") {
        const parsed = parseMarkup(val);
        if (parsed !== null) result.markup = parsed;
      } else if (field === "ttn") {
        result.ttn = normalizeTtn(val) || val.replace(/\s+/g, "");
        if (/^(?:нет|нема|немає|без|-|—|none)$/i.test(val)) result.ttn = "";
      } else if (field === "status") {
        const st = parseStatusKeyword(val);
        if (st) result.status = st;
      } else {
        result[field] = val;
      }
      break;
    }
    if (!matchedLabel) {
      leftovers.push(seg);
    }
  }

  // Разбираем немаркированные части (например: "Худі Nike L\n450\nМаксим\n20450987654321")
  const textParts = [];
  for (const seg of leftovers) {
    // 1. Проверка на статус
    const st = parseStatusKeyword(seg);
    if (st) {
      result.status = st;
      continue;
    }

    // 2. Проверка на ТТН (отдельная строка/сегмент)
    const cleanTtn = normalizeTtn(seg.replace(/^(?:ттн|ttn|нп)\s*[:#№\-]?\s*/i, ""));
    if (!result.ttn && cleanTtn && /^[\s\d\-()+№#a-zа-яіїєё]{0,8}\d[\d\s\-]{10,20}$/i.test(seg)) {
      result.ttn = cleanTtn;
      continue;
    }

    // 3. Проверка на наценку (отдельная строка/сегмент, например "+450 грн" или "450")
    const markupVal = parseMarkup(seg);
    if (result.markup === null && markupVal !== null) {
      result.markup = markupVal;
      continue;
    }

    // 4. Возможно, внутри строки в конце приклеены ТТН или наценка
    let remainder = seg;
    if (!result.ttn) {
      const embeddedTtn = remainder.match(/(?:^|\s)(?:ттн\s*[:#№]?\s*)?((?:\d[\s-]?){14})(?:\s|$)/i);
      if (embeddedTtn) {
        const digits = embeddedTtn[1].replace(/\D/g, "");
        if (digits.length === 14) {
          result.ttn = digits;
          remainder = remainder.replace(embeddedTtn[0], " ").trim();
        }
      }
    }
    if (result.markup === null) {
      const embeddedMarkup = remainder.match(/(?:^|\s)(?:наценка|націнка|маржа)\s*[:=]?\s*(\+?\d{1,6})\s*(?:грн|₴|uah)?(?:\s|$)/i)
        || remainder.match(/(?:^|\s)\+(\d{1,6})\s*(?:грн|₴|uah)?(?:\s|$)/i);
      if (embeddedMarkup) {
        result.markup = Number(embeddedMarkup[1]);
        remainder = remainder.replace(embeddedMarkup[0], " ").trim();
      }
    }

    if (remainder) {
      textParts.push(remainder);
    }
  }

  // Назначаем оставшиеся текстовые сегменты в порядке клиента: Вещь -> Клиент -> Комментарий
  for (const part of textParts) {
    if (!result.item) {
      result.item = part;
    } else if (!result.client) {
      result.client = part;
    } else if (!result.note) {
      result.note = part;
    } else {
      result.note += "; " + part;
    }
  }

  const missing = [];
  if (!result.item) missing.push("item");
  if (result.markup === null) missing.push("markup");
  if (!result.client) missing.push("client");

  if (missing.length > 0) {
    return { ok: false, missing, partial: result };
  }

  return {
    ok: true,
    order: {
      item: result.item.slice(0, 200),
      markup: result.markup,
      client: result.client.slice(0, 120),
      ttn: result.ttn.slice(0, 32),
      status: result.status,
      note: result.note.slice(0, 300),
    },
  };
}
