/** Kontrak frontend: masuk, daftar, dan data beranda (tanpa token). */
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { getSettings } = require('../services/settings');
const { getKategoriInfo } = require('../services/harga');
const {
  HttpError, bad, nowIso, reqString, optString, reqPassword, reqPhone, normalizePhone, asyncRouter,
} = require('../utils');
const {
  bacaRtRw, statusNasabah, keSessionUser, keWasteType, ambilSettings, buatToken, HASH_PALSU,
} = require('./helpers');

const lewati = async (_req, _res, next) => next();

module.exports = (db) => {
  const r = asyncRouter();

  const limiter = config.rateLimit
    ? rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 30,
        standardHeaders: true,
        legacyHeaders: false,
        message: { success: false, message: 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.' },
      })
    : lewati;

  // POST /auth/login { identifier, password }
  // Body yang membawa "role" adalah format lama Reza (Postman): diteruskan ke routes/auth.js.
  r.post('/auth/login', async (req, res, next) => {
    const b = req.body || {};
    if (b.role !== undefined) return next();
    return limiter(req, res, async () => {
      try {
        const idf = typeof b.identifier === 'string' ? b.identifier.trim() : '';
        const password = typeof b.password === 'string' ? b.password : '';
        if (!idf || !password) throw bad('Nomor WhatsApp/email dan kata sandi wajib diisi.');
        const salah = new HttpError(401, 'Nomor/email atau kata sandi salah.');

        if (idf.includes('@')) {
          const a = await db.prepare('SELECT * FROM admins WHERE email = ?').get(idf.toLowerCase());
          const ok = await bcrypt.compare(password, a ? a.password_hash : HASH_PALSU);
          if (!a || !ok) throw salah;
          if (!a.aktif) throw new HttpError(403, 'Akun admin ini dinonaktifkan.');
          const akun = { ...a, role: 'admin' };
          return res.json({ token: buatToken(akun), user: keSessionUser(akun) });
        }

        const phone = normalizePhone(idf);
        const u = phone ? await db.prepare('SELECT * FROM users WHERE whatsapp = ?').get(phone) : null;
        const ok = await bcrypt.compare(password, u ? u.password_hash : HASH_PALSU);
        if (!u || !ok) throw salah;
        if (u.role === 'nasabah') {
          const st = statusNasabah(u);
          if (st === 'pending') throw new HttpError(403, 'Akunmu masih menunggu verifikasi admin. Coba lagi setelah diverifikasi.');
          if (st === 'rejected') throw new HttpError(403, 'Pendaftaranmu belum disetujui admin. Hubungi pengurus RW 05 untuk info lebih lanjut.');
          if (!u.aktif) throw new HttpError(403, 'Akun nasabah ini dinonaktifkan. Hubungi pengurus RW 05.');
        } else if (!u.aktif) {
          throw new HttpError(403, 'Akun pengurus ini sudah dinonaktifkan admin.');
        }
        return res.json({ token: buatToken(u), user: keSessionUser(u) });
      } catch (e) {
        return next(e);
      }
    });
  });

  // POST /auth/register { name, phone, rtRw, address, password } -> akun berstatus pending
  // Body dengan "nama"/"whatsapp" adalah format lama Reza: diteruskan ke routes/auth.js.
  r.post('/auth/register', async (req, res, next) => {
    const b = req.body || {};
    if (b.nama !== undefined || b.whatsapp !== undefined) return next();
    return limiter(req, res, async () => {
      try {
        const nama = reqString(b, 'name', { min: 3, max: 100, label: 'Nama lengkap' });
        const whatsapp = reqPhone(b, 'phone');
        const { rt, rw } = bacaRtRw(b.rtRw);
        const alamat = optString(b, 'address', { max: 255 });
        const password = reqPassword(b);

        const ada = await db.prepare('SELECT * FROM users WHERE whatsapp = ?').get(whatsapp);
        if (ada) {
          throw new HttpError(
            409,
            statusNasabah(ada) === 'pending'
              ? 'Nomor ini sudah mendaftar dan masih menunggu verifikasi admin.'
              : 'Nomor WhatsApp ini sudah terdaftar. Silakan masuk.',
            { phone: 'Sudah terdaftar' }
          );
        }
        const hash = await bcrypt.hash(password, config.bcryptRounds);
        const now = nowIso();
        await db
          .prepare(
            `INSERT INTO users (role, no_nasabah, nama, whatsapp, password_hash, rt, rw, alamat, aktif, status_daftar, created_at, updated_at)
             VALUES ('nasabah', NULL, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)`
          )
          .run(nama, whatsapp, hash, rt, rw, alamat, now, now);
        return res.status(201).json({ message: 'Pendaftaran terkirim. Tunggu verifikasi admin, ya.' });
      } catch (e) {
        return next(e);
      }
    });
  });

  // GET /stats/public
  r.get('/stats/public', async (_req, res) => {
    const s = await getSettings(db);
    const aktif = await db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(COALESCE(bergabung_at, substr(created_at,1,10))) AS awal FROM users
         WHERE role = 'nasabah' AND aktif = 1 AND COALESCE(status_daftar,'active') = 'active'`
      )
      .get();
    const dep = await db.prepare('SELECT COALESCE(SUM(total_berat),0) AS kg, COALESCE(SUM(total_nilai),0) AS rp FROM deposits').get();
    const tahun = Number(s.tahun_mulai) || (aktif.awal ? Number(aktif.awal.slice(0, 4)) : new Date().getFullYear());
    res.json({
      activeCustomers: aktif.n,
      totalWeightKg: Math.round(dep.kg * 100) / 100,
      totalValue: dep.rp,
      sinceYear: tahun,
    });
  });

  // GET /content (semua bagian, termasuk draf; beranda memfilter yang published)
  r.get('/content', async (_req, res) => {
    const rows = await db.prepare('SELECT * FROM contents ORDER BY rowid').all();
    res.json(rows.map(keContent));
  });

  r.get('/settings', async (_req, res) => res.json(await ambilSettings(db)));

  r.get('/waste-types', async (_req, res) => {
    const rows = await db.prepare('SELECT * FROM waste_types WHERE aktif = 1 ORDER BY urutan, id').all();
    const info = await getKategoriInfo(db);
    res.json(rows.map((w) => keWasteType(w, info)));
  });

  // Foto yang diunggah admin (dipakai galeri beranda)
  r.get('/uploads/:id', async (req, res) => {
    const f = await db.prepare('SELECT mime, data FROM uploads WHERE id = ?').get(Number(req.params.id));
    if (!f) throw new HttpError(404, 'Foto tidak ditemukan.');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    // helmet bawaannya memblokir gambar dari domain lain; frontend ada di domain berbeda
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(Buffer.from(f.data));
  });

  return r;
};

function keContent(c) {
  const out = { id: c.id, label: c.label, title: c.title, body: c.body, status: c.status, updatedAt: c.updated_at };
  if (c.steps) out.steps = JSON.parse(c.steps);
  if (c.photos) out.photos = JSON.parse(c.photos);
  return out;
}

module.exports.keContent = keContent;
