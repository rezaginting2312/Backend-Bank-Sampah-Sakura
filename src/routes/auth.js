const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { signToken, authenticate } = require('../middleware/auth');
const { createNasabah, publicUser } = require('../services/nasabah');
const { kirimAman } = require('../services/notifier');
const {
  HttpError, bad, wrap, nowIso, reqString, optString, reqPassword, reqPhone, normalizePhone,
  asyncRouter,
} = require('../utils');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

module.exports = (db) => {
  const r = asyncRouter();

  const limiter = config.rateLimit
    ? rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 30,
        standardHeaders: true,
        legacyHeaders: false,
        message: { success: false, message: 'Terlalu banyak percobaan, coba lagi beberapa menit lagi' },
      })
    : async (_req, _res, next) => next();

  // Daftar jadi nasabah (tab "Daftar")
  r.post(
    '/register',
    limiter,
    wrap(async (req, res) => {
      const b = req.body || {};
      const nasabah = await createNasabah(db, {
        nama: reqString(b, 'nama', { max: 100, label: 'Nama lengkap' }),
        whatsapp: reqPhone(b),
        password: reqPassword(b),
        rt: optString(b, 'rt', { max: 3 }),
        rw: optString(b, 'rw', { max: 3 }) || '05',
        alamat: optString(b, 'alamat', { max: 255 }),
      });
      res.status(201).json({
        success: true,
        message: `Pendaftaran berhasil. Nomor nasabah Anda ${nasabah.no_nasabah}`,
        data: { token: signToken(nasabah), user: publicUser(nasabah) },
      });
    })
  );

  // Masuk (tab "Masuk", pilihan Nasabah / Pengurus)
  r.post(
    '/login',
    limiter,
    wrap(async (req, res) => {
      const b = req.body || {};
      const role = b.role === 'pengurus' ? 'pengurus' : 'nasabah';
      const idf = typeof b.identifier === 'string' ? b.identifier.trim() : '';
      const password = typeof b.password === 'string' ? b.password : '';
      if (!idf || !password) {
        throw bad('Nomor WhatsApp/nomor nasabah dan kata sandi wajib diisi', {
          identifier: !idf ? 'Wajib diisi' : undefined,
          password: !password ? 'Wajib diisi' : undefined,
        });
      }

      // Bisa login dengan nomor WhatsApp atau nomor nasabah (mis. NS-0001)
      const phone = normalizePhone(idf);
      const user = phone
        ? await db.prepare('SELECT * FROM users WHERE whatsapp = ? AND role = ?').get(phone, role)
        : await db.prepare('SELECT * FROM users WHERE UPPER(no_nasabah) = UPPER(?) AND role = ?').get(idf, role);

      // Selalu jalankan compare agar waktu respons tidak membocorkan keberadaan akun
      const hash = user ? user.password_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali';
      const ok = await bcrypt.compare(password, hash);
      if (!user || !ok) throw new HttpError(401, 'Nomor atau kata sandi salah');
      if (!user.aktif) throw new HttpError(403, 'Akun Anda dinonaktifkan. Hubungi pengurus.');

      res.json({
        success: true,
        data: { token: signToken(user, !!b.remember), user: publicUser(user) },
      });
    })
  );

  // Keluar: token bersifat stateless, klien cukup membuangnya
  r.post('/logout', async (_req, res) => res.json({ success: true, message: 'Berhasil keluar' }));

  r.get('/me', authenticate(db), async (req, res) => {
    res.json({ success: true, data: publicUser(req.user) });
  });

  // Lupa kata sandi -> kode 6 digit dikirim via WhatsApp
  r.post(
    '/lupa-sandi',
    limiter,
    wrap(async (req, res) => {
      const phone = reqPhone(req.body || {});
      const user = await db.prepare('SELECT * FROM users WHERE whatsapp = ? AND aktif = 1').get(phone);
      const generic = {
        success: true,
        message: 'Jika nomor terdaftar, kode reset telah dikirim melalui WhatsApp (berlaku 15 menit)',
      };
      if (!user) return res.json(generic);

      // Satu kode per menit per akun: mencegah nomor orang lain dibanjiri pesan dan menghemat kuota gateway
      const terakhir = await db
        .prepare('SELECT created_at FROM password_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1')
        .get(user.id);
      if (terakhir && Date.now() - new Date(terakhir.created_at).getTime() < 60 * 1000) return res.json(generic);

      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      await db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0').run(user.id);
      await db.prepare(
        'INSERT INTO password_resets (user_id, code_hash, expires_at, created_at) VALUES (?,?,?,?)'
      ).run(user.id, sha256(code), new Date(Date.now() + 15 * 60 * 1000).toISOString(), nowIso());
      await kirimAman(user.whatsapp, `Kode reset kata sandi Bank Sampah Sakura: ${code}. Berlaku 15 menit. Jangan bagikan kode ini.`);

      return res.json(config.exposeResetCode ? { ...generic, dev_kode: code } : generic);
    })
  );

  r.post(
    '/reset-sandi',
    limiter,
    wrap(async (req, res) => {
      const b = req.body || {};
      const phone = reqPhone(b);
      const kode = reqString(b, 'kode', { min: 6, max: 6, label: 'Kode' });
      const baru = reqPassword(b, 'password_baru', 'Kata sandi baru');
      const fail = new HttpError(400, 'Kode salah atau sudah kedaluwarsa', { kode: 'Kode salah atau kedaluwarsa' });

      const user = await db.prepare('SELECT * FROM users WHERE whatsapp = ? AND aktif = 1').get(phone);
      if (!user) throw fail;
      const reset = await db
        .prepare('SELECT * FROM password_resets WHERE user_id = ? AND used = 0 ORDER BY id DESC LIMIT 1')
        .get(user.id);
      if (!reset || reset.expires_at < nowIso() || reset.attempts >= 5) throw fail;

      await db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?').run(reset.id);
      const a = Buffer.from(sha256(kode));
      const c = Buffer.from(reset.code_hash);
      if (!crypto.timingSafeEqual(a, c)) throw fail;

      const hash = await bcrypt.hash(baru, config.bcryptRounds);
      await db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), user.id);
      await db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(reset.id);
      res.json({ success: true, message: 'Kata sandi berhasil diubah, silakan masuk' });
    })
  );

  return r;
};
