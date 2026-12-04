const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { listJenis, groupKategori, getKategoriInfo, KATEGORI } = require('../services/harga');
const { getSettings } = require('../services/settings');
const { HttpError, bad, round2, nowIso, wrap, reqString, optString, reqPhone, asyncRouter } = require('../utils');
const { kirimAman } = require('../services/notifier');

/** Endpoint tanpa login: landing page (Tentang, Jenis Sampah, Jadwal & Lokasi, footer). */
module.exports = (db) => {
  const r = asyncRouter();

  // Info footer + jadwal & lokasi
  r.get('/info', async (_req, res) => {
    const s = await getSettings(db);
    res.json({
      success: true,
      data: {
        nama: 'Bank Sampah Sakura',
        wilayah: 'RW 05 Srengseng Sawah',
        jadwal: { hari: s.jadwal_hari, jam_buka: s.jam_buka, jam_tutup: s.jam_tutup, pencairan: s.jadwal_pencairan },
        lokasi: { tempat: s.tempat, alamat: s.alamat, peta_url: s.peta_url || null },
        kontak: { alamat: s.alamat, whatsapp: s.whatsapp_kontak, instagram: s.instagram, website: s.website || null },
        min_penarikan: parseInt(s.min_penarikan, 10),
      },
    });
  });

  // Daftar jenis sampah + harga terbaru
  r.get('/jenis-sampah', async (req, res) => {
    const kategori = req.query.kategori ? String(req.query.kategori) : null;
    if (kategori && !KATEGORI.includes(kategori)) {
      throw bad('Kategori tidak valid', { kategori: `Pilih: ${KATEGORI.join(', ')}` });
    }
    res.json({ success: true, data: await listJenis(db, { kategori }) });
  });

  // Jenis sampah dikelompokkan per kategori + rentang harga (untuk kartu harga di landing/halaman harga)
  r.get('/kategori', async (_req, res) => {
    res.json({ success: true, data: groupKategori(await listJenis(db), await getKategoriInfo(db)) });
  });

  // Kalkulator "Hitung estimasi"
  r.post('/estimasi', async (req, res) => {
    const jenis = await db
      .prepare('SELECT * FROM waste_types WHERE id = ? AND aktif = 1')
      .get(Number(req.body.jenis_id));
    const berat = Number(req.body.berat_kg);
    if (!jenis) throw bad('Jenis sampah tidak valid', { jenis_id: 'Pilih jenis sampah' });
    if (!Number.isFinite(berat) || berat <= 0 || berat > 1000) {
      throw bad('Berat tidak valid', { berat_kg: 'Isi 0,01 s/d 1000 kg' });
    }
    res.json({
      success: true,
      data: {
        jenis: jenis.nama,
        berat_kg: round2(berat),
        harga_per_kg: jenis.harga_per_kg,
        estimasi: Math.round(berat * jenis.harga_per_kg),
      },
    });
  });

  // Angka ringkas untuk landing page, dihitung dari data nyata
  r.get('/statistik', async (_req, res) => {
    const s = await getSettings(db);
    const nasabah = (await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'nasabah' AND aktif = 1").get()).n;
    const dep = await db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(total_berat),0) AS kg, COALESCE(SUM(total_nilai),0) AS rp FROM deposits')
      .get();
    const cair = (await db
      .prepare("SELECT COALESCE(SUM(jumlah),0) AS rp FROM withdrawals WHERE status = 'dicairkan'")
      .get()).rp;
    res.json({
      success: true,
      data: {
        jumlah_nasabah: nasabah,
        jumlah_setoran: dep.n,
        total_berat_kg: round2(dep.kg),
        total_nilai_setoran: dep.rp, // nilai seluruh sampah yang sudah disetor
        total_dicairkan: cair, // uang yang benar-benar sudah dibayarkan ke nasabah
        tahun_mulai: s.tahun_mulai ? Number(s.tahun_mulai) : null,
      },
    });
  });

  // Form "Daftar jadi nasabah" di landing: hanya mengajukan, akun dibuat pengurus (tanpa kata sandi)
  const daftarLimiter = config.rateLimit
    ? rateLimit({
        windowMs: 60 * 60 * 1000,
        max: 5,
        standardHeaders: true,
        legacyHeaders: false,
        message: { success: false, message: 'Terlalu banyak pengajuan, coba lagi nanti' },
      })
    : async (_req, _res, next) => next();

  r.post(
    '/pendaftaran',
    daftarLimiter,
    wrap(async (req, res) => {
      const b = req.body || {};
      const nama = reqString(b, 'nama', { max: 100, label: 'Nama lengkap' });
      const whatsapp = reqPhone(b);
      const alamat = optString(b, 'alamat', { max: 255 });
      if (await db.prepare('SELECT 1 FROM users WHERE whatsapp = ?').get(whatsapp)) {
        throw new HttpError(409, 'Nomor WhatsApp sudah terdaftar. Silakan masuk.', { whatsapp: 'Sudah terdaftar' });
      }
      if (await db.prepare("SELECT 1 FROM registrations WHERE whatsapp = ? AND status = 'menunggu'").get(whatsapp)) {
        throw new HttpError(409, 'Pendaftaran dengan nomor ini sudah diajukan dan sedang menunggu pengurus', {
          whatsapp: 'Sudah diajukan',
        });
      }
      await db.prepare('INSERT INTO registrations (nama, whatsapp, alamat, created_at) VALUES (?, ?, ?, ?)').run(
        nama, whatsapp, alamat, nowIso()
      );
      await kirimAman(whatsapp, `Halo ${nama}, pendaftaran Anda di Bank Sampah Sakura sudah kami terima. Pengurus akan menghubungi Anda untuk membuatkan buku tabungan.`);
      res.status(201).json({
        success: true,
        message: 'Pendaftaran terkirim. Pengurus akan menghubungi Anda lewat WhatsApp.',
      });
    })
  );

  return r;
};
