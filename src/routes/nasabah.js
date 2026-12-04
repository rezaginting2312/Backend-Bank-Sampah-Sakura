const express = require('express');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const config = require('../config');
const { transaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { getSaldo, getStatistik } = require('../services/saldo');
const { listJenis, groupKategori, getKategoriInfo, KATEGORI } = require('../services/harga');
const { minPenarikan, getSettings } = require('../services/settings');
const { streamBukuTabungan } = require('../services/bukuTabungan');
const { publicUser } = require('../services/nasabah');
const {
  HttpError, bad, wrap, nowIso, todayWIB, monthRange, parsePaging, pagination,
  reqString, optString, reqPassword, reqPhone, bool,
  asyncRouter,
} = require('../utils');

const METODE = ['tunai', 'transfer', 'ewallet'];

module.exports = (db) => {
  const r = asyncRouter();
  r.use(authenticate(db), requireRole('nasabah'));

  const bulanIni = () => monthRange(todayWIB().slice(0, 7));

  // Baris riwayat per jenis sampah (dipakai dashboard & halaman riwayat)
  const ITEM_SELECT = `
    SELECT d.id AS setoran_id, d.tanggal, w.id AS jenis_id, w.nama AS jenis, w.kategori,
           i.berat_kg, i.harga_per_kg, i.subtotal AS nilai, p.nama AS petugas
    FROM deposit_items i
    JOIN deposits d ON d.id = i.deposit_id
    JOIN waste_types w ON w.id = i.waste_type_id
    JOIN users p ON p.id = d.petugas_id`;

  // ---- Dashboard "Ringkasan" ----
  r.get('/dashboard', async (req, res) => {
    const u = req.user;
    const [start, end] = bulanIni();
    const st = await getStatistik(db, u.id, start, end);
    const terakhir = await db
      .prepare(`${ITEM_SELECT} WHERE d.user_id = ? ORDER BY d.tanggal DESC, d.id DESC, i.id LIMIT 5`)
      .all(u.id);
    res.json({
      success: true,
      data: {
        nasabah: { nama: u.nama, no_nasabah: u.no_nasabah, rt: u.rt, rw: u.rw },
        saldo: await getSaldo(db, u.id),
        total_berat_kg: st.total_berat_kg,
        setoran_bulan_ini: st.setoran_bulan_ini,
        riwayat_terakhir: terakhir.map((x) => ({ ...x })),
      },
    });
  });

  // ---- Riwayat setoran: ringkasan + filter jenis/bulan + paginasi ----
  r.get('/setoran', async (req, res) => {
    const where = ['d.user_id = ?'];
    const args = [req.user.id];

    if (req.query.jenis_id) {
      where.push('i.waste_type_id = ?');
      args.push(Number(req.query.jenis_id));
    }
    if (req.query.kategori) {
      const kat = String(req.query.kategori);
      if (!KATEGORI.includes(kat)) throw bad('Kategori tidak valid', { kategori: `Pilih: ${KATEGORI.join(', ')}` });
      where.push('i.waste_type_id IN (SELECT id FROM waste_types WHERE kategori = ?)');
      args.push(kat);
    }
    if (req.query.bulan) {
      const range = monthRange(String(req.query.bulan));
      if (!range) throw bad('Format bulan harus YYYY-MM', { bulan: 'Contoh: 2026-11' });
      where.push('d.tanggal >= ? AND d.tanggal < ?');
      args.push(...range);
    }
    const clause = where.join(' AND ');
    const paging = parsePaging(req.query, { defaultLimit: 6 });
    const st = await getStatistik(db, req.user.id, ...bulanIni());

    const from = `FROM deposit_items i JOIN deposits d ON d.id = i.deposit_id WHERE ${clause}`;
    const total = (await db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...args)).n;
    const sum = await db
      .prepare(
        `SELECT COUNT(DISTINCT d.id) AS jumlah, COALESCE(SUM(i.berat_kg),0) AS berat, COALESCE(SUM(i.subtotal),0) AS nilai ${from}`
      )
      .get(...args);
    const items = await db
      .prepare(`${ITEM_SELECT} WHERE ${clause} ORDER BY d.tanggal DESC, d.id DESC, i.id LIMIT ? OFFSET ?`)
      .all(...args, paging.limit, paging.offset);

    // Bulan-bulan yang punya setoran (untuk isi dropdown filter)
    const bulan = (await db
      .prepare('SELECT DISTINCT substr(tanggal,1,7) AS b FROM deposits WHERE user_id = ? ORDER BY b DESC')
      .all(req.user.id))
      .map((x) => x.b);

    res.json({
      success: true,
      data: {
        // Total keseluruhan "sejak bergabung" (tidak mengikuti filter) untuk 3 kartu di atas tabel
        total: { jumlah_setoran: st.jumlah_setoran, total_berat_kg: st.total_berat_kg, total_nilai: st.total_nilai },
        // Ringkasan sesuai filter yang sedang aktif
        ringkasan: {
          jumlah_setoran: sum.jumlah,
          total_berat_kg: Math.round(sum.berat * 1000) / 1000,
          total_nilai: sum.nilai,
        },
        filter: {
          kategori: KATEGORI,
          jenis: (await listJenis(db, { termasukNonaktif: true })).map((j) => ({ id: j.id, nama: j.nama, kategori: j.kategori })),
          bulan,
        },
        items: items.map((x) => ({ ...x })),
        pagination: pagination(paging, total),
      },
    });
  });

  // ---- Unduh buku tabungan (PDF) ----
  r.get('/setoran/buku-tabungan.pdf', async (req, res) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="buku-tabungan-${req.user.no_nasabah}.pdf"`);
    await streamBukuTabungan(db, req.user, res);
  });

  // ---- Harga sampah (tren + rincian) ----
  r.get('/harga', async (_req, res) => {
    const data = await listJenis(db);
    const diperbarui = data.reduce((m, j) => (j.diperbarui > m ? j.diperbarui : m), '');
    res.json({ success: true, data: { diperbarui: diperbarui || null, kategori: groupKategori(data, await getKategoriInfo(db)), jenis: data } });
  });

  // ---- Tarik saldo ----
  const wdSelect = `SELECT id, jumlah, metode, catatan, status, alasan_tolak, created_at AS diajukan_at, disetujui_at, dicairkan_at, diproses_at
                    FROM withdrawals WHERE user_id = ? ORDER BY id DESC`;

  r.get('/penarikan', async (req, res) => {
    const riwayat = (await db.prepare(wdSelect).all(req.user.id)).map((x) => ({ ...x }));
    res.json({
      success: true,
      data: {
        saldo_tersedia: await getSaldo(db, req.user.id),
        min_penarikan: await minPenarikan(db),
        jadwal_pencairan: (await getSettings(db)).jadwal_pencairan,
        metode: METODE,
        status_terakhir: riwayat[0] || null,
        riwayat,
      },
    });
  });

  r.post('/penarikan', async (req, res) => {
    const b = req.body || {};
    const jumlah = Number(b.jumlah);
    const metode = String(b.metode || '');
    if (!Number.isInteger(jumlah) || jumlah <= 0) throw bad('Jumlah penarikan tidak valid', { jumlah: 'Isi angka rupiah' });
    if (!METODE.includes(metode)) throw bad('Metode pencairan tidak valid', { metode: `Pilih: ${METODE.join(', ')}` });
    const catatan = optString(b, 'catatan', { max: 200 });
    const min = await minPenarikan(db);
    if (jumlah < min) {
      throw bad(`Penarikan minimal Rp ${min.toLocaleString('id-ID')}`, { jumlah: `Minimal Rp ${min.toLocaleString('id-ID')}` });
    }

    // Cek saldo & insert dalam satu transaksi -> tidak ada race condition
    const row = await transaction(db, async (tx) => {
      if (jumlah > (await getSaldo(tx, req.user.id))) {
        throw new HttpError(409, 'Saldo tidak mencukupi', { jumlah: 'Melebihi saldo tersedia' });
      }
      const ins = await tx
        .prepare('INSERT INTO withdrawals (user_id, jumlah, metode, catatan, created_at) VALUES (?,?,?,?,?)')
        .run(req.user.id, jumlah, metode, catatan, nowIso());
      return tx.prepare('SELECT * FROM withdrawals WHERE id = ?').get(ins.lastInsertRowid);
    });
    res.status(201).json({
      success: true,
      message: 'Pengajuan penarikan terkirim, menunggu persetujuan pengurus',
      data: { ...row, saldo_tersedia: await getSaldo(db, req.user.id) },
    });
  });

  // ---- Profil ----
  r.get('/profil', async (req, res) => {
    const u = req.user;
    res.json({
      success: true,
      data: {
        ...publicUser(u),
        notifikasi: { setoran: !!u.notif_setoran, penarikan: !!u.notif_penarikan, pengingat: !!u.notif_pengingat },
        terdaftar_sejak: u.created_at,
      },
    });
  });

  r.put('/profil', async (req, res) => {
    const b = req.body || {};
    const nama = reqString(b, 'nama', { max: 100, label: 'Nama lengkap' });
    const whatsapp = reqPhone(b);
    const rt = optString(b, 'rt', { max: 3 });
    const rw = optString(b, 'rw', { max: 3 }) || '05';
    const alamat = optString(b, 'alamat', { max: 255 });
    const dupe = await db.prepare('SELECT id FROM users WHERE whatsapp = ? AND id != ?').get(whatsapp, req.user.id);
    if (dupe) throw new HttpError(409, 'Nomor WhatsApp sudah dipakai akun lain', { whatsapp: 'Sudah dipakai' });
    await db.prepare('UPDATE users SET nama=?, whatsapp=?, rt=?, rw=?, alamat=?, updated_at=? WHERE id=?')
      .run(nama, whatsapp, rt, rw, alamat, nowIso(), req.user.id);
    const fresh = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({ success: true, message: 'Perubahan disimpan', data: publicUser(fresh) });
  });

  r.put(
    '/profil/password',
    wrap(async (req, res) => {
      const b = req.body || {};
      const lama = typeof b.password_lama === 'string' ? b.password_lama : '';
      const baru = reqPassword(b, 'password_baru', 'Kata sandi baru');
      if (b.konfirmasi !== undefined && b.konfirmasi !== baru) {
        throw bad('Konfirmasi kata sandi tidak sama', { konfirmasi: 'Tidak sama dengan kata sandi baru' });
      }
      if (!(await bcrypt.compare(lama, req.user.password_hash))) {
        throw bad('Kata sandi lama salah', { password_lama: 'Kata sandi lama salah' });
      }
      const hash = await bcrypt.hash(baru, config.bcryptRounds);
      await db.prepare('UPDATE users SET password_hash=?, updated_at=? WHERE id=?').run(hash, nowIso(), req.user.id);
      res.json({ success: true, message: 'Kata sandi berhasil diperbarui' });
    })
  );

  r.put('/profil/notifikasi', async (req, res) => {
    const b = req.body || {};
    const cur = req.user;
    const setoran = b.setoran === undefined ? cur.notif_setoran : bool(b.setoran);
    const penarikan = b.penarikan === undefined ? cur.notif_penarikan : bool(b.penarikan);
    const pengingat = b.pengingat === undefined ? cur.notif_pengingat : bool(b.pengingat);
    await db.prepare('UPDATE users SET notif_setoran=?, notif_penarikan=?, notif_pengingat=?, updated_at=? WHERE id=?')
      .run(setoran, penarikan, pengingat, nowIso(), cur.id);
    res.json({ success: true, message: 'Pengaturan notifikasi disimpan', data: { setoran: !!setoran, penarikan: !!penarikan, pengingat: !!pengingat } });
  });

  // QR nomor nasabah: JSON (data URL) atau ?format=png untuk diunduh
  r.get(
    '/profil/qr',
    wrap(async (req, res) => {
      const no = req.user.no_nasabah;
      if (req.query.format === 'png') {
        const buf = await QRCode.toBuffer(no, { width: 400, margin: 2 });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Content-Disposition', `attachment; filename="qr-${no}.png"`);
        return res.send(buf);
      }
      const dataUrl = await QRCode.toDataURL(no, { width: 300, margin: 2 });
      return res.json({ success: true, data: { no_nasabah: no, qr_data_url: dataUrl } });
    })
  );

  return r;
};
