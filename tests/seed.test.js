process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { seed, syncJenis, JENIS } = require('../src/seed');

test('seed mengisi 32 jenis sampah sesuai daftar harga RW 05', async () => {
  const db = await openDb(':memory:');
  await seed(db);
  assert.equal(JENIS.length, 32);
  const rows = await db.prepare('SELECT nama, harga_per_kg FROM waste_types WHERE aktif = 1 ORDER BY urutan').all();
  assert.equal(rows.length, 32);
  assert.deepEqual({ ...rows[5] }, { nama: 'Gelas bersih', harga_per_kg: 3500 });
  assert.deepEqual({ ...rows[19] }, { nama: 'Alumunium', harga_per_kg: 9000 });
  assert.deepEqual({ ...rows[31] }, { nama: 'Babet', harga_per_kg: 9000 });
});

test('seed tidak menimpa perubahan dari panel pengurus', async () => {
  const db = await openDb(':memory:');
  await seed(db);
  await db.prepare("UPDATE waste_types SET harga_per_kg = 4000 WHERE nama = 'Gelas bersih'").run();
  await seed(db);
  assert.equal((await db.prepare("SELECT harga_per_kg FROM waste_types WHERE nama = 'Gelas bersih'").get()).harga_per_kg, 4000);
});

test('syncJenis menonaktifkan jenis contoh lama dan mencatat perubahan harga', async () => {
  const db = await openDb(':memory:');
  const now = new Date().toISOString();
  const ins = (n, h) =>
    db.prepare('INSERT INTO waste_types (nama, harga_per_kg, created_at, updated_at) VALUES (?,?,?,?)').run(n, h, now, now);
  for (const n of ['Plastik', 'Kertas & kardus', 'Kaca', 'Logam & kaleng']) await ins(n, 1000);
  await ins('Kardus', 800);

  const h = await syncJenis(db);
  assert.equal(h.dinonaktifkan, 4);
  assert.equal(h.baru, 31);
  assert.equal(h.diubah, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM waste_types WHERE aktif = 1').get()).n, 32);
  const kardus = await db.prepare("SELECT harga_per_kg, harga_sebelumnya FROM waste_types WHERE nama = 'Kardus'").get();
  assert.deepEqual({ ...kardus }, { harga_per_kg: 1000, harga_sebelumnya: 800 });

  assert.equal((await db.prepare("SELECT kategori FROM waste_types WHERE nama = 'Kardus'").get()).kategori, 'Kertas & kardus');

  // Dijalankan lagi: tidak ada perubahan
  assert.deepEqual({ ...(await syncJenis(db)) }, { baru: 0, diubah: 0, dinonaktifkan: 0 });
});

test('setiap jenis punya kategori dan jumlahnya sesuai pengelompokan', async () => {
  const db = await openDb(':memory:');
  await seed(db);
  const rows = await db.prepare('SELECT kategori, COUNT(*) AS n FROM waste_types WHERE aktif = 1 GROUP BY kategori').all();
  const per = Object.fromEntries(rows.map((r) => [r.kategori, r.n]));
  assert.deepEqual(per, { Plastik: 15, 'Kertas & kardus': 8, Kaca: 1, 'Logam & kaleng': 4, Lainnya: 4 });
});

test('database lama tanpa kolom kategori dimigrasi otomatis', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createClient } = require('@libsql/client');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-'));
  const file = path.join(dir, 'lama.db');
  const lama = createClient({ url: `file:${file.replace(/\\/g, '/')}` });
  await lama.executeMultiple(`CREATE TABLE waste_types (id INTEGER PRIMARY KEY AUTOINCREMENT, nama TEXT NOT NULL UNIQUE,
    harga_per_kg INTEGER NOT NULL, harga_sebelumnya INTEGER, contoh TEXT, syarat TEXT,
    urutan INTEGER NOT NULL DEFAULT 0, aktif INTEGER NOT NULL DEFAULT 1, harga_diubah_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO waste_types (nama, harga_per_kg, created_at, updated_at) VALUES ('Plastik', 3000, 'x', 'x');`);
  lama.close();
  const db = await openDb(file);
  assert.equal((await db.prepare("SELECT kategori FROM waste_types WHERE nama = 'Plastik'").get()).kategori, 'Lainnya');
  await syncJenis(db);
  assert.equal((await db.prepare("SELECT kategori FROM waste_types WHERE nama = 'Gelas bersih'").get()).kategori, 'Plastik');
  db.close();
  // Di Windows file database kadang masih terkunci sesaat setelah ditutup; membersihkan folder sementara cukup dicoba saja
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // abaikan
  }
});
