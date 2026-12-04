
const path = require('path');
const { createClient } = require('@libsql/client');
const config = require('../src/config');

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

async function inspect(label, db) {
  console.log(`\n=== DATABASE ${label} ===`);

  for (const table of tables) {
    try {
      const result = await db.execute(
        `SELECT COUNT(*) AS jumlah FROM ${table}`
      );
      console.log(`${table}: ${result.rows[0].jumlah}`);
    } catch (error) {
      console.log(`${table}: TIDAK DAPAT DIBACA (${error.message})`);
    }
  }

  const users = await db.execute(
    `SELECT id, role, whatsapp, no_nasabah
     FROM users`
  );

  const wasteTypes = await db.execute(
    `SELECT nama FROM waste_types`
  );

  const categories = await db.execute(
    `SELECT nama FROM waste_categories`
  );

  const settings = await db.execute(
    `SELECT key FROM settings`
  );

  return {
    users: users.rows,
    wasteTypes: wasteTypes.rows.map(x => String(x.nama).trim().toLowerCase()),
    categories: categories.rows.map(x => String(x.nama).trim().toLowerCase()),
    settings: settings.rows.map(x => String(x.key)),
  };
}

async function main() {
  if (!process.env.TURSO_DATABASE_URL || !config.dbAuthToken) {
    throw new Error(
      'TURSO_DATABASE_URL atau TURSO_AUTH_TOKEN belum tersedia. Periksa konfigurasi lokal tanpa membagikan token.'
    );
  }

  const localPath = path.resolve(config.dbPath);

  const localDb = createClient({
    url: `file:${localPath.replace(/\\/g, '/')}`,
  });

  const tursoDb = createClient({
    url: process.env.TURSO_DATABASE_URL.trim().replace(/^["']+|["']+$/g, ''),
    authToken: config.dbAuthToken,
  });

  try {
    const local = await inspect('LOKAL', localDb);
    const online = await inspect('TURSO', tursoDb);

    const onlinePhones = new Set(
      online.users.map(u => `${u.role}|${u.whatsapp}`)
    );

    const matchedUsers = local.users.filter(
      u => onlinePhones.has(`${u.role}|${u.whatsapp}`)
    );

    const localWaste = new Set(local.wasteTypes);
    const onlineWaste = new Set(online.wasteTypes);

    const sameWaste = [...localWaste].filter(x => onlineWaste.has(x));

    console.log('\n=== PERBANDINGAN ===');
    console.log(`Akun lokal: ${local.users.length}`);
    console.log(`Akun online: ${online.users.length}`);
    console.log(`Akun dengan WhatsApp dan role yang sama: ${matchedUsers.length}`);
    console.log(`Jenis sampah lokal: ${localWaste.size}`);
    console.log(`Jenis sampah online: ${onlineWaste.size}`);
    console.log(`Jenis sampah dengan nama sama: ${sameWaste.length}`);
    console.log(`Kategori dengan nama sama: ${
      local.categories.filter(x => online.categories.includes(x)).length
    }`);
    console.log(`Pengaturan dengan key sama: ${
      local.settings.filter(x => online.settings.includes(x)).length
    }`);

    console.log('\nPemeriksaan selesai. Tidak ada data yang diubah.');
  } finally {
    localDb.close();
    tursoDb.close();
  }
}

main().catch(error => {
  console.error('\nPemeriksaan gagal:', error.message);
  process.exitCode = 1;
});
