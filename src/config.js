const path = require('path');
// Saat tes, jangan baca .env agar tes tidak terpengaruh (atau mengirim WhatsApp sungguhan) dari pengaturan lokal
if (process.env.NODE_ENV !== 'test') require('dotenv').config();

const env = process.env.NODE_ENV || 'development';

if (env === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET wajib diisi saat NODE_ENV=production');
}

const waProvider = (process.env.WA_PROVIDER || 'log').toLowerCase();
if (!['log', 'fonnte'].includes(waProvider)) {
  throw new Error('WA_PROVIDER harus "log" atau "fonnte"');
}
if (waProvider === 'fonnte' && !process.env.FONNTE_TOKEN) {
  throw new Error('FONNTE_TOKEN wajib diisi jika WA_PROVIDER=fonnte');
}

// Database: Turso (libsql://...) bila TURSO_DATABASE_URL diisi, selain itu file SQLite lokal (DB_PATH)
const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'bank-sampah.db');
// Bersihkan spasi/enter/tanda kutip yang sering ikut tertempel saat menyalin nilai ke dashboard hosting
const bersih = (v) => (v || '').trim().replace(/^["']+|["']+$/g, '').trim();
const tursoUrl = bersih(process.env.TURSO_DATABASE_URL);
if (tursoUrl && !/^(libsql|https?|wss?):\/\/[^\s/]+/.test(tursoUrl)) {
  throw new Error('TURSO_DATABASE_URL tidak valid: harus berbentuk libsql://nama-db-akun.turso.io (tanpa spasi atau tanda kutip)');
}
const dbUrl = tursoUrl || dbPath;
if (process.env.VERCEL && !tursoUrl) {
  throw new Error('TURSO_DATABASE_URL wajib diisi di Vercel (disk Vercel tidak permanen)');
}

module.exports = {
  dbUrl,
  dbAuthToken: bersih(process.env.TURSO_AUTH_TOKEN),
  cronSecret: process.env.CRON_SECRET || '',
  env,
  waProvider,
  fonnteToken: process.env.FONNTE_TOKEN || '',
  waApiUrl: process.env.WA_API_URL || 'https://api.fonnte.com/send',
  port: Number(process.env.PORT) || 3000,
  dbPath,
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-ganti-di-produksi',
  bcryptRounds: env === 'test' ? 4 : 10,
  corsOrigin: process.env.CORS_ORIGIN || '*',
  // Hanya untuk development: kode reset sandi ikut dikirim di response
  // Kode tidak pernah ikut di respons bila WhatsApp sungguhan aktif (kode harus sampai lewat WhatsApp)
  exposeResetCode: env !== 'production' && waProvider === 'log' && process.env.EXPOSE_RESET_CODE !== 'false',
  rateLimit: env !== 'test',
  // Jeda antar pesan WhatsApp massal (pengingat), dalam milidetik
  waDelayMs: process.env.WA_DELAY_MS !== undefined ? Number(process.env.WA_DELAY_MS) || 0 : 3000,
  pengingatAktif: process.env.PENGINGAT !== 'false',
  // Di balik proxy hosting (Railway/Render) IP asli klien ada di header X-Forwarded-For.
  // Tanpa ini pembatas login menganggap semua pengguna satu IP yang sama.
  trustProxy:
    process.env.TRUST_PROXY !== undefined
      ? Number(process.env.TRUST_PROXY) || false
      : env === 'production' || !!process.env.RENDER || !!process.env.RAILWAY_ENVIRONMENT
        ? 1
        : false,
  // Isi data demo (Budi & Siti) setiap server menyala; berguna untuk hosting tanpa penyimpanan permanen
  seedDemo: process.env.SEED_DEMO === 'true',
};
