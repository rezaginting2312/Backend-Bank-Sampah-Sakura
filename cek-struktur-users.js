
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

async function cek() {
  try {
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
      throw new Error('Konfigurasi Turso belum tersedia di .env');
    }

    for (const [nama, db] of [['LOKAL', lokal], ['TURSO', online]]) {
      const kolom = await db.execute("PRAGMA table_info('users')");
      const akun = await db.execute(
        "SELECT COUNT(*) AS jumlah FROM users WHERE role = 'nasabah'"
      );

      console.log(`\n=== ${nama} ===`);
      console.log('Kolom tabel users:');
      console.table(kolom.rows.map(row => ({
        nama: row.name,
        tipe: row.type,
        wajib: row.notnull
      })));

      console.log('Jumlah nasabah:', akun.rows[0].jumlah);
    }
  } catch (error) {
    console.error('Gagal:', error.message);
  } finally {
    await lokal.close();
    await online.close();
  }
}

cek();
