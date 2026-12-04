/**
 * Pintu masuk Vercel (serverless); Vercel mencari file index.js di akar proyek. Express dipakai sebagai handler fungsi.
 * Database wajib Turso (TURSO_DATABASE_URL), karena disk Vercel tidak permanen.
 * Pengingat WhatsApp dijalankan oleh Vercel Cron lewat GET /api/cron/pengingat (lihat vercel.json).
 */
const config = require('./src/config');
const { openDb } = require('./src/db');
const { seed } = require('./src/seed');
const { createApp } = require('./src/createApp');

let appPromise = null;

function init() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = await openDb(config.dbUrl, { authToken: config.dbAuthToken });
      // Aman dijalankan berulang: hanya menambah data awal yang belum ada
      await seed(db, { demo: config.seedDemo });
      return createApp(db);
    })().catch((err) => {
      appPromise = null; // coba lagi pada permintaan berikutnya
      throw err;
    });
  }
  return appPromise;
}

module.exports = async (req, res) => {
  try {
    const app = await init();
    return app(req, res);
  } catch (err) {
    console.error('Gagal menyalakan server:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ success: false, message: 'Server gagal menyala, cek pengaturan environment' }));
  }
};
