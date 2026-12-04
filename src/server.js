const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { seed } = require('./seed');
const { kirimPengingat } = require('./services/pengingat');

(async () => {
  const db = openDb(config.dbPath);
  // Aman dijalankan berulang: hanya menambah data awal yang belum ada
  await seed(db, { demo: config.seedDemo });
  createApp(db).listen(config.port, () => {
    console.log(`Bank Sampah Sakura API berjalan di http://localhost:${config.port}`);
  });

  // Pengingat jadwal setor: dicek tiap 10 menit, kirim sekali per hari setor (lihat services/pengingat.js)
  if (config.pengingatAktif) {
    setInterval(() => {
      kirimPengingat(db).catch((e) => console.error('Pengingat gagal:', e.message));
    }, 10 * 60 * 1000);
  }
})();
