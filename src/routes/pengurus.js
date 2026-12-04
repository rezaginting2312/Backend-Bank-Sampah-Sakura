const express = require('express');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { transaction } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { getSaldo } = require('../services/saldo');
const { createDeposit, getDeposit, voidDeposit } = require('../services/setoran');
const { createNasabah, publicUser, tempPassword } = require('../services/nasabah');
const { listJenis, formatJenis, getKategoriInfo, KATEGORI } = require('../services/harga');
const { getSettings, setSettings } = require('../services/settings');
const { kirim, kirimAman } = require('../services/notifier');
const {
  HttpError, bad, notFound, wrap, nowIso, isValidDate, parsePaging, pagination, round3,
  reqString, optString, reqPassword, reqPhone, bool,
  asyncRouter,
} = require('../utils');

const rupiah = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`;

/** Ambil kategori dari body; pakai fallback bila tidak dikirim, tolak bila bukan salah satu kategori. */
const reqKategori = (b, fallback) => {
  if (b.kategori === undefined) return fallback;
  if (!KATEGORI.includes(b.kategori)) {
    throw bad('Kategori tidak valid', { kategori: `Pilih: ${KATEGORI.join(', ')}` });
  }
  return b.kategori;
};

module.exports = (db) => {
  const r = asyncRouter();
  r.use(authenticate(db), requireRole('pengurus'));

  const findNasabah = async (id) => {
    const u = await db.prepare("SELECT * FROM users WHERE id = ? AND role = 'nasabah'").get(Number(id));
    if (!u) throw notFound('Nasabah tidak ditemukan');
    return u;
  };

  // =====================================================================
  // INPUT SETORAN
  // =====================================================================

  // Cari nasabah (kolom "Nasabah" di form input) + dipakai halaman Data nasabah
  r.get('/nasabah', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const paging = parsePaging(req.query, { defaultLimit: 20 });
    const where = ["role = 'nasabah'"];
    const args = [];
    if (q) {
      where.push('(nama LIKE ? OR no_nasabah LIKE ? OR whatsapp LIKE ?)');
      args.push(`%${q}%`, `%${q}%`, `%${q.replace(/^0/, '62')}%`);
    }
    if (req.query.aktif === '0' || req.query.aktif === '1') {
      where.push('aktif = ?');
      args.push(Number(req.query.aktif));
    }
    const clause = where.join(' AND ');
    const total = (await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE ${clause}`).get(...args)).n;
    const rows = await db
      .prepare(
        `SELECT u.id, u.no_nasabah, u.nama, u.whatsapp, u.rt, u.rw, u.alamat, u.aktif, u.created_at,
           (SELECT MAX(tanggal) FROM deposits WHERE user_id = u.id) AS setoran_terakhir,
           (SELECT COALESCE(SUM(total_berat),0) FROM deposits WHERE user_id = u.id) AS total_berat_kg
         FROM users u WHERE ${clause} ORDER BY u.nama COLLATE NOCASE LIMIT ? OFFSET ?`
      )
      .all(...args, paging.limit, paging.offset);
    res.json({
      success: true,
      data: {
        items: await Promise.all(rows.map(async (u) => ({ ...u, aktif: !!u.aktif, saldo: await getSaldo(db, u.id) }))),
        pagination: pagination(paging, total),
      },
    });
  });

  // Daftarkan warga langsung oleh pengurus (mis. warga tanpa HP)
  r.post(
    '/nasabah',
    wrap(async (req, res) => {
      const b = req.body || {};
      const given = typeof b.password === 'string' && b.password ? reqPassword(b) : null;
      const password = given || tempPassword();
      const u = await createNasabah(db, {
        nama: reqString(b, 'nama', { max: 100, label: 'Nama lengkap' }),
        whatsapp: reqPhone(b),
        password,
        rt: optString(b, 'rt', { max: 3 }),
        rw: optString(b, 'rw', { max: 3 }) || '05',
        alamat: optString(b, 'alamat', { max: 255 }),
      });
      res.status(201).json({
        success: true,
        message: `Nasabah terdaftar dengan nomor ${u.no_nasabah}`,
        data: { ...publicUser(u), ...(given ? {} : { password_sementara: password }) },
      });
    })
  );

  r.get('/nasabah/:id', async (req, res) => {
    const u = await findNasabah(req.params.id);
    const ids = await db
      .prepare('SELECT id FROM deposits WHERE user_id = ? ORDER BY tanggal DESC, id DESC LIMIT 10')
      .all(u.id);
    const riwayat = await Promise.all(ids.map((d) => getDeposit(db, d.id)));
    res.json({
      success: true,
      data: { ...publicUser(u), aktif: !!u.aktif, saldo: await getSaldo(db, u.id), setoran_terakhir: riwayat }
    });
  });

  r.patch('/nasabah/:id', async (req, res) => {
    const u = await findNasabah(req.params.id);
    const b = req.body || {};
    const nama = b.nama !== undefined ? reqString(b, 'nama', { max: 100, label: 'Nama lengkap' }) : u.nama;
    const whatsapp = b.whatsapp !== undefined ? reqPhone(b) : u.whatsapp;
    const rt = b.rt !== undefined ? optString(b, 'rt', { max: 3 }) : u.rt;
    const alamat = b.alamat !== undefined ? optString(b, 'alamat', { max: 255 }) : u.alamat;
    const aktif = b.aktif !== undefined ? bool(b.aktif) : u.aktif;
    const dupe = await db.prepare('SELECT id FROM users WHERE whatsapp = ? AND id != ?').get(whatsapp, u.id);
    if (dupe) throw new HttpError(409, 'Nomor WhatsApp sudah dipakai akun lain', { whatsapp: 'Sudah dipakai' });
    await db.prepare('UPDATE users SET nama=?, whatsapp=?, rt=?, alamat=?, aktif=?, updated_at=? WHERE id=?')
      .run(nama, whatsapp, rt, alamat, aktif, nowIso(), u.id);
    res.json({ success: true, message: 'Data nasabah diperbarui', data: publicUser(await findNasabah(u.id)) });
  });

  r.post(
    '/nasabah/:id/reset-password',
    wrap(async (req, res) => {
      const u = await findNasabah(req.params.id);
      const sementara = tempPassword();
      const hash = await bcrypt.hash(sementara, config.bcryptRounds);
      await db.prepare('UPDATE users SET password_hash=?, updated_at=? WHERE id=?').run(hash, nowIso(), u.id);
      res.json({
        success: true,
        message: 'Kata sandi direset. Berikan kata sandi sementara ini ke nasabah.',
        data: { password_sementara: sementara },
      });
    })
  );

  // Jenis sampah aktif + harga (untuk dropdown baris setoran)
  r.get('/jenis-sampah', async (_req, res) => res.json({ success: true, data: await listJenis(db) }));

  // Simpan setoran. nasabah dicari lewat nasabah_id atau no_nasabah (hasil scan QR)
  r.post('/setoran', async (req, res) => {
    const b = req.body || {};
    let nasabahId = Number(b.nasabah_id);
    if (!nasabahId && typeof b.no_nasabah === 'string') {
      const row = await db
        .prepare("SELECT id FROM users WHERE UPPER(no_nasabah) = UPPER(?) AND role = 'nasabah'")
        .get(b.no_nasabah.trim());
      nasabahId = row ? row.id : 0;
    }
    if (!nasabahId) throw bad('Pilih nasabah terlebih dahulu', { nasabah_id: 'Nasabah wajib dipilih' });

    const hasil = await createDeposit(db, {
      nasabahId,
      petugasId: req.user.id,
      tanggal: b.tanggal,
      items: b.items,
    });

    const { nasabah, ...setoran } = hasil;
    if (nasabah.notif_setoran) {
      await kirimAman(
        nasabah.whatsapp,
        `Setoran sampah ${setoran.tanggal} tercatat: ${setoran.total_berat_kg} kg senilai ${rupiah(setoran.total_nilai)}. Saldo Anda ${rupiah(setoran.saldo_baru)}.`
      );
    }
    res.status(201).json({ success: true, message: 'Setoran tersimpan', data: setoran });
  });

  r.get('/setoran', async (req, res) => {
    const where = ['1=1'];
    const args = [];
    if (req.query.nasabah_id) {
      where.push('d.user_id = ?');
      args.push(Number(req.query.nasabah_id));
    }
    for (const [key, op] of [['dari', '>='], ['sampai', '<=']]) {
      if (req.query[key]) {
        if (!isValidDate(String(req.query[key]))) throw bad(`Tanggal ${key} tidak valid`, { [key]: 'Format YYYY-MM-DD' });
        where.push(`d.tanggal ${op} ?`);
        args.push(String(req.query[key]));
      }
    }
    const clause = where.join(' AND ');
    const paging = parsePaging(req.query, { defaultLimit: 20 });
    const total = (await db.prepare(`SELECT COUNT(*) AS n FROM deposits d WHERE ${clause}`).get(...args)).n;
    const ids = await db
      .prepare(`SELECT d.id FROM deposits d WHERE ${clause} ORDER BY d.tanggal DESC, d.id DESC LIMIT ? OFFSET ?`)
      .all(...args, paging.limit, paging.offset);
    res.json({
      success: true,
      data: { items: await Promise.all(ids.map((d) => getDeposit(db, d.id))), pagination: pagination(paging, total) },
    });
  });

  r.get('/setoran/:id', async (req, res) => {
    const d = await getDeposit(db, Number(req.params.id));
    if (!d) throw notFound('Setoran tidak ditemukan');
    res.json({ success: true, data: d });
  });

  r.delete('/setoran/:id', async (req, res) => {
    await voidDeposit(db, Number(req.params.id));
    res.json({ success: true, message: 'Setoran dibatalkan' });
  });

  // =====================================================================
  // REKAP SETORAN
  // =====================================================================
  async function buildRekap(dari, sampai) {
    for (const [k, v] of [['dari', dari], ['sampai', sampai]]) {
      if (v && !isValidDate(v)) throw bad(`Tanggal ${k} tidak valid`, { [k]: 'Format YYYY-MM-DD' });
    }
    const where = ['1=1'];
    const args = [];
    if (dari) { where.push('d.tanggal >= ?'); args.push(dari); }
    if (sampai) { where.push('d.tanggal <= ?'); args.push(sampai); }
    const clause = where.join(' AND ');

    const total = await db
      .prepare(
        `SELECT COUNT(*) AS jumlah_setoran, COUNT(DISTINCT user_id) AS nasabah_aktif,
                COALESCE(SUM(total_berat),0) AS total_berat_kg, COALESCE(SUM(total_nilai),0) AS total_nilai
         FROM deposits d WHERE ${clause}`
      )
      .get(...args);
    const perJenis = await db
      .prepare(
        `SELECT w.id AS jenis_id, w.nama AS jenis, w.kategori, SUM(i.berat_kg) AS berat_kg, SUM(i.subtotal) AS nilai
         FROM deposit_items i JOIN deposits d ON d.id = i.deposit_id JOIN waste_types w ON w.id = i.waste_type_id
         WHERE ${clause} GROUP BY w.id ORDER BY w.urutan, w.id`
      )
      .all(...args);
    const perKategori = await db
      .prepare(
        `SELECT w.kategori, SUM(i.berat_kg) AS berat_kg, SUM(i.subtotal) AS nilai
         FROM deposit_items i JOIN deposits d ON d.id = i.deposit_id JOIN waste_types w ON w.id = i.waste_type_id
         WHERE ${clause} GROUP BY w.kategori`
      )
      .all(...args);
    const perHari = await db
      .prepare(
        `SELECT tanggal, COUNT(*) AS jumlah_setoran, SUM(total_berat) AS berat_kg, SUM(total_nilai) AS nilai
         FROM deposits d WHERE ${clause} GROUP BY tanggal ORDER BY tanggal DESC`
      )
      .all(...args);
    const fix = (x) => ({ ...x, berat_kg: round3(x.berat_kg) });
    return {
      periode: { dari: dari || null, sampai: sampai || null },
      total: { ...total, total_berat_kg: round3(total.total_berat_kg) },
      per_kategori: KATEGORI.map((k) => perKategori.find((x) => x.kategori === k)).filter(Boolean).map(fix),
      per_jenis: perJenis.map(fix),
      per_hari: perHari.map(fix),
    };
  }

  r.get('/rekap', async (req, res) => {
    res.json({ success: true, data: await buildRekap(req.query.dari, req.query.sampai) });
  });

  // Ekspor CSV rincian setoran (bisa dibuka di Excel)
  r.get('/rekap/export.csv', async (req, res) => {
    const { dari, sampai } = req.query;
    for (const [k, v] of [['dari', dari], ['sampai', sampai]]) {
      if (v && !isValidDate(String(v))) throw bad(`Tanggal ${k} tidak valid`, { [k]: 'Format YYYY-MM-DD' });
    }
    const where = ['1=1'];
    const args = [];
    if (dari) { where.push('d.tanggal >= ?'); args.push(dari); }
    if (sampai) { where.push('d.tanggal <= ?'); args.push(sampai); }
    const rows = await db
      .prepare(
        `SELECT d.tanggal, u.no_nasabah, u.nama, w.nama AS jenis, i.berat_kg, i.harga_per_kg, i.subtotal, p.nama AS petugas
         FROM deposit_items i JOIN deposits d ON d.id = i.deposit_id
         JOIN users u ON u.id = d.user_id JOIN users p ON p.id = d.petugas_id
         JOIN waste_types w ON w.id = i.waste_type_id
         WHERE ${where.join(' AND ')} ORDER BY d.tanggal, d.id, i.id`
      )
      .all(...args);
    // Cegah CSV injection: awali sel berawalan = + - @ dengan apostrof
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const head = ['Tanggal', 'No Nasabah', 'Nama', 'Jenis', 'Berat (kg)', 'Harga/kg', 'Subtotal', 'Petugas'];
    const lines = [head.map(cell).join(',')].concat(
      rows.map((x) => [x.tanggal, x.no_nasabah, x.nama, x.jenis, x.berat_kg, x.harga_per_kg, x.subtotal, x.petugas].map(cell).join(','))
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rekap-setoran.csv"');
    res.send(`﻿${lines.join('\r\n')}`);
  });

  // =====================================================================
  // HARGA SAMPAH
  // =====================================================================
  r.get('/harga', async (_req, res) => res.json({ success: true, data: await listJenis(db, { termasukNonaktif: true }) }));

  r.post('/harga', async (req, res) => {
    const b = req.body || {};
    const nama = reqString(b, 'nama', { max: 60, label: 'Nama jenis' });
    const harga = Number(b.harga_per_kg);
    if (!Number.isInteger(harga) || harga < 0) throw bad('Harga tidak valid', { harga_per_kg: 'Isi angka rupiah per kg' });
    if (await db.prepare('SELECT id FROM waste_types WHERE nama = ? COLLATE NOCASE').get(nama)) {
      throw new HttpError(409, 'Jenis sampah sudah ada', { nama: 'Sudah ada' });
    }
    const now = nowIso();
    const urutan = (await db.prepare('SELECT COALESCE(MAX(urutan),0)+1 AS n FROM waste_types').get()).n;
    const ins = await db
      .prepare(
        `INSERT INTO waste_types (nama, kategori, harga_per_kg, contoh, syarat, urutan, harga_diubah_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)`
      )
      .run(nama, reqKategori(b, 'Lainnya'), harga, optString(b, 'contoh'), optString(b, 'syarat'), urutan, now, now, now);
    const row = await db.prepare('SELECT * FROM waste_types WHERE id = ?').get(ins.lastInsertRowid);
    res.status(201).json({ success: true, message: 'Jenis sampah ditambahkan', data: formatJenis(row) });
  });

  r.put('/harga/:id', async (req, res) => {
    const w = await db.prepare('SELECT * FROM waste_types WHERE id = ?').get(Number(req.params.id));
    if (!w) throw notFound('Jenis sampah tidak ditemukan');
    const b = req.body || {};
    const nama = b.nama !== undefined ? reqString(b, 'nama', { max: 60, label: 'Nama jenis' }) : w.nama;
    let harga = w.harga_per_kg;
    if (b.harga_per_kg !== undefined) {
      harga = Number(b.harga_per_kg);
      if (!Number.isInteger(harga) || harga < 0) throw bad('Harga tidak valid', { harga_per_kg: 'Isi angka rupiah per kg' });
    }
    const dupe = await db.prepare('SELECT id FROM waste_types WHERE nama = ? COLLATE NOCASE AND id != ?').get(nama, w.id);
    if (dupe) throw new HttpError(409, 'Nama jenis sudah dipakai', { nama: 'Sudah ada' });

    const now = nowIso();
    const berubah = harga !== w.harga_per_kg;
    await db.prepare(
      `UPDATE waste_types SET nama=?, harga_per_kg=?, harga_sebelumnya=?, harga_diubah_at=?, contoh=?, syarat=?, aktif=?, kategori=?, updated_at=? WHERE id=?`
    ).run(
      nama,
      harga,
      berubah ? w.harga_per_kg : w.harga_sebelumnya,
      berubah ? now : w.harga_diubah_at,
      b.contoh !== undefined ? optString(b, 'contoh') : w.contoh,
      b.syarat !== undefined ? optString(b, 'syarat') : w.syarat,
      b.aktif !== undefined ? bool(b.aktif) : w.aktif,
      reqKategori(b, w.kategori),
      now,
      w.id
    );
    const row = await db.prepare('SELECT * FROM waste_types WHERE id = ?').get(w.id);
    res.json({ success: true, message: 'Harga diperbarui', data: formatJenis(row) });
  });

  // =====================================================================
  // PENARIKAN SALDO
  // =====================================================================
  const NEXT = { diajukan: ['disetujui', 'ditolak'], disetujui: ['dicairkan', 'ditolak'], dicairkan: [], ditolak: [] };

  r.get('/penarikan', async (req, res) => {
    const status = req.query.status ? String(req.query.status) : null;
    if (status && !(status in NEXT)) throw bad('Status tidak valid', { status: Object.keys(NEXT).join(', ') });
    const paging = parsePaging(req.query, { defaultLimit: 20 });
    const clause = status ? 'WHERE w.status = ?' : '';
    const args = status ? [status] : [];
    const total = (await db.prepare(`SELECT COUNT(*) AS n FROM withdrawals w ${clause}`).get(...args)).n;
    const rows = await db
      .prepare(
        `SELECT w.id, w.jumlah, w.metode, w.catatan, w.status, w.alasan_tolak, w.created_at AS diajukan_at, w.diproses_at,
                u.id AS nasabah_id, u.nama AS nasabah_nama, u.no_nasabah, u.whatsapp
         FROM withdrawals w JOIN users u ON u.id = w.user_id ${clause}
         ORDER BY CASE w.status WHEN 'diajukan' THEN 0 WHEN 'disetujui' THEN 1 ELSE 2 END, w.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...args, paging.limit, paging.offset);
    const menunggu = (await db.prepare("SELECT COUNT(*) AS n FROM withdrawals WHERE status IN ('diajukan','disetujui')").get()).n;
    res.json({
      success: true,
      data: { menunggu, items: rows.map((x) => ({ ...x })), pagination: pagination(paging, total) },
    });
  });

  r.patch('/penarikan/:id', async (req, res) => {
    const w = await db.prepare('SELECT w.*, u.whatsapp, u.notif_penarikan FROM withdrawals w JOIN users u ON u.id = w.user_id WHERE w.id = ?')
      .get(Number(req.params.id));
    if (!w) throw notFound('Pengajuan tidak ditemukan');
    const status = String((req.body || {}).status || '');
    if (!(status in NEXT)) throw bad('Status tidak valid', { status: Object.keys(NEXT).join(', ') });
    if (!NEXT[w.status].includes(status)) {
      throw new HttpError(409, `Status tidak bisa diubah dari "${w.status}" ke "${status}"`);
    }
    const alasan = status === 'ditolak' ? reqString(req.body, 'alasan', { max: 200, label: 'Alasan penolakan' }) : null;

    // Catat waktu tiap tahap agar halaman nasabah bisa menampilkan timeline (diajukan -> disetujui -> dicairkan)
    const sekarang = nowIso();
    // Syarat status lama di WHERE: dua pengurus yang menekan bersamaan tidak saling menimpa
    const upd = await db
      .prepare(
        'UPDATE withdrawals SET status=?, alasan_tolak=?, diproses_oleh=?, diproses_at=?, disetujui_at=?, dicairkan_at=? WHERE id=? AND status=?'
      )
      .run(
        status,
        alasan,
        req.user.id,
        sekarang,
        status === 'disetujui' ? sekarang : w.disetujui_at,
        status === 'dicairkan' ? sekarang : w.dicairkan_at,
        w.id,
        w.status
      );
    if (!upd.changes) throw new HttpError(409, 'Status pengajuan sudah berubah, muat ulang halaman');

    const pesan = {
      disetujui: `Pengajuan penarikan ${rupiah(w.jumlah)} disetujui pengurus. Mohon tunggu pencairan.`,
      dicairkan: `Penarikan ${rupiah(w.jumlah)} sudah dicairkan (${w.metode}).`,
      ditolak: `Pengajuan penarikan ${rupiah(w.jumlah)} ditolak: ${alasan}. Saldo dikembalikan.`,
    }[status];
    if (w.notif_penarikan) await kirimAman(w.whatsapp, pesan);

    res.json({ success: true, message: 'Status penarikan diperbarui', data: { id: w.id, status } });
  });

  // =====================================================================
  // PENGATURAN & AKUN PENGURUS
  // =====================================================================
  // Keterangan per kategori (kolom "Contoh" dan "Syarat" di tabel Rincian halaman Harga sampah)
  r.get('/kategori', async (_req, res) => {
    const info = await getKategoriInfo(db);
    res.json({
      success: true,
      data: KATEGORI.map((nama) => ({
        nama,
        contoh: (info[nama] && info[nama].contoh) || null,
        syarat: (info[nama] && info[nama].syarat) || null,
        harga_tampil: (info[nama] && info[nama].harga_tampil) || null,
      })),
    });
  });

  r.put('/kategori/:nama', async (req, res) => {
    const nama = req.params.nama;
    if (!KATEGORI.includes(nama)) throw notFound('Kategori tidak ditemukan');
    const b = req.body || {};
    const cur = (await getKategoriInfo(db))[nama] || {};
    const contoh = b.contoh !== undefined ? optString(b, 'contoh', { max: 200 }) : cur.contoh || null;
    const syarat = b.syarat !== undefined ? optString(b, 'syarat', { max: 200 }) : cur.syarat || null;
    const harga_tampil =
      b.harga_tampil !== undefined ? optString(b, 'harga_tampil', { max: 40 }) : cur.harga_tampil || null;
    await db.prepare(
      'INSERT INTO waste_categories (nama, contoh, syarat, harga_tampil) VALUES (?,?,?,?) ON CONFLICT(nama) DO UPDATE SET contoh = excluded.contoh, syarat = excluded.syarat, harga_tampil = excluded.harga_tampil'
    ).run(nama, contoh, syarat, harga_tampil);
    res.json({ success: true, message: 'Keterangan kategori disimpan', data: { nama, contoh, syarat, harga_tampil } });
  });

  // Kirim pesan uji untuk memastikan gateway WhatsApp terhubung (default: ke nomor pengurus sendiri)
  r.post(
    '/tes-notifikasi',
    wrap(async (req, res) => {
      const b = req.body || {};
      const tujuan = b.whatsapp !== undefined ? reqPhone(b) : req.user.whatsapp;
      try {
        await kirim(tujuan, 'Tes notifikasi Bank Sampah Sakura: gateway WhatsApp terhubung dengan baik.');
      } catch (err) {
        throw new HttpError(502, `Gagal mengirim pesan: ${err.message}`);
      }
      res.json({
        success: true,
        message:
          config.waProvider === 'log'
            ? 'Mode log: pesan hanya dicetak di terminal server. Atur WA_PROVIDER=fonnte agar benar-benar terkirim.'
            : `Pesan uji dikirim ke ${tujuan}`,
        data: { provider: config.waProvider, tujuan },
      });
    })
  );

  r.get('/pengaturan', async (_req, res) => res.json({ success: true, data: await getSettings(db) }));

  r.put('/pengaturan', async (req, res) => {
    const b = req.body || {};
    const allowed = [
      'jadwal_hari', 'jam_buka', 'jam_tutup', 'alamat', 'whatsapp_kontak', 'instagram',
      'min_penarikan', 'jadwal_pencairan', 'pengingat_jam', 'tempat', 'peta_url', 'website', 'tahun_mulai',
    ];
    const upd = {};
    for (const k of allowed) {
      if (b[k] === undefined) continue;
      if (k === 'pengingat_jam') {
        if (typeof b[k] !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b[k].trim())) {
          throw bad('Jam pengingat tidak valid', { pengingat_jam: 'Format HH:MM, mis. 17:00' });
        }
        upd[k] = b[k].trim();
        continue;
      }
      if (k === 'peta_url' || k === 'website') {
        const v = typeof b[k] === 'string' ? b[k].trim() : '';
        if (v && (!/^https?:\/\/\S+$/i.test(v) || v.length > 500)) {
          throw bad(`${k} tidak valid`, { [k]: 'Isi tautan lengkap diawali http:// atau https://' });
        }
        upd[k] = v;
        continue;
      }
      if (k === 'tahun_mulai') {
        const v = b[k] === null ? '' : String(b[k]).trim();
        if (v && !/^20\d{2}$/.test(v)) throw bad('Tahun mulai tidak valid', { tahun_mulai: 'Isi tahun 4 digit, mis. 2024' });
        upd[k] = v;
        continue;
      }
      if (k === 'min_penarikan') {
        const n = Number(b[k]);
        if (!Number.isInteger(n) || n < 0) throw bad('Minimal penarikan tidak valid', { min_penarikan: 'Isi angka rupiah' });
        upd[k] = n;
      } else {
        if (typeof b[k] !== 'string' || b[k].length > 255) throw bad(`${k} tidak valid`, { [k]: 'Teks maksimal 255 karakter' });
        upd[k] = b[k].trim();
      }
    }
    await setSettings(db, upd);
    res.json({ success: true, message: 'Pengaturan disimpan', data: await getSettings(db) });
  });

  // Ganti kata sandi pengurus yang sedang login
  r.put(
    '/password',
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

  r.post(
    '/akun',
    wrap(async (req, res) => {
      const b = req.body || {};
      const nama = reqString(b, 'nama', { max: 100, label: 'Nama' });
      const whatsapp = reqPhone(b);
      const password = reqPassword(b);
      if (await db.prepare('SELECT id FROM users WHERE whatsapp = ?').get(whatsapp)) {
        throw new HttpError(409, 'Nomor WhatsApp sudah terdaftar', { whatsapp: 'Sudah terdaftar' });
      }
      const hash = await bcrypt.hash(password, config.bcryptRounds);
      const now = nowIso();
      const ins = await db
        .prepare("INSERT INTO users (role, nama, whatsapp, password_hash, created_at, updated_at) VALUES ('pengurus',?,?,?,?,?)")
        .run(nama, whatsapp, hash, now, now);
      res.status(201).json({
        success: true,
        message: 'Akun pengurus dibuat',
        data: publicUser(await db.prepare('SELECT * FROM users WHERE id = ?').get(ins.lastInsertRowid)),
      });
    })
  );

  // =====================================================================
  // PENDAFTARAN DARI LANDING PAGE
  // =====================================================================

  r.get('/pendaftaran', async (req, res) => {
    const status = req.query.status ? String(req.query.status) : 'menunggu';
    if (!['menunggu', 'diproses', 'ditolak', 'semua'].includes(status)) {
      throw bad('Status tidak valid', { status: 'Pilih: menunggu, diproses, ditolak, semua' });
    }
    const paging = parsePaging(req.query, { defaultLimit: 20 });
    const where = status === 'semua' ? '' : 'WHERE g.status = ?';
    const args = status === 'semua' ? [] : [status];
    const total = (await db.prepare(`SELECT COUNT(*) AS n FROM registrations g ${where}`).get(...args)).n;
    const items = await db
      .prepare(
        `SELECT g.id, g.nama, g.whatsapp, g.alamat, g.status, g.alasan_tolak, g.diproses_at, g.created_at,
                u.no_nasabah
         FROM registrations g LEFT JOIN users u ON u.id = g.user_id
         ${where} ORDER BY g.created_at ${status === 'menunggu' ? 'ASC' : 'DESC'}, g.id LIMIT ? OFFSET ?`
      )
      .all(...args, paging.limit, paging.offset);
    const menunggu = (await db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE status = 'menunggu'").get()).n;
    res.json({ success: true, data: { items, menunggu, pagination: pagination(paging, total) } });
  });

  const findPendaftaran = async (id) => {
    const g = await db.prepare('SELECT * FROM registrations WHERE id = ?').get(Number(id));
    if (!g) throw notFound('Pendaftaran tidak ditemukan');
    if (g.status !== 'menunggu') throw new HttpError(409, `Pendaftaran sudah ${g.status}`);
    return g;
  };

  // Jadikan nasabah: akun dibuat dengan sandi sementara yang dikirim lewat WhatsApp
  r.post(
    '/pendaftaran/:id/proses',
    wrap(async (req, res) => {
      const g = await findPendaftaran(req.params.id);
      const b = req.body || {};
      const password = tempPassword();
      const u = await createNasabah(db, {
        nama: g.nama,
        whatsapp: g.whatsapp,
        password,
        rt: optString(b, 'rt', { max: 3 }),
        rw: optString(b, 'rw', { max: 3 }) || '05',
        alamat: optString(b, 'alamat', { max: 255 }) || g.alamat,
      });
      const upd = await db
        .prepare(
          "UPDATE registrations SET status = 'diproses', user_id = ?, diproses_oleh = ?, diproses_at = ? WHERE id = ? AND status = 'menunggu'"
        )
        .run(u.id, req.user.id, nowIso(), g.id);
      if (!upd.changes) throw new HttpError(409, 'Pendaftaran sudah diproses');
      await kirimAman(
        u.whatsapp,
        `Halo ${u.nama}, pendaftaran Anda di Bank Sampah Sakura sudah disetujui.\nNomor nasabah: ${u.no_nasabah}\nKata sandi sementara: ${password}\nSilakan masuk lalu ganti kata sandi di menu Profil.`
      );
      res.json({
        success: true,
        message: `Nasabah terdaftar dengan nomor ${u.no_nasabah}`,
        data: { ...publicUser(u), password_sementara: password },
      });
    })
  );

  r.post('/pendaftaran/:id/tolak', async (req, res) => {
    const g = await findPendaftaran(req.params.id);
    const alasan = reqString(req.body || {}, 'alasan', { max: 255, label: 'Alasan' });
    await db.prepare(
      "UPDATE registrations SET status = 'ditolak', alasan_tolak = ?, diproses_oleh = ?, diproses_at = ? WHERE id = ? AND status = 'menunggu'"
    ).run(alasan, req.user.id, nowIso(), g.id);
    res.json({ success: true, message: 'Pendaftaran ditolak' });
  });

  return r;
};
