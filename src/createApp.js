const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const crypto = require('crypto');
const { HttpError } = require('./utils');
const { kirimPengingat } = require('./services/pengingat');

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',') }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/', (_req, res) =>
    res.json({ success: true, message: 'Bank Sampah Sakura API berjalan. Cek /api/health atau /api/public/info.' })
  );
  app.get('/api/health', (_req, res) => res.json({ success: true, status: 'ok' }));

  // Dipanggil Vercel Cron (dan bisa dicoba manual) untuk pengingat jadwal setor.
  // Wajib header Authorization: Bearer <CRON_SECRET>; Vercel mengirimnya otomatis bila CRON_SECRET diisi.
  app.get('/api/cron/pengingat', async (req, res, next) => {
    try {
      const secret = config.cronSecret;
      const given = (req.headers.authorization || '').replace(/^Bearer /, '');
      const a = crypto.createHash('sha256').update(given).digest();
      const b = crypto.createHash('sha256').update(secret).digest();
      if (!secret || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'Tidak diizinkan');
      const hasil = config.pengingatAktif ? await kirimPengingat(db) : { terkirim: 0, alasan: 'pengingat dimatikan' };
      res.json({ success: true, data: hasil });
    } catch (e) {
      next(e);
    }
  });

  // Lapisan kontrak frontend SakuraCycle (lihat src/kontrak). Dipasang dulu; format lama Reza diteruskan ke route di bawah.
  app.use('/api', require('./kontrak')(db));

  app.use('/api/auth', require('./routes/auth')(db));
  app.use('/api/public', require('./routes/public')(db));
  app.use('/api/nasabah', require('./routes/nasabah')(db));
  app.use('/api/pengurus', require('./routes/pengurus')(db));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Endpoint tidak ditemukan')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, message: 'Format JSON tidak valid' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ success: false, message: 'Data terlalu besar' });
    }
    if (err instanceof HttpError) {
      const body = { success: false, message: err.message };
      if (err.errors) {
        const clean = Object.fromEntries(Object.entries(err.errors).filter(([, v]) => v !== undefined));
        if (Object.keys(clean).length) body.errors = clean;
      }
      return res.status(err.status).json(body);
    }
    console.error(err);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server' });
  });

  return app;
}

module.exports = { createApp };
