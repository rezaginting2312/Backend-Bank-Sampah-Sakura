
const path = require('path');
const { createClient } = require('@libsql/client');

async function main() {
  const dbPath = path.resolve('data/bank-sampah.db');
  const db = createClient({
    url: `file:${dbPath.replace(/\\/g, '/')}`,
  });

  const tables = [
    'users',
    'waste_types',
    'deposits',
    'deposit_items',
    'withdrawals',
    'password_resets',
    'registrations',
    'waste_categories',
    'settings',
  ];

  try {
    console.log('\n=== JUMLAH DATA DATABASE LOKAL ===');

    for (const table of tables) {
      const result = await db.execute(
        `SELECT COUNT(*) AS jumlah FROM ${table}`
      );

      console.log(`${table}: ${result.rows[0].jumlah}`);
    }

    console.log('\n=== JUMLAH AKUN BERDASARKAN ROLE ===');
    const users = await db.execute(
      `SELECT role, COUNT(*) AS jumlah
       FROM users GROUP BY role`
    );

    for (const row of users.rows) {
      console.log(`${row.role}: ${row.jumlah}`);
    }

    console.log('\n=== PENARIKAN BERDASARKAN STATUS ===');
    const withdrawals = await db.execute(
      `SELECT status, COUNT(*) AS jumlah,
              COALESCE(SUM(jumlah), 0) AS total
       FROM withdrawals GROUP BY status`
    );

    for (const row of withdrawals.rows) {
      console.log(
        `${row.status}: ${row.jumlah} transaksi, total Rp ${row.total}`
      );
    }

    console.log('\n=== TOTAL SETORAN ===');
    const deposits = await db.execute(
      `SELECT COUNT(*) AS jumlah,
              COALESCE(SUM(total_nilai), 0) AS nilai
       FROM deposits`
    );

    console.log(`Jumlah: ${deposits.rows[0].jumlah}`);
    console.log(`Nilai: Rp ${deposits.rows[0].nilai}`);

    console.log('\nPemeriksaan selesai. Database tidak diubah.');
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error('Pemeriksaan gagal:', error.message);
  process.exitCode = 1;
});
