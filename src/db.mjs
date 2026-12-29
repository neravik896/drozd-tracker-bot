import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STATUS_KEYS } from "./parser.mjs";

function nowIso() {
  return new Date().toISOString();
}

function dateKeyInTz(isoStr, timeZone = "Europe/Kyiv") {
  const dt = new Date(isoStr);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(dt);
  const y = parts.find((p) => p.type === "year")?.value || "1970";
  const m = parts.find((p) => p.type === "month")?.value || "01";
  const d = parts.find((p) => p.type === "day")?.value || "01";
  return `${y}-${m}-${d}`;
}

export function computeStats(orders, { period = "all", timeZone = "Europe/Kyiv", now = new Date() } = {}) {
  const todayKey = dateKeyInTz(now.toISOString(), timeZone);
  const monthPrefix = todayKey.slice(0, 7);
  const weekStart = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
  const weekStartKey = dateKeyInTz(weekStart.toISOString(), timeZone);

  const filtered = orders.filter((o) => {
    if (period === "all") return true;
    const key = dateKeyInTz(o.created_at, timeZone);
    if (period === "today") return key === todayKey;
    if (period === "week") return key >= weekStartKey;
    if (period === "month") return key.startsWith(monthPrefix);
    return true;
  });

  let earnedMarkup = 0;
  let inTransitMarkup = 0;
  let refusedMarkup = 0;
  let sentCount = 0;
  let receivedCount = 0;
  let refusedCount = 0;

  const monthlyMap = new Map();

  for (const o of filtered) {
    const m = Math.round(Number(o.markup) || 0);
    const ym = dateKeyInTz(o.created_at, timeZone).slice(0, 7);
    if (!monthlyMap.has(ym)) {
      monthlyMap.set(ym, {
        month: ym,
        total: 0,
        sent: 0,
        received: 0,
        refused: 0,
        earnedMarkup: 0,
        inTransitMarkup: 0,
        refusedMarkup: 0,
      });
    }
    const bucket = monthlyMap.get(ym);
    bucket.total += 1;

    if (o.status === "received") {
      receivedCount += 1;
      earnedMarkup += m;
      bucket.received += 1;
      bucket.earnedMarkup += m;
    } else if (o.status === "refused") {
      refusedCount += 1;
      refusedMarkup += m;
      bucket.refused += 1;
      bucket.refusedMarkup += m;
    } else {
      sentCount += 1;
      inTransitMarkup += m;
      bucket.sent += 1;
      bucket.inTransitMarkup += m;
    }
  }

  const finalized = receivedCount + refusedCount;
  const conversionRate = finalized > 0 ? Math.round((receivedCount / finalized) * 100) : null;

  const monthly = Array.from(monthlyMap.values()).sort((a, b) =>
    b.month.localeCompare(a.month),
  );

  return {
    period,
    totalCount: filtered.length,
    sentCount,
    receivedCount,
    refusedCount,
    earnedMarkup,
    inTransitMarkup,
    refusedMarkup,
    conversionRate,
    monthly,
  };
}

function normalizeOrderRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    item: String(row.item || ""),
    markup: Math.round(Number(row.markup) || 0),
    client: String(row.client || ""),
    ttn: String(row.ttn || ""),
    status: STATUS_KEYS.includes(row.status) ? row.status : "sent",
    note: String(row.note || ""),
    created_by: row.created_by ? Number(row.created_by) : null,
    created_at: String(row.created_at || nowIso()),
    updated_at: String(row.updated_at || row.created_at || nowIso()),
  };
}

export class SqliteStore {
  constructor(dbPath = ":memory:") {
    this.backend = "sqlite";
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS tracker_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item TEXT NOT NULL,
        markup INTEGER NOT NULL DEFAULT 0,
        client TEXT NOT NULL,
        ttn TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'received', 'refused')),
        note TEXT NOT NULL DEFAULT '',
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tracker_orders_status ON tracker_orders(status);
      CREATE INDEX IF NOT EXISTS idx_tracker_orders_created_at ON tracker_orders(created_at DESC);
      CREATE TABLE IF NOT EXISTS tracker_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  close() {
    this.db.close();
  }

  async getSetting(key) {
    const row = this.db
      .prepare("SELECT value FROM tracker_settings WHERE key = ?")
      .get(key);
    return row ? String(row.value) : null;
  }

  async setSetting(key, value) {
    this.db
      .prepare(
        "INSERT INTO tracker_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, String(value));
  }

  async createOrder({ item, markup, client, ttn = "", status = "sent", note = "", createdBy = null, createdAt = null }) {
    const safeStatus = STATUS_KEYS.includes(status) ? status : "sent";
    const ts = createdAt || nowIso();
    const res = this.db
      .prepare(
        `INSERT INTO tracker_orders (item, markup, client, ttn, status, note, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(item).trim(),
        Math.round(Number(markup) || 0),
        String(client).trim(),
        String(ttn || "").trim(),
        safeStatus,
        String(note || "").trim(),
        createdBy ? Number(createdBy) : null,
        ts,
        ts,
      );
    return this.getOrder(Number(res.lastInsertRowid));
  }

  async getOrder(id) {
    const row = this.db
      .prepare("SELECT * FROM tracker_orders WHERE id = ?")
      .get(Number(id));
    return normalizeOrderRow(row);
  }

  async updateOrder(id, patch) {
    const current = await this.getOrder(id);
    if (!current) return null;

    const next = {
      item: patch.item !== undefined ? String(patch.item).trim() : current.item,
      markup:
        patch.markup !== undefined
          ? Math.round(Number(patch.markup) || 0)
          : current.markup,
      client:
        patch.client !== undefined ? String(patch.client).trim() : current.client,
      ttn: patch.ttn !== undefined ? String(patch.ttn).trim() : current.ttn,
      status:
        patch.status !== undefined && STATUS_KEYS.includes(patch.status)
          ? patch.status
          : current.status,
      note: patch.note !== undefined ? String(patch.note).trim() : current.note,
      updated_at: nowIso(),
    };

    this.db
      .prepare(
        `UPDATE tracker_orders
         SET item = ?, markup = ?, client = ?, ttn = ?, status = ?, note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.item,
        next.markup,
        next.client,
        next.ttn,
        next.status,
        next.note,
        next.updated_at,
        Number(id),
      );
    return this.getOrder(id);
  }

  async deleteOrder(id) {
    const res = this.db
      .prepare("DELETE FROM tracker_orders WHERE id = ?")
      .run(Number(id));
    return res.changes > 0;
  }

  async listOrders({ status = "all", search = "", limit = 1000, offset = 0 } = {}) {
    const where = [];
    const params = [];

    if (status && status !== "all" && STATUS_KEYS.includes(status)) {
      where.push("status = ?");
      params.push(status);
    }

    const q = String(search || "").trim().toLowerCase();
    const sql = `SELECT * FROM tracker_orders ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC`;
    let rows = this.db.prepare(sql).all(...params).map(normalizeOrderRow);

    if (q) {
      rows = rows.filter((o) =>
        `${o.id} ${o.item} ${o.client} ${o.ttn} ${o.note}`.toLowerCase().includes(q),
      );
    }

    const total = rows.length;
    const sliced = rows.slice(offset, offset + limit);
    return { orders: sliced, total };
  }

  async getStats(opts = {}) {
    const { orders } = await this.listOrders({ limit: 50000 });
    return computeStats(orders, opts);
  }
}

export class SupabaseRestStore {
  constructor(url, serviceKey) {
    this.backend = "supabase";
    const base = url.replace(/\/+$/, "");
    this.restUrl = base.endsWith("/rest/v1") ? base : `${base}/rest/v1`;
    this.serviceKey = serviceKey;
  }

  async _req(path, { method = "GET", body = null, prefer = "" } = {}) {
    const headers = {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      Accept: "application/json",
    };
    if (body !== null) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(`${this.restUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Supabase ${method} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  close() {}

  async getSetting(key) {
    const rows = await this._req(
      `/tracker_settings?select=value&key=eq.${encodeURIComponent(key)}&limit=1`,
    );
    return rows?.[0]?.value ?? null;
  }

  async setSetting(key, value) {
    await this._req("/tracker_settings?on_conflict=key", {
      method: "POST",
      body: { key, value: String(value) },
      prefer: "resolution=merge-duplicates,return=minimal",
    });
  }

  async createOrder({ item, markup, client, ttn = "", status = "sent", note = "", createdBy = null, createdAt = null }) {
    const ts = createdAt || nowIso();
    const rows = await this._req("/tracker_orders", {
      method: "POST",
      body: {
        item: String(item).trim(),
        markup: Math.round(Number(markup) || 0),
        client: String(client).trim(),
        ttn: String(ttn || "").trim(),
        status: STATUS_KEYS.includes(status) ? status : "sent",
        note: String(note || "").trim(),
        created_by: createdBy ? Number(createdBy) : null,
        created_at: ts,
        updated_at: ts,
      },
      prefer: "return=representation",
    });
    return normalizeOrderRow(rows?.[0]);
  }

  async getOrder(id) {
    const rows = await this._req(`/tracker_orders?id=eq.${Number(id)}&limit=1`);
    return normalizeOrderRow(rows?.[0]);
  }

  async updateOrder(id, patch) {
    const body = { updated_at: nowIso() };
    if (patch.item !== undefined) body.item = String(patch.item).trim();
    if (patch.markup !== undefined) body.markup = Math.round(Number(patch.markup) || 0);
    if (patch.client !== undefined) body.client = String(patch.client).trim();
    if (patch.ttn !== undefined) body.ttn = String(patch.ttn).trim();
    if (patch.status !== undefined && STATUS_KEYS.includes(patch.status)) {
      body.status = patch.status;
    }
    if (patch.note !== undefined) body.note = String(patch.note).trim();

    const rows = await this._req(`/tracker_orders?id=eq.${Number(id)}`, {
      method: "PATCH",
      body,
      prefer: "return=representation",
    });
    return normalizeOrderRow(rows?.[0]);
  }

  async deleteOrder(id) {
    const rows = await this._req(`/tracker_orders?id=eq.${Number(id)}`, {
      method: "DELETE",
      prefer: "return=representation",
    });
    return Array.isArray(rows) && rows.length > 0;
  }

  async listOrders({ status = "all", search = "", limit = 1000, offset = 0 } = {}) {
    const params = ["order=id.desc"];
    if (status && status !== "all" && STATUS_KEYS.includes(status)) {
      params.push(`status=eq.${encodeURIComponent(status)}`);
    }
    const rows = (
      await this._req(`/tracker_orders?${params.join("&")}`)
    ).map(normalizeOrderRow);

    const q = String(search || "").trim().toLowerCase();
    const filtered = q
      ? rows.filter((o) =>
          `${o.id} ${o.item} ${o.client} ${o.ttn} ${o.note}`.toLowerCase().includes(q),
        )
      : rows;

    return {
      orders: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  async getStats(opts = {}) {
    const { orders } = await this.listOrders({ limit: 50000 });
    return computeStats(orders, opts);
  }
}

export function createStore(config) {
  if (config.supabaseUrl && config.supabaseServiceKey) {
    return new SupabaseRestStore(config.supabaseUrl, config.supabaseServiceKey);
  }
  return new SqliteStore(config.dbPath);
}
