
const express = require('express');
const config = require('./src/config');
const { openDb } = require('./src/db');
const { seed } = require('./src/seed');
const { createApp } = require('./src/createApp');

const app = express();

let appPromise = null;

function init() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = await openDb(config.dbUrl, {
        authToken: config.dbAuthToken,
      });

      await seed(db, { demo: config.seedDemo });

      return createApp(db);
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }

  return appPromise;
}

// Middleware untuk menjalankan aplikasi utama
app.use(async (req, res, next) => {
  try {
    const handler = await init();
    return handler(req, res, next);
  } catch (err) {
    console.error('Gagal menyalakan server:', err);

    return res.status(500).json({
      success: false,
      message: 'Server gagal menyala, cek pengaturan environment',
    });
  }
});

module.exports = app;
