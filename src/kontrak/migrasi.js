/**
 * Lapisan kontrak frontend SakuraCycle: tabel & kolom tambahan.
 * Semua aman dijalankan berulang (IF NOT EXISTS / cek kolom dulu), jadi database lama Reza tidak rusak.
 */
const SCHEMA_KONTRAK = `
CREATE TABLE IF NOT EXISTS admins (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nama          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  aktif         INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contents (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  steps      TEXT,
  photos     TEXT,
  status     TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','draft')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  mime       TEXT NOT NULL,
  data       BLOB NOT NULL,
  ukuran     INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
`;

async function tambahKolom(db, table, column, ddl) {
  const ada = (await db.prepare(`PRAGMA table_info(${table})`).all()).some((c) => c.name === column);
  if (!ada) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

async function migrasiKontrak(db) {
  await db.exec(SCHEMA_KONTRAK);
  // NULL = akun lama, dianggap 'active'. Pendaftar baru dari frontend: 'pending' -> 'active' / 'rejected'
  await tambahKolom(db, 'users', 'status_daftar', 'TEXT');
  await tambahKolom(db, 'users', 'bergabung_at', 'TEXT'); // YYYY-MM-DD saat diverifikasi admin
  await tambahKolom(db, 'users', 'jabatan', 'TEXT'); // khusus pengurus: Ketua, Bendahara, ...
  await tambahKolom(db, 'withdrawals', 'catatan_tinjau', 'TEXT'); // catatan pengurus saat setujui/tolak
}

module.exports = { migrasiKontrak, SCHEMA_KONTRAK };
