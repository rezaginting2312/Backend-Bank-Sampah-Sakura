
const { createClient } = require('@libsql/client');
const path = require('path');

const db = createClient({
  url: 'file:' + path.resolve('data/bank-sampah.db').replace(/\\/g, '/')
});

async function cekAkun() {
  try {
    const result = await db.execute(`
      SELECT id, no_nasabah, nama, whatsapp, aktif
      FROM users
      WHERE role = 'nasabah'
    `);

    console.log('=== DAFTAR AKUN NASABAH LOKAL ===');
    console.table(result.rows);
  } catch (error) {
    console.error('Gagal membaca database:', error.message);
  } finally {
    db.close();
  }
}

cekAkun();
