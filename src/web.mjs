import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { STATUS_KEYS, normalizeTtn, parseMarkup } from "./parser.mjs";
import { buildOrdersWorkbook } from "./xlsx.mjs";

function safeEqual(a, b) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (!s1 || !s2) return false;
  const b1 = Buffer.from(s1);
  const b2 = Buffer.from(s2);
  if (b1.length !== b2.length) return false;
  return timingSafeEqual(b1, b2);
}

async function readJsonBody(req, maxBytes = 100_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("Payload too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function renderTableHtml(tableKey) {
  const safeKeyJson = JSON.stringify(tableKey);
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DROZD TRACKER — Таблица заказов и наценки</title>
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <style>
    :root {
      --bg: #0b1120;
      --card: #111827;
      --card2: #1e293b;
      --border: #263348;
      --text: #f8fafc;
      --muted: #94a3b8;
      --blue: #3b82f6;
      --green: #22c55e;
      --red: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      padding: 16px;
      line-height: 1.4;
    }
    .wrap { max-width: 1120px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
    }
    h1 { margin: 0; font-size: 20px; letter-spacing: -0.02em; }
    h1 span { color: var(--blue); }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn {
      border: 1px solid var(--border);
      background: var(--card2);
      color: var(--text);
      padding: 9px 14px;
      border-radius: 10px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .btn:hover { border-color: var(--blue); }
    .btn.primary { background: var(--blue); border-color: var(--blue); color: #fff; }
    .stats {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .stat {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 14px;
    }
    .stat small { color: var(--muted); font-size: 12px; display: block; margin-bottom: 4px; }
    .stat b { font-size: 20px; display: block; }
    .stat.green b { color: var(--green); }
    .stat.blue b { color: #60a5fa; }
    .stat.red b { color: #f87171; }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 12px;
      align-items: center;
    }
    .pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .pill {
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--muted);
      padding: 7px 12px;
      border-radius: 999px;
      font-size: 13px;
      cursor: pointer;
    }
    .pill.active { background: var(--blue); border-color: var(--blue); color: #fff; font-weight: 600; }
    input[type="search"], input[type="text"], input[type="number"] {
      background: var(--card);
      border: 1px solid var(--border);
      color: var(--text);
      padding: 8px 12px;
      border-radius: 10px;
      font-size: 14px;
      outline: none;
    }
    input:focus { border-color: var(--blue); }
    .search { flex: 1; min-width: 180px; }
    .table-wrap {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow-x: auto;
    }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; background: #0f172a; }
    tr:last-child td { border-bottom: none; }
    .money { font-weight: 700; white-space: nowrap; color: #86efac; }
    .ttn { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; cursor: pointer; color: #cbd5e1; }
    .ttn:hover { color: #fff; text-decoration: underline; }
    .status-group { display: inline-flex; gap: 4px; flex-wrap: nowrap; }
    .st-btn {
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      padding: 5px 8px;
      border-radius: 8px;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .st-btn.active.sent { background: rgba(59,130,246,.2); border-color: var(--blue); color: #93c5fd; font-weight: 600; }
    .st-btn.active.received { background: rgba(34,197,94,.2); border-color: var(--green); color: #86efac; font-weight: 600; }
    .st-btn.active.refused { background: rgba(239,68,68,.2); border-color: var(--red); color: #fca5a5; font-weight: 600; }
    .del-btn { background: transparent; border: none; color: #64748b; cursor: pointer; font-size: 15px; padding: 4px 6px; }
    .del-btn:hover { color: var(--red); }
    .modal-bg {
      position: fixed; inset: 0; background: rgba(2,6,23,.75);
      display: none; align-items: center; justify-content: center; padding: 16px; z-index: 20;
    }
    .modal-bg.open { display: flex; }
    .modal {
      background: var(--card); border: 1px solid var(--border); border-radius: 14px;
      width: 100%; max-width: 420px; padding: 18px;
    }
    .modal h2 { margin: 0 0 12px; font-size: 17px; }
    .form-row { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .form-row label { font-size: 12px; color: var(--muted); }
    .toast {
      position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%);
      background: #1e293b; border: 1px solid var(--blue); color: #fff;
      padding: 8px 14px; border-radius: 10px; font-size: 13px; display: none; z-index: 30;
    }
    @media (max-width: 720px) {
      .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      body { padding: 10px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>DROZD <span>TRACKER</span></h1>
      <div class="actions">
        <button class="btn primary" id="open-add">+ Добавить заказ</button>
        <a class="btn" id="export-link" href="#">📥 Скачать Excel</a>
      </div>
    </header>

    <div class="stats" id="stats"></div>

    <div class="toolbar">
      <div class="pills" id="period-pills">
        <button class="pill active" data-period="all">Всё время</button>
        <button class="pill" data-period="month">Месяц</button>
        <button class="pill" data-period="week">7 дней</button>
        <button class="pill" data-period="today">Сегодня</button>
      </div>
      <div class="pills" id="status-pills">
        <button class="pill active" data-status="all">Все</button>
        <button class="pill" data-status="sent">📦 Отправлено</button>
        <button class="pill" data-status="received">✅ Получено</button>
        <button class="pill" data-status="refused">❌ Отказ</button>
      </div>
      <input class="search" id="search" type="search" placeholder="Поиск: клиент, вещь, ТТН…" />
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Дата</th>
            <th>Вещь</th>
            <th>Клиент</th>
            <th>Наценка</th>
            <th>ТТН</th>
            <th>Статус</th>
            <th></th>
          </tr>
        </thead>
        <tbody id="tbody"></tbody>
      </table>
    </div>
  </div>

  <div class="modal-bg" id="modal-bg">
    <form class="modal" id="add-form">
      <h2>Новый заказ</h2>
      <div class="form-row"><label>Вещь *</label><input name="item" required placeholder="Худі Nike L" /></div>
      <div class="form-row"><label>Наценка (₴) *</label><input name="markup" type="number" min="0" required placeholder="450" /></div>
      <div class="form-row"><label>Клиент *</label><input name="client" required placeholder="Максим Іваненко" /></div>
      <div class="form-row"><label>ТТН (14 цифр)</label><input name="ttn" placeholder="20450987654321" /></div>
      <div class="actions" style="justify-content:flex-end;margin-top:14px;">
        <button type="button" class="btn" id="close-add">Отмена</button>
        <button type="submit" class="btn primary">Сохранить</button>
      </div>
    </form>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const KEY = ${safeKeyJson};
    if (window.Telegram && window.Telegram.WebApp) {
      window.Telegram.WebApp.ready();
      window.Telegram.WebApp.expand();
    }
    const state = { period: "all", status: "all", search: "" };
    const money = (n) => new Intl.NumberFormat("ru-RU").format(Math.round(n || 0)) + " ₴";
    const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c]));
    const fmtDate = (iso) => new Date(iso).toLocaleString("ru-RU", { day:"2-digit", month:"2-digit", hour:"2-digit", minute:"2-digit" });

    document.getElementById("export-link").href = "/api/export.xlsx?key=" + encodeURIComponent(KEY);

    function toast(msg) {
      const el = document.getElementById("toast");
      el.textContent = msg;
      el.style.display = "block";
      clearTimeout(toast._t);
      toast._t = setTimeout(() => { el.style.display = "none"; }, 2200);
    }

    async function load() {
      const q = new URLSearchParams({
        key: KEY,
        period: state.period,
        status: state.status,
        search: state.search,
      });
      const res = await fetch("/api/orders?" + q.toString(), { cache: "no-store" });
      const data = await res.json();
      renderStats(data.stats);
      renderRows(data.orders);
    }

    function renderStats(st) {
      document.getElementById("stats").innerHTML = [
        { cls: "green", label: "Заработано (Получено)", val: "+" + money(st.earnedMarkup), sub: st.receivedCount + " шт." },
        { cls: "blue", label: "В пути (Отправлено)", val: money(st.inTransitMarkup), sub: st.sentCount + " шт." },
        { cls: "red", label: "Отказы (не в прибыль)", val: money(st.refusedMarkup), sub: st.refusedCount + " шт." },
        { cls: "", label: "Всего заказов", val: String(st.totalCount), sub: st.conversionRate !== null ? "Выкуп " + st.conversionRate + "%" : "—" },
      ].map((c) => '<div class="stat ' + c.cls + '"><small>' + c.label + '</small><b>' + c.val + '</b><small>' + c.sub + '</small></div>').join("");
    }

    function renderRows(orders) {
      const tbody = document.getElementById("tbody");
      if (!orders.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#94a3b8;padding:28px;">Заказов нет</td></tr>';
        return;
      }
      tbody.innerHTML = orders.map((o) => {
        const btn = (k, label) => '<button class="st-btn ' + (o.status === k ? "active " + k : "") + '" data-st="' + o.id + ':' + k + '">' + label + '</button>';
        return '<tr>' +
          '<td>#' + o.id + '</td>' +
          '<td style="white-space:nowrap;color:#94a3b8;">' + esc(fmtDate(o.created_at)) + '</td>' +
          '<td><b>' + esc(o.item) + '</b></td>' +
          '<td>' + esc(o.client) + '</td>' +
          '<td class="money">+' + money(o.markup) + '</td>' +
          '<td>' + (o.ttn ? '<span class="ttn" data-copy="' + esc(o.ttn) + '" title="Скопировать ТТН">' + esc(o.ttn) + '</span>' : '<span style="color:#64748b">—</span>') + '</td>' +
          '<td><div class="status-group">' + btn("sent", "Отправлено") + btn("received", "Получено") + btn("refused", "Отказ") + '</div></td>' +
          '<td><button class="del-btn" data-del="' + o.id + '" title="Удалить">🗑</button></td>' +
          '</tr>';
      }).join("");
    }

    document.getElementById("period-pills").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-period]");
      if (!b) return;
      state.period = b.dataset.period;
      document.querySelectorAll("#period-pills .pill").forEach((x) => x.classList.toggle("active", x === b));
      load();
    });

    document.getElementById("status-pills").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-status]");
      if (!b) return;
      state.status = b.dataset.status;
      document.querySelectorAll("#status-pills .pill").forEach((x) => x.classList.toggle("active", x === b));
      load();
    });

    document.getElementById("search").addEventListener("input", (e) => {
      state.search = e.target.value;
      clearTimeout(window._st);
      window._st = setTimeout(load, 180);
    });

    document.getElementById("tbody").addEventListener("click", async (e) => {
      const stBtn = e.target.closest("button[data-st]");
      if (stBtn) {
        const [id, status] = stBtn.dataset.st.split(":");
        await fetch("/api/orders/" + id + "?key=" + encodeURIComponent(KEY), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status }),
        });
        toast("Статус обновлён");
        load();
        return;
      }
      const copyEl = e.target.closest("[data-copy]");
      if (copyEl) {
        navigator.clipboard?.writeText(copyEl.dataset.copy).then(() => toast("ТТН скопирована"));
        return;
      }
      const delBtn = e.target.closest("button[data-del]");
      if (delBtn && confirm("Удалить заказ #" + delBtn.dataset.del + "?")) {
        await fetch("/api/orders/" + delBtn.dataset.del + "?key=" + encodeURIComponent(KEY), {
          method: "DELETE",
        });
        toast("Заказ удалён");
        load();
      }
    });

    const modal = document.getElementById("modal-bg");
    document.getElementById("open-add").addEventListener("click", () => modal.classList.add("open"));
    document.getElementById("close-add").addEventListener("click", () => modal.classList.remove("open"));
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("open"); });

    document.getElementById("add-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const res = await fetch("/api/orders?key=" + encodeURIComponent(KEY), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item: fd.get("item"),
          markup: Number(fd.get("markup")),
          client: fd.get("client"),
          ttn: fd.get("ttn"),
        }),
      });
      if (res.ok) {
        e.currentTarget.reset();
        modal.classList.remove("open");
        toast("Заказ добавлен");
        load();
      }
    });

    load();
  </script>
</body>
</html>`;
}

export function createHttpServer({ store, config, botHandler }) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const path = url.pathname;
      const method = req.method || "GET";

      // Healthcheck (Render)
      if (method === "GET" && (path === "/healthz" || path === "/")) {
        const stats = await store.getStats({ period: "all", timeZone: config.timezone });
        return sendJson(res, 200, {
          ok: true,
          service: "drozd-tracker-bot",
          storage: store.backend,
          mode: config.useWebhook ? "webhook" : "polling",
          orders: stats.totalCount,
        });
      }

      // Telegram Webhook endpoint
      if (method === "POST" && path === "/telegram") {
        const secret = req.headers["x-telegram-bot-api-secret-token"];
        if (!safeEqual(secret, config.webhookSecret)) {
          res.writeHead(403);
          return res.end();
        }
        const update = await readJsonBody(req, 512_000);
        await botHandler.handleUpdate(update);
        return sendJson(res, 200, { ok: true });
      }

      // Проверка ключа доступа для веб-таблицы и её API
      const providedKey =
        url.searchParams.get("key") || req.headers["x-table-key"] || "";
      if (!safeEqual(providedKey, config.tableSecret)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }

      // Живая интерактивная веб-таблица (Telegram Mini App / браузер)
      if (method === "GET" && path === "/table") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        return res.end(renderTableHtml(config.tableSecret));
      }

      // Скачивание Excel (.xlsx)
      if (method === "GET" && path === "/api/export.xlsx") {
        const { orders } = await store.listOrders({ limit: 50000 });
        const buf = buildOrdersWorkbook(orders, { timeZone: config.timezone });
        const dateTag = new Date().toISOString().slice(0, 10);
        res.writeHead(200, {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="drozd-orders-${dateTag}.xlsx"`,
          "Cache-Control": "no-store",
        });
        return res.end(buf);
      }

      // Список заказов + статистика
      if (method === "GET" && path === "/api/orders") {
        const status = url.searchParams.get("status") || "all";
        const period = url.searchParams.get("period") || "all";
        const search = url.searchParams.get("search") || "";
        const [{ orders, total }, stats] = await Promise.all([
          store.listOrders({ status, search, limit: 1000 }),
          store.getStats({ period, timeZone: config.timezone }),
        ]);
        return sendJson(res, 200, { ok: true, total, orders, stats });
      }

      // Добавить заказ из веб-таблицы
      if (method === "POST" && path === "/api/orders") {
        const body = await readJsonBody(req);
        const item = String(body.item || "").trim();
        const client = String(body.client || "").trim();
        const markup = parseMarkup(String(body.markup ?? ""));
        if (!item || !client || markup === null) {
          return sendJson(res, 400, {
            ok: false,
            error: "Укажите вещь, клиента и корректную наценку.",
          });
        }
        const ttn = normalizeTtn(body.ttn || "") || String(body.ttn || "").trim().slice(0, 32);
        const status = STATUS_KEYS.includes(body.status) ? body.status : "sent";
        const order = await store.createOrder({ item, markup, client, ttn, status });
        return sendJson(res, 201, { ok: true, order });
      }

      // Обновить заказ (статус / поля)
      const idMatch = /^\/api\/orders\/(\d+)$/.exec(path);
      if (idMatch && method === "PATCH") {
        const id = Number(idMatch[1]);
        const body = await readJsonBody(req);
        const patch = {};
        if (body.status !== undefined) {
          if (!STATUS_KEYS.includes(body.status)) {
            return sendJson(res, 400, { ok: false, error: "Invalid status" });
          }
          patch.status = body.status;
        }
        if (body.item !== undefined) patch.item = String(body.item);
        if (body.client !== undefined) patch.client = String(body.client);
        if (body.ttn !== undefined) patch.ttn = String(body.ttn);
        if (body.markup !== undefined) {
          const m = parseMarkup(String(body.markup));
          if (m === null) {
            return sendJson(res, 400, { ok: false, error: "Invalid markup" });
          }
          patch.markup = m;
        }
        const order = await store.updateOrder(id, patch);
        if (!order) return sendJson(res, 404, { ok: false, error: "Not found" });
        return sendJson(res, 200, { ok: true, order });
      }

      if (idMatch && method === "DELETE") {
        const deleted = await store.deleteOrder(Number(idMatch[1]));
        if (!deleted) return sendJson(res, 404, { ok: false, error: "Not found" });
        return sendJson(res, 200, { ok: true });
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      console.error("HTTP error:", err.message);
      sendJson(res, 500, { ok: false, error: "Internal server error" });
    }
  });
}
