const path = require('path');
const fs = require('fs');
const { createClient } = require('@libsql/client');
const { migrasiKontrak } = require('./kontrak/migrasi');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  role            TEXT NOT NULL CHECK (role IN ('nasabah','pengurus')),
  no_nasabah      TEXT UNIQUE,
  nama            TEXT NOT NULL,
  whatsapp        TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,
  rt              TEXT,
  rw              TEXT NOT NULL DEFAULT '05',
  alamat          TEXT,
  notif_setoran   INTEGER NOT NULL DEFAULT 1,
  notif_penarikan INTEGER NOT NULL DEFAULT 1,
  aktif           INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS waste_types (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  nama              TEXT NOT NULL UNIQUE,
  kategori          TEXT NOT NULL DEFAULT 'Lainnya',
  harga_per_kg      INTEGER NOT NULL CHECK (harga_per_kg >= 0),
  harga_sebelumnya  INTEGER,
  contoh            TEXT,
  syarat            TEXT,
  urutan            INTEGER NOT NULL DEFAULT 0,
  aktif             INTEGER NOT NULL DEFAULT 1,
  harga_diubah_at   TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deposits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  petugas_id  INTEGER NOT NULL REFERENCES users(id),
  tanggal     TEXT NOT NULL,            -- YYYY-MM-DD (WIB)
  total_berat REAL NOT NULL,
  total_nilai INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deposits_user_tanggal ON deposits(user_id, tanggal);
CREATE INDEX IF NOT EXISTS idx_deposits_tanggal ON deposits(tanggal);

CREATE TABLE IF NOT EXISTS deposit_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  deposit_id     INTEGER NOT NULL REFERENCES deposits(id) ON DELETE CASCADE,
  waste_type_id  INTEGER NOT NULL REFERENCES waste_types(id),
  berat_kg       REAL NOT NULL CHECK (berat_kg > 0),
  harga_per_kg   INTEGER NOT NULL,      -- snapshot harga saat setor
  subtotal       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_deposit ON deposit_items(deposit_id);
CREATE INDEX IF NOT EXISTS idx_items_type ON deposit_items(waste_type_id);

CREATE TABLE IF NOT EXISTS withdrawals (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  jumlah        INTEGER NOT NULL CHECK (jumlah > 0),
  metode        TEXT NOT NULL CHECK (metode IN ('tunai','transfer','ewallet')),
  catatan       TEXT,
  status        TEXT NOT NULL DEFAULT 'diajukan'
                CHECK (status IN ('diajukan','disetujui','dicairkan','ditolak')),
  alasan_tolak  TEXT,
  diproses_oleh INTEGER REFERENCES users(id),
  diproses_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON withdrawals(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status);

CREATE TABLE IF NOT EXISTS password_resets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  code_hash  TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS waste_categories (
  nama   TEXT PRIMARY KEY,
  contoh TEXT,
  syarat TEXT
);

CREATE TABLE IF NOT EXISTS registrations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nama          TEXT NOT NULL,
  whatsapp      TEXT NOT NULL,
  alamat        TEXT,                    -- isian "RT / alamat rumah" dari landing page
  status        TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','diproses','ditolak')),
  user_id       INTEGER REFERENCES users(id),
  alasan_tolak  TEXT,
  diproses_oleh INTEGER REFERENCES users(id),
  diproses_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_registrations_status ON registrations(status, created_at);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/**
 * Pembungkus tipis di atas @libsql/client (Turso / file SQLite lokal).
 * Antarmukanya sengaja mirip node:sqlite: db.prepare(sql).get/all/run(...args),
 * tetapi semuanya asinkron (pakai await).
 */
class Db {
  constructor(target, client) {
    this.target = target; // client atau transaksi
    this.client = client || target;
  }

  async _run(sql, args) {
    const rs = await this.target.execute({ sql, args: args.map((a) => (a === undefined ? null : a)) });
    return rs;
  }

  prepare(sql) {
    const toRows = (rs) =>
      rs.rows.map((row) => Object.fromEntries(rs.columns.map((c, i) => [c, row[i]])));
    return {
      get: async (...args) => toRows(await this._run(sql, args))[0],
      all: async (...args) => toRows(await this._run(sql, args)),
      run: async (...args) => {
        const rs = await this._run(sql, args);
        return {
          changes: rs.rowsAffected,
          lastInsertRowid: rs.lastInsertRowid === undefined ? undefined : Number(rs.lastInsertRowid),
        };
      },
    };
  }

  /** Jalankan satu atau beberapa pernyataan SQL tanpa parameter. */
  async exec(sql) {
    if (typeof this.target.executeMultiple === 'function') return this.target.executeMultiple(sql);
    for (const stmt of sql.split(';').map((x) => x.trim()).filter(Boolean)) await this.target.execute(stmt);
    return undefined;
  }

  close() {
    if (this.client && this.client.close) this.client.close();
  }
}

async function ensureColumn(db, table, column, ddl) {
  const ada = (await db.prepare(`PRAGMA table_info(${table})`).all()).some((c) => c.name === column);
  if (!ada) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

/**
 * Buka database dan pastikan tabel/kolom ada.
 * target: URL libsql (libsql://... untuk Turso), "file:..." untuk SQLite lokal, atau ":memory:".
 */
async function openDb(target, { authToken } = {}) {
  let url = target;
  if (!/^(libsql|https?|wss?|file):/.test(url) && url !== ':memory:') {
    const abs = path.resolve(url);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    url = `file:${abs.replace(/\\/g, '/')}`;
  }
  const client = createClient({ url, ...(authToken ? { authToken } : {}) });
  const db = new Db(client);
  await db.exec(SCHEMA);
  // Migrasi: tambahkan kolom yang belum ada pada database lama
  await ensureColumn(db, 'waste_types', 'kategori', "TEXT NOT NULL DEFAULT 'Lainnya'");
  await ensureColumn(db, 'users', 'notif_pengingat', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn(db, 'withdrawals', 'disetujui_at', 'TEXT');
  await ensureColumn(db, 'withdrawals', 'dicairkan_at', 'TEXT');
  await ensureColumn(db, 'waste_categories', 'harga_tampil', 'TEXT');
  // Tambahan untuk lapisan kontrak frontend (admin, status pendaftar, konten, upload)
  await migrasiKontrak(db);
  return db;
}

/**
 * Jalankan fn dalam satu transaksi; rollback otomatis jika error.
 * fn menerima objek db khusus transaksi: pakai itu (bukan db luar) untuk semua query di dalamnya.
 */
async function transaction(db, fn) {
  const tx = await db.client.transaction('write');
  try {
    const result = await fn(new Db(tx, db.client));
    await tx.commit();
    return result;
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      // abaikan: transaksi mungkin sudah berakhir
    }
    throw err;
  } finally {
    tx.close();
  }
}

module.exports = { openDb, transaction, Db, SCHEMA };
