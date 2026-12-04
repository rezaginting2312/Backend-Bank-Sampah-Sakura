process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { seed } = require('../src/seed');
const { createNasabah } = require('../src/services/nasabah');
const { setSettings } = require('../src/services/settings');
const { kirimPengingat, parseHari } = require('../src/services/pengingat');

// 2026-12-04 adalah hari Jumat. 10:00 UTC = 17:00 WIB.
const JUMAT_1700 = new Date('2026-12-04T10:00:00Z');

async function siapkan() {
  const db = await openDb(':memory:');
  await seed(db);
  await setSettings(db, { jadwal_hari: 'Sabtu', pengingat_jam: '17:00', jam_buka: '08.00', jam_tutup: '11.00' });
  const buat = async (nama, wa, { pengingat = 1, aktif = 1 } = {}) => {
    const u = await createNasabah(db, { nama, whatsapp: wa, password: 'rahasia123' });
    await db.prepare('UPDATE users SET notif_pengingat = ?, aktif = ? WHERE id = ?').run(pengingat, aktif, u.id);
    return u;
  };
  await buat('A', '6281300000001');
  await buat('B', '6281300000002', { pengingat: 0 }); // tidak mencentang
  await buat('C', '6281300000003', { aktif: 0 }); // akun nonaktif
  return db;
}

function pengirim() {
  const terkirim = [];
  return { terkirim, fn: async (wa, pesan) => terkirim.push({ wa, pesan }) };
}

test('parseHari membaca nama hari Indonesia dan mengabaikan placeholder', () => {
  assert.deepEqual(parseHari('Sabtu'), [6]);
  assert.deepEqual(parseHari('Setiap Sabtu dan Minggu'), [0, 6]);
  assert.deepEqual(parseHari("Jum'at"), [5]);
  assert.deepEqual(parseHari('[HARI SETOR]'), []);
  assert.deepEqual(parseHari(''), []);
});

test('pengingat dikirim sehari sebelum hari setor, hanya ke nasabah aktif yang mencentang, sekali saja', async () => {
  const db = await siapkan();
  const { terkirim, fn } = pengirim();
  const opsi = { kirimFn: fn, delayMs: 0 };

  // Sebelum jam pengingat (16:59 WIB): belum dikirim
  let r = await kirimPengingat(db, new Date('2026-12-04T09:59:00Z'), opsi);
  assert.equal(r.terkirim, 0);

  // Tepat jam 17:00 WIB hari Jumat: kirim ke A saja
  r = await kirimPengingat(db, JUMAT_1700, opsi);
  assert.equal(r.terkirim, 1);
  assert.equal(terkirim[0].wa, '6281300000001');
  assert.match(terkirim[0].pesan, /besok \(Sabtu, 2026-12-05\)/);
  assert.match(terkirim[0].pesan, /08\.00-11\.00/);
  assert.match(terkirim[0].pesan, /Matikan pengingat/);

  // Dijalankan lagi di hari yang sama: tidak ganda
  r = await kirimPengingat(db, new Date('2026-12-04T11:30:00Z'), opsi);
  assert.equal(r.terkirim, 0);
  assert.equal(terkirim.length, 1);

  // Pekan berikutnya dikirim lagi
  r = await kirimPengingat(db, new Date('2026-12-11T10:00:00Z'), opsi);
  assert.equal(r.terkirim, 1);
});

test('tidak dikirim bila besok bukan hari setor atau jadwal belum diisi', async () => {
  const db = await siapkan();
  const { terkirim, fn } = pengirim();
  const opsi = { kirimFn: fn, delayMs: 0 };

  // Kamis 17:00 WIB: besok Jumat, bukan hari setor
  assert.equal((await kirimPengingat(db, new Date('2026-12-03T10:00:00Z'), opsi)).terkirim, 0);

  await setSettings(db, { jadwal_hari: '[HARI SETOR]' });
  assert.equal((await kirimPengingat(db, JUMAT_1700, opsi)).terkirim, 0);
  assert.equal(terkirim.length, 0);
});

test('satu nomor gagal tidak menghentikan pengiriman ke yang lain', async () => {
  const db = await siapkan();
  const u = await createNasabah(db, { nama: 'D', whatsapp: '6281300000004', password: 'rahasia123' });
  await db.prepare('UPDATE users SET notif_pengingat = 1 WHERE id = ?').run(u.id);
  const dicoba = [];
  const fn = async (wa) => {
    dicoba.push(wa);
    if (wa === '6281300000001') throw new Error('device disconnected');
  };
  const r = await kirimPengingat(db, JUMAT_1700, { kirimFn: fn, delayMs: 0 });
  assert.deepEqual(dicoba.sort(), ['6281300000001', '6281300000004']);
  assert.equal(r.terkirim, 1);
  assert.equal(r.gagal, 1);
});
