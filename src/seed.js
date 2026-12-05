/**
 * Mengisi data awal: jenis sampah, pengaturan, dan akun pengurus.
 *   npm run seed            -> data awal saja
 *   npm run seed:demo       -> plus contoh nasabah & setoran untuk uji frontend
 *   npm run seed:harga      -> sinkronkan daftar harga ke database yang sudah berjalan
 *
 * Daftar harga di bawah diambil dari "Daftar Harga Bank Sampah Sakura RW 005 Tahun 2025".
 * Harga bisa diubah kapan saja lewat panel pengurus (Harga sampah).
 */
const bcrypt = require('bcryptjs');
const config = require('./config');
const { openDb, transaction } = require('./db');
const { nowIso, normalizePhone } = require('./utils');
const { setSettings, DEFAULTS } = require('./services/settings');
const { createNasabah } = require('./services/nasabah');
const { createDeposit } = require('./services/setoran');
const { seedKontrak } = require('./kontrak/seed');

// [nama, harga per kg] sesuai urutan di daftar harga
const JENIS = [
  ['Majalah', 1100], ['Putihan', 1200], ['Buku', 1000], ['Koran', 1000], ['Boncos', 500],
  ['Gelas bersih', 3500], ['Gelas kopi', 2300], ['Gelas ale-ale', 2500], ['Emberan', 1600],
  ['Emberancor hitam', 600], ['Mainan', 1500], ['Kristal', 2300], ['Gabruk', 1400], ['Naso', 2400],
  ['Tutup aqua galon', 3700], ['Tutup botol/HD', 2400], ['Besi', 3300], ['Kaleng', 2500],
  ['Seng', 1000], ['Alumunium', 9000], ['CD', 3000], ['Bodong kotor', 1500], ['Bodong bersih', 2500],
  ['Gelas kotor', 2000], ['Kardus', 1000], ['Kabin', 1000], ['Beling/kaca', 200], ['Duplek', 200],
  ['Pipa', 700], ['Kabel', 1600], ['Minyak jelantah', 4000], ['Babet', 9000],
];

// Pengelompokan ke 4 kategori di desain (+ Lainnya). Diambil dari urutan daftar harga RW 005;
// istilah lokal yang kurang pasti (Boncos, Kabin, Kristal, Gabruk, Naso, Babet, Kabel) bisa diubah
// lewat PUT /api/pengurus/harga/:id {"kategori": "..."}.
const KATEGORI_JENIS = {
  Plastik: [
    'Gelas bersih', 'Gelas kopi', 'Gelas ale-ale', 'Emberan', 'Emberancor hitam', 'Mainan', 'Kristal',
    'Gabruk', 'Naso', 'Tutup aqua galon', 'Tutup botol/HD', 'Bodong kotor', 'Bodong bersih', 'Gelas kotor', 'Pipa',
  ],
  'Kertas & kardus': ['Majalah', 'Putihan', 'Buku', 'Koran', 'Boncos', 'Kardus', 'Kabin', 'Duplek'],
  Kaca: ['Beling/kaca'],
  'Logam & kaleng': ['Besi', 'Kaleng', 'Seng', 'Alumunium'],
  Lainnya: ['CD', 'Kabel', 'Minyak jelantah', 'Babet'],
};
const kategoriDari = (nama) =>
  Object.keys(KATEGORI_JENIS).find((k) => KATEGORI_JENIS[k].includes(nama)) || 'Lainnya';

// Jenis contoh dari versi awal; dinonaktifkan (bukan dihapus) agar riwayat lama tetap utuh
const JENIS_CONTOH_LAMA = ['Plastik', 'Kertas & kardus', 'Kaca', 'Logam & kaleng'];

/**
 * Samakan tabel jenis sampah dengan daftar harga di atas.
 * Aman dijalankan berulang: harga yang berubah dicatat sebagai harga sebelumnya.
 */
async function syncJenis(db) {
  const now = nowIso();
  const hasil = { baru: 0, diubah: 0, dinonaktifkan: 0 };
  await transaction(db, async (tx) => {
    for (const [i, [nama, harga]] of JENIS.entries()) {
      const ada = await tx.prepare('SELECT * FROM waste_types WHERE nama = ? COLLATE NOCASE').get(nama);
      if (!ada) {
        await tx
          .prepare(
            `INSERT INTO waste_types (nama, kategori, harga_per_kg, urutan, harga_diubah_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(nama, kategoriDari(nama), harga, i + 1, now, now, now);
        hasil.baru += 1;
        continue;
      }
      const berubah = ada.harga_per_kg !== harga;
      await tx
        .prepare(
          `UPDATE waste_types SET harga_per_kg=?, harga_sebelumnya=?, harga_diubah_at=?, urutan=?, kategori=?, aktif=1, updated_at=? WHERE id=?`
        )
        .run(harga, berubah ? ada.harga_per_kg : ada.harga_sebelumnya, berubah ? now : ada.harga_diubah_at, i + 1, kategoriDari(nama), now, ada.id);
      if (berubah) hasil.diubah += 1;
    }

    const baru = new Set(JENIS.map(([n]) => n.toLowerCase()));
    for (const nama of JENIS_CONTOH_LAMA) {
      if (baru.has(nama.toLowerCase())) continue;
      const r = await tx.prepare('UPDATE waste_types SET aktif = 0, updated_at = ? WHERE nama = ? AND aktif = 1').run(now, nama);
      hasil.dinonaktifkan += Number(r.changes);
    }
  });
  return hasil;
}

async function seed(db, { demo = false } = {}) {
  const now = nowIso();

  // Isi jenis sampah hanya pada database kosong, supaya perubahan dari panel pengurus tidak tertimpa
  if ((await db.prepare('SELECT COUNT(*) AS n FROM waste_types').get()).n === 0) await syncJenis(db);

  if (!(await db.prepare('SELECT COUNT(*) AS n FROM settings').get()).n) await setSettings(db, DEFAULTS);

  // Data awal lapisan kontrak frontend: akun admin, konten beranda, fakta jadwal & kontak
  await seedKontrak(db);

  const wa = normalizePhone(process.env.PENGURUS_WA || '081200000000');
  const pwd = process.env.PENGURUS_PASSWORD || 'pengurus123';
  let pengurus = await db.prepare("SELECT * FROM users WHERE role = 'pengurus' AND whatsapp = ?").get(wa);
  if (!pengurus) {
    const hash = await bcrypt.hash(pwd, config.bcryptRounds);
    const r = await db
      .prepare(
        `INSERT INTO users (role, nama, whatsapp, password_hash, rt, rw, created_at, updated_at)
         VALUES ('pengurus', ?, ?, ?, '01', '05', ?, ?)`
      )
      .run(process.env.PENGURUS_NAMA || 'Pengurus Bank Sampah', wa, hash, now, now);
    pengurus = await db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
    console.log(config.env === "production" ? `Akun pengurus dibuat -> WhatsApp: ${wa}` : `Akun pengurus dibuat -> WhatsApp: ${wa}  sandi: ${pwd}  (segera ganti!)`);
  }

  if (demo) {
    const exist = await db.prepare('SELECT * FROM users WHERE whatsapp = ?').get('6281211110001');
    if (!exist) {
      const budi = await createNasabah(db, {
        nama: 'Budi Santoso', whatsapp: '6281211110001', password: 'nasabah123', rt: '03', rw: '05',
        alamat: 'Jl. Mawar No. 5',
      });
      await createNasabah(db, {
        nama: 'Siti Aminah', whatsapp: '6281211110002', password: 'nasabah123', rt: '04', rw: '05',
        alamat: 'Jl. Melati No. 12',
      });
      const id = async (n) => (await db.prepare('SELECT id FROM waste_types WHERE nama = ?').get(n)).id;
      await createDeposit(db, {
        nasabahId: budi.id, petugasId: pengurus.id,
        items: [{ jenis_id: await id('Gelas bersih'), berat_kg: 2.5 }, { jenis_id: await id('Kardus'), berat_kg: 4 }],
      });
      await createDeposit(db, {
        nasabahId: budi.id, petugasId: pengurus.id,
        items: [{ jenis_id: await id('Beling/kaca'), berat_kg: 3 }],
      });
      console.log('Data demo dibuat -> Budi: 081211110001 / nasabah123, Siti: 081211110002 / nasabah123');
    }
  }
}

module.exports = { seed, syncJenis, JENIS, KATEGORI_JENIS };

if (require.main === module) {
  (async () => {
    const db = await openDb(config.dbUrl, { authToken: config.dbAuthToken });
    if (process.argv.includes('--harga')) {
      const h = await syncJenis(db);
      console.log(`Harga disinkronkan: ${h.baru} jenis baru, ${h.diubah} harga berubah, ${h.dinonaktifkan} jenis contoh lama dinonaktifkan.`);
    } else {
      await seed(db, { demo: process.argv.includes('--demo') });
      console.log('Seed selesai.');
    }
    db.close();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
