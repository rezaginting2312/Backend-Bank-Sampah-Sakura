/** Kontrak frontend: halaman admin. Token admin. */
const bcrypt = require('bcryptjs');
const multer = require('multer');
const config = require('../config');
const { transaction } = require('../db');
const { setSettings } = require('../services/settings');
const { tempPassword } = require('../services/nasabah');
const { getKategoriInfo } = require('../services/harga');
const { kirimAman } = require('../services/notifier');
const { HttpError, bad, notFound, nowIso, todayWIB, reqString, reqPhone, asyncRouter } = require('../utils');
const {
  JABATAN, SQL_SALDO, keCustomer, keOfficer, keWasteType, ambilSetoran, ambilSettings, wajibLogin, statusNasabah,
  tanggalWIB, IKON_KATEGORI,
} = require('./helpers');
const { keContent } = require('./publik');

const ID_KONTEN = ['beranda', 'tentang', 'cara-kerja', 'jenis-sampah', 'jadwal'];
const MAKS_FOTO = 10;
const MAKS_UNGGAH = 8 * 1024 * 1024;

const unggah = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAKS_UNGGAH, files: 1 },
  fileFilter: (_req, file, cb) =>
    /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)
      ? cb(null, true)
      : cb(new HttpError(400, 'File harus berupa foto (JPG, PNG, atau WebP).')),
}).single('file');

/** "SKR-0031" berikutnya: angka terbesar dari semua nomor nasabah + 1. */
async function nomorSkrBerikutnya(db) {
  const rows = await db.prepare('SELECT no_nasabah FROM users WHERE no_nasabah IS NOT NULL').all();
  const maks = rows.reduce((m, r) => Math.max(m, parseInt(String(r.no_nasabah).replace(/\D/g, ''), 10) || 0), 0);
  return `SKR-${String(maks + 1).padStart(4, '0')}`;
}

function teks(b, field, { max = 255, label = field, wajib = false } = {}) {
  const v = typeof b[field] === 'string' ? b[field].trim() : '';
  if (wajib && !v) throw bad(`${label} wajib diisi.`, { [field]: 'Wajib diisi' });
  if (v.length > max) throw bad(`${label} terlalu panjang (maksimal ${max} karakter).`, { [field]: `Maksimal ${max} karakter` });
  return v;
}

module.exports = (db) => {
  const r = asyncRouter();
  const admin = wajibLogin(db, ['admin']);

  r.get('/admin/summary', admin, async (_req, res) => {
    const nasabah = await db.prepare(`SELECT u.*, ${SQL_SALDO} AS saldo_nasabah FROM users u WHERE u.role = 'nasabah' ORDER BY u.created_at`).all();
    const list = nasabah.map((u) => keCustomer(u, Number(u.saldo_nasabah)));
    const dep = await db.prepare('SELECT COALESCE(SUM(total_berat),0) AS kg, COALESCE(SUM(total_nilai),0) AS rp FROM deposits').get();
    const pengurus = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'pengurus' AND aktif = 1").get();
    res.json({
      activeCustomers: list.filter((c) => c.status === 'active').length,
      pendingCustomers: list.filter((c) => c.status === 'pending'),
      totalWeightKg: Math.round(dep.kg * 1000) / 1000,
      totalValue: dep.rp,
      activeOfficers: pengurus.n,
      recentDeposits: await ambilSetoran(db, { limit: 5 }),
    });
  });

  // PATCH /customers/:id/verify { status: 'active'|'rejected' }
  r.patch('/customers/:id/verify', admin, async (req, res) => {
    const status = (req.body || {}).status;
    if (!['active', 'rejected'].includes(status)) throw bad('Status harus active atau rejected.');
    const u = await db.prepare("SELECT * FROM users WHERE id = ? AND role = 'nasabah'").get(Number(req.params.id));
    if (!u) throw notFound('Nasabah tidak ditemukan.');
    if (statusNasabah(u) !== 'pending') throw new HttpError(409, 'Pendaftar ini sudah diproses sebelumnya.');
    const now = nowIso();
    if (status === 'active') {
      const kode = await nomorSkrBerikutnya(db);
      await db
        .prepare("UPDATE users SET status_daftar = 'active', aktif = 1, no_nasabah = ?, bergabung_at = ?, updated_at = ? WHERE id = ?")
        .run(kode, todayWIB(), now, u.id);
      await kirimAman(
        u.whatsapp,
        `Halo ${u.nama}, akun Bank Sampah Sakura kamu sudah aktif. Nomor nasabah: ${kode}. Silakan masuk pakai nomor WhatsApp ini.`
      );
    } else {
      await db.prepare("UPDATE users SET status_daftar = 'rejected', aktif = 0, updated_at = ? WHERE id = ?").run(now, u.id);
    }
    const fresh = await db.prepare(`SELECT u.*, ${SQL_SALDO} AS saldo_nasabah FROM users u WHERE u.id = ?`).get(u.id);
    res.json({ customer: keCustomer(fresh, Number(fresh.saldo_nasabah)) });
  });

  // POST /users/:id/reset-password -> { temporaryPassword } (nasabah & pengurus)
  r.post('/users/:id/reset-password', admin, async (req, res) => {
    const u = await db.prepare('SELECT id FROM users WHERE id = ?').get(Number(req.params.id));
    if (!u) throw notFound('Akun tidak ditemukan.');
    const temporaryPassword = tempPassword();
    const hash = await bcrypt.hash(temporaryPassword, config.bcryptRounds);
    await db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), u.id);
    res.json({ temporaryPassword });
  });

  r.get('/officers', admin, async (_req, res) => {
    const rows = await db.prepare("SELECT * FROM users WHERE role = 'pengurus' ORDER BY id").all();
    res.json(rows.map(keOfficer));
  });

  r.post('/officers', admin, async (req, res) => {
    const b = req.body || {};
    const nama = reqString(b, 'name', { min: 3, max: 100, label: 'Nama' });
    const whatsapp = reqPhone(b, 'phone');
    if (!JABATAN.includes(b.position)) throw bad(`Pilih jabatan: ${JABATAN.join(', ')}.`, { position: 'Jabatan tidak valid' });
    if (await db.prepare('SELECT id FROM users WHERE whatsapp = ?').get(whatsapp)) {
      throw new HttpError(409, 'Nomor WhatsApp ini sudah dipakai akun lain.', { phone: 'Sudah dipakai' });
    }
    const temporaryPassword = tempPassword();
    const hash = await bcrypt.hash(temporaryPassword, config.bcryptRounds);
    const now = nowIso();
    const ins = await db
      .prepare(
        "INSERT INTO users (role, nama, whatsapp, password_hash, rw, jabatan, aktif, created_at, updated_at) VALUES ('pengurus', ?, ?, ?, '05', ?, 1, ?, ?)"
      )
      .run(nama, whatsapp, hash, b.position, now, now);
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(ins.lastInsertRowid);
    res.status(201).json({ officer: keOfficer(u), temporaryPassword });
  });

  r.patch('/officers/:id', admin, async (req, res) => {
    const status = (req.body || {}).status;
    if (!['active', 'inactive'].includes(status)) throw bad('Status harus active atau inactive.');
    const u = await db.prepare("SELECT * FROM users WHERE id = ? AND role = 'pengurus'").get(Number(req.params.id));
    if (!u) throw notFound('Pengurus tidak ditemukan.');
    if (status === 'inactive' && u.aktif) {
      const aktif = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'pengurus' AND aktif = 1").get();
      if (aktif.n <= 1) throw new HttpError(409, 'Minimal harus ada satu pengurus aktif.');
    }
    await db.prepare('UPDATE users SET aktif = ?, updated_at = ? WHERE id = ?').run(status === 'active' ? 1 : 0, nowIso(), u.id);
    res.json({ officer: keOfficer(await db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)) });
  });

  // PUT /admin/pricing { prices: [{ id, pricePerKg }], schedule: { day, time, place }, minWithdrawal }
  r.put('/admin/pricing', admin, async (req, res) => {
    const b = req.body || {};
    if (!Array.isArray(b.prices)) throw bad('Daftar harga tidak valid.');
    const sch = b.schedule || {};
    const day = teks(sch, 'day', { max: 60, label: 'Hari setor', wajib: true });
    const time = teks(sch, 'time', { max: 40, label: 'Jam setor', wajib: true });
    const place = teks(sch, 'place', { max: 150, label: 'Tempat setor', wajib: true });
    const min = Number(b.minWithdrawal);
    if (!Number.isInteger(min) || min < 0) throw bad('Minimal penarikan tidak valid.', { minWithdrawal: 'Isi angka rupiah' });
    for (const p of b.prices) {
      const harga = Number(p.pricePerKg);
      if (!Number.isInteger(harga) || harga < 0 || harga > 1000000) throw bad('Harga per kg harus angka rupiah 0 sampai 1.000.000.');
    }

    const now = nowIso();
    await transaction(db, async (tx) => {
      for (const p of b.prices) {
        const w = await tx.prepare('SELECT * FROM waste_types WHERE id = ?').get(Number(p.id));
        if (!w) throw bad('Ada jenis sampah yang tidak dikenal.');
        const harga = Number(p.pricePerKg);
        if (harga === w.harga_per_kg) continue;
        await tx
          .prepare('UPDATE waste_types SET harga_per_kg = ?, harga_sebelumnya = ?, harga_diubah_at = ?, updated_at = ? WHERE id = ?')
          .run(harga, w.harga_per_kg, now, now, w.id);
      }
    });
    const [buka, tutup] = time.split(/\s*[-–]\s*/);
    await setSettings(db, {
      jadwal_hari: day, jam_buka: buka || time, jam_tutup: tutup || '', tempat: place,
      min_penarikan: min, harga_diubah: todayWIB(),
    });
    const rows = await db.prepare('SELECT * FROM waste_types WHERE aktif = 1 ORDER BY urutan, id').all();
    const info = await getKategoriInfo(db);
    res.json({ wasteTypes: rows.map((w) => keWasteType(w, info)), settings: await ambilSettings(db) });
  });

  // PATCH /settings/profile { region, address, whatsapp, email, instagram, mapEmbed }
  r.patch('/settings/profile', admin, async (req, res) => {
    const b = req.body || {};
    const email = teks(b, 'email', { max: 120, label: 'Email' }).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Format email tidak valid.', { email: 'Format email tidak valid' });
    const mapEmbed = teks(b, 'mapEmbed', { max: 2000, label: 'Kode peta' });
    if (mapEmbed && !/^https:\/\/www\.google\.com\/maps\/embed\?/.test(mapEmbed)) {
      throw bad('Link peta harus diawali https://www.google.com/maps/embed?', { mapEmbed: 'Link embed Google Maps tidak valid' });
    }
    await setSettings(db, {
      wilayah: teks(b, 'region', { max: 100, label: 'Wilayah', wajib: true }),
      alamat: teks(b, 'address', { max: 255, label: 'Alamat', wajib: true }),
      whatsapp_kontak: teks(b, 'whatsapp', { max: 20, label: 'WhatsApp' }),
      email,
      instagram: teks(b, 'instagram', { max: 60, label: 'Instagram' }).replace(/^@/, ''),
      map_embed: mapEmbed,
    });
    res.json({ settings: await ambilSettings(db) });
  });

  // PUT /content/:id { title, body, steps?, photos?, status }
  r.put('/content/:id', admin, async (req, res) => {
    const id = req.params.id;
    if (!ID_KONTEN.includes(id)) throw notFound('Bagian halaman tidak ditemukan.');
    const lama = await db.prepare('SELECT * FROM contents WHERE id = ?').get(id);
    if (!lama) throw notFound('Bagian halaman tidak ditemukan.');
    const b = req.body || {};
    const title = teks(b, 'title', { max: 150, label: 'Judul', wajib: true });
    const body = teks(b, 'body', { max: 2000, label: 'Isi' });
    if (!['published', 'draft'].includes(b.status)) throw bad('Status harus published atau draft.');

    let steps = lama.steps;
    if (Array.isArray(b.steps)) {
      if (b.steps.length > 10) throw bad('Maksimal 10 langkah.');
      steps = JSON.stringify(b.steps.map((s, i) => ({
        title: teks(s || {}, 'title', { max: 80, label: `Judul langkah ${i + 1}`, wajib: true }),
        body: teks(s || {}, 'body', { max: 300, label: `Isi langkah ${i + 1}` }),
      })));
    }
    let photos = lama.photos;
    if (Array.isArray(b.photos)) {
      if (b.photos.length > MAKS_FOTO) throw bad(`Maksimal ${MAKS_FOTO} foto.`);
      photos = JSON.stringify(b.photos.map((p) => {
        const src = typeof (p || {}).src === 'string' ? p.src.trim() : '';
        if (!/^(https?:\/\/|\/)/.test(src) || src.length > 500) throw bad('Alamat foto tidak valid. Unggah ulang fotonya.');
        return { src, caption: teks(p, 'caption', { max: 150, label: 'Keterangan foto' }) };
      }));
    }
    await db
      .prepare('UPDATE contents SET title = ?, body = ?, steps = ?, photos = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(title, body, steps, photos, b.status, todayWIB(), id);
    res.json({ section: keContent(await db.prepare('SELECT * FROM contents WHERE id = ?').get(id)) });
  });

  // GET /admin/reports?months=3|6|12
  r.get('/admin/reports', admin, async (req, res) => {
    const n = [3, 6, 12].includes(Number(req.query.months)) ? Number(req.query.months) : 6;
    const hari = todayWIB();
    const [y, m] = hari.split('-').map(Number);
    const bulan = Array.from({ length: n }, (_, i) => {
      const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
      return d.toISOString().slice(0, 7);
    });
    const awal = `${bulan[0]}-01`;

    const perBulan = await db
      .prepare(
        `SELECT substr(tanggal,1,7) AS bulan, COUNT(*) AS n, SUM(total_berat) AS kg, SUM(total_nilai) AS rp
         FROM deposits WHERE tanggal >= ? GROUP BY bulan`
      )
      .all(awal);
    const tarik = await db
      .prepare("SELECT jumlah, COALESCE(disetujui_at, diproses_at, created_at) AS waktu FROM withdrawals WHERE status IN ('disetujui','dicairkan')")
      .all();
    const tarikPerBulan = {};
    for (const t of tarik) {
      const b = tanggalWIB(t.waktu).slice(0, 7);
      tarikPerBulan[b] = (tarikPerBulan[b] || 0) + t.jumlah;
    }
    const months = bulan.map((b) => {
      const x = perBulan.find((p) => p.bulan === b);
      return {
        month: b,
        count: x ? x.n : 0,
        weightKg: x ? Math.round(x.kg * 1000) / 1000 : 0,
        value: x ? x.rp : 0,
        withdrawn: tarikPerBulan[b] || 0,
      };
    });

    const byType = (await db
      .prepare(
        `SELECT w.id, w.nama, w.kategori, SUM(i.berat_kg) AS kg, SUM(i.subtotal) AS rp
         FROM deposit_items i JOIN deposits d ON d.id = i.deposit_id JOIN waste_types w ON w.id = i.waste_type_id
         WHERE d.tanggal >= ? GROUP BY w.id ORDER BY kg DESC`
      )
      .all(awal))
      .map((t) => ({
        wasteTypeId: String(t.id), name: t.nama, icon: IKON_KATEGORI[t.kategori],
        weightKg: Math.round(t.kg * 1000) / 1000, value: t.rp,
      }));

    const nasabah = (await db.prepare("SELECT * FROM users WHERE role = 'nasabah'").all()).map((u) => keCustomer(u));
    const aktif = nasabah.filter((c) => c.status === 'active');
    const jumlah = (k) => months.reduce((s, x) => s + x[k], 0);
    res.json({
      months,
      byType,
      totals: {
        count: jumlah('count'),
        weightKg: Math.round(jumlah('weightKg') * 1000) / 1000,
        value: jumlah('value'),
        withdrawn: jumlah('withdrawn'),
        activeCustomers: aktif.length,
        newCustomers: aktif.filter((c) => c.joinedAt && c.joinedAt >= awal).length,
      },
    });
  });

  // POST /uploads (multipart, field "file") -> { url }
  r.post('/uploads', admin, (req, res, next) => {
    unggah(req, res, async (err) => {
      try {
        if (err) {
          if (err.code === 'LIMIT_FILE_SIZE') throw new HttpError(413, 'Ukuran foto maksimal 8 MB.');
          if (err instanceof HttpError) throw err;
          throw bad('Foto gagal diunggah. Coba pilih ulang fotonya.');
        }
        if (!req.file) throw bad('Pilih foto yang mau diunggah.', { file: 'Wajib diisi' });
        const ins = await db
          .prepare('INSERT INTO uploads (mime, data, ukuran, created_at) VALUES (?,?,?,?)')
          .run(req.file.mimetype, req.file.buffer, req.file.size, nowIso());
        const dasar = (process.env.PUBLIC_API_URL || `${req.protocol}://${req.get('host')}/api`).replace(/\/+$/, '');
        res.status(201).json({ url: `${dasar}/uploads/${ins.lastInsertRowid}` });
      } catch (e) {
        next(e);
      }
    });
  });

  return r;
};
