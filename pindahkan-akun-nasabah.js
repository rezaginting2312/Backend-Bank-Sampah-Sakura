
require('dotenv').config();

const { createClient } = require('@libsql/client');
const path = require('path');

const lokal = createClient({
  url: 'file:' + path.resolve('data/bank-sampah.db').replace(/\\/g, '/')
});

const online = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

async function pindahkanAkun() {
  let transaksi;

  try {
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
      throw new Error('Konfigurasi Turso tidak lengkap di .env');
    }

    // Ambil tiga akun nasabah dari database lokal
    const hasilLokal = await lokal.execute(`
      SELECT
        role, no_nasabah, nama, whatsapp, password_hash,
        rt, rw, alamat, notif_setoran, notif_penarikan,
        aktif, created_at, updated_at, notif_pengingat
      FROM users
      WHERE role = 'nasabah'
    `);

    if (hasilLokal.rows.length === 0) {
      throw new Error('Tidak ada akun nasabah di database lokal.');
    }

    console.log('Jumlah akun lokal:', hasilLokal.rows.length);

    // Mulai transaksi database online
    transaksi = await online.transaction('write');

    let berhasil = 0;
    let dilewati = 0;

    for (const akun of hasilLokal.rows) {
      // Cegah akun ganda berdasarkan nomor nasabah atau WhatsApp
      const cek = await transaksi.execute({
        sql: `
          SELECT id
          FROM users
          WHERE no_nasabah = ? OR whatsapp = ?
          LIMIT 1
        `,
        args: [akun.no_nasabah, akun.whatsapp]
      });

      if (cek.rows.length > 0) {
        console.log(`DILEWATI: ${akun.no_nasabah} sudah tersedia.`);
        dilewati++;
        continue;
      }

      // ID tidak disalin agar tidak bentrok dengan akun online
      await transaksi.execute({
        sql: `
          INSERT INTO users (
            role, no_nasabah, nama, whatsapp, password_hash,
            rt, rw, alamat, notif_setoran, notif_penarikan,
            aktif, created_at, updated_at, notif_pengingat
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        args: [
          akun.role,
          akun.no_nasabah,
          akun.nama,
          akun.whatsapp,
          akun.password_hash,
          akun.rt,
          akun.rw,
          akun.alamat,
          akun.notif_setoran,
          akun.notif_penarikan,
          akun.aktif,
          akun.created_at,
          akun.updated_at,
          akun.notif_pengingat
        ]
      });

      console.log(`BERHASIL: ${akun.no_nasabah} - ${akun.nama}`);
      berhasil++;
    }

    await transaksi.commit();
    transaksi = null;

    console.log('\n=== HASIL PEMINDAHAN ===');
    console.log('Berhasil ditambahkan:', berhasil);
    console.log('Dilewati:', dilewati);

    // Verifikasi jumlah akun online
    const verifikasi = await online.execute(`
      SELECT id, no_nasabah, nama, whatsapp, aktif
      FROM users
      WHERE role = 'nasabah'
      ORDER BY no_nasabah
    `);

    console.log('\n=== AKUN NASABAH DI TURSO ===');
    console.table(verifikasi.rows);

  } catch (error) {
    if (transaksi) {
      await transaksi.rollback();
    }

    console.error('\nGAGAL:', error.message);
  } finally {
    await lokal.close();
    await online.close();
  }
}

pindahkanAkun();
