/** Kontrak frontend: halaman pengurus (admin juga boleh membaca). */
const { createDeposit } = require('../services/setoran');
const { kirimAman } = require('../services/notifier');
const { HttpError, bad, notFound, nowIso, todayWIB, asyncRouter } = require('../utils');
const {
  SQL_SALDO, keCustomer, keWithdrawal, saldo, ambilSetoran, wajibLogin, statusNasabah,
} = require('./helpers');

const rupiah = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`;
const STATUS_NASABAH = ['pending', 'active', 'rejected'];

module.exports = (db) => {
  const r = asyncRouter();
  const staf = wajibLogin(db, ['pengurus', 'admin']);

  async function daftarPenarikan(status) {
    const where = status === 'pending' ? "WHERE w.status = 'diajukan'"
      : status === 'approved' ? "WHERE w.status IN ('disetujui','dicairkan')"
        : status === 'rejected' ? "WHERE w.status = 'ditolak'" : '';
    const rows = await db
      .prepare(
        `SELECT w.*, u.nama, u.no_nasabah, ${SQL_SALDO} AS saldo_nasabah
         FROM withdrawals w JOIN users u ON u.id = w.user_id ${where}
         ORDER BY w.created_at DESC, w.id DESC`
      )
      .all();
    return rows.map((w) =>
      keWithdrawal(w, { id: w.user_id, name: w.nama, code: w.no_nasabah || null, balance: Number(w.saldo_nasabah) })
    );
  }

  r.get('/dashboard/pengurus', staf, async (_req, res) => {
    const hari = todayWIB();
    const awalBulan = `${hari.slice(0, 7)}-01`;
    const today = await db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(total_berat),0) AS kg FROM deposits WHERE tanggal = ?')
      .get(hari);
    const month = await db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(total_berat),0) AS kg, COALESCE(SUM(total_nilai),0) AS rp FROM deposits WHERE tanggal >= ? AND tanggal <= ?')
      .get(awalBulan, hari);
    const kg = (x) => Math.round(x * 1000) / 1000;
    res.json({
      today: { count: today.n, weightKg: kg(today.kg) },
      month: { count: month.n, weightKg: kg(month.kg), value: month.rp },
      pendingWithdrawals: await daftarPenarikan('pending'),
      recentDeposits: await ambilSetoran(db, { limit: 5 }),
    });
  });

  // GET /customers?status=active|pending|rejected
  r.get('/customers', staf, async (req, res) => {
    const status = req.query.status ? String(req.query.status) : '';
    if (status && !STATUS_NASABAH.includes(status)) throw bad('Status tidak valid.', { status: STATUS_NASABAH.join(', ') });
    const rows = await db
      .prepare(`SELECT u.*, ${SQL_SALDO} AS saldo_nasabah FROM users u WHERE u.role = 'nasabah' ORDER BY u.nama COLLATE NOCASE`)
      .all();
    const list = rows.map((u) => keCustomer(u, Number(u.saldo_nasabah)));
    res.json(status ? list.filter((c) => c.status === status) : list);
  });

  r.get('/deposits', staf, async (req, res) => {
    const limit = req.query.limit ? Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 0)) : undefined;
    res.json(await ambilSetoran(db, { limit }));
  });

  // POST /deposits { customerId, date, items: [{ wasteTypeId, weightKg }] }
  r.post('/deposits', wajibLogin(db, ['pengurus']), async (req, res) => {
    const b = req.body || {};
    const nasabah = await db.prepare("SELECT * FROM users WHERE id = ? AND role = 'nasabah'").get(Number(b.customerId));
    if (!nasabah || statusNasabah(nasabah) !== 'active' || !nasabah.aktif) {
      throw bad('Nasabah tidak ditemukan atau belum aktif.', { customerId: 'Pilih nasabah aktif' });
    }
    if (!Array.isArray(b.items)) throw bad('Minimal satu jenis sampah harus diisi.', { items: 'Minimal satu baris' });
    // Pakai logika setoran Reza: harga aktif disimpan sebagai snapshot per item
    const hasil = await createDeposit(db, {
      nasabahId: nasabah.id,
      petugasId: req.akun.id,
      tanggal: b.date,
      items: b.items.map((it) => ({ jenis_id: Number(it.wasteTypeId), berat_kg: Number(it.weightKg) })),
    });
    const [deposit] = await ambilSetoran(db, { where: 'd.id = ?', args: [hasil.id] });
    const balance = await saldo(db, nasabah.id);
    if (nasabah.notif_setoran) {
      await kirimAman(
        nasabah.whatsapp,
        `Setoran sampah ${deposit.date} tercatat: ${deposit.totalWeightKg} kg senilai ${rupiah(deposit.totalValue)}. Saldo kamu ${rupiah(balance)}.`
      );
    }
    res.status(201).json({ deposit, balance });
  });

  r.get('/withdrawals', staf, async (req, res) => {
    const status = req.query.status ? String(req.query.status) : '';
    if (status && !['pending', 'approved', 'rejected'].includes(status)) throw bad('Status tidak valid.');
    res.json(await daftarPenarikan(status));
  });

  // PATCH /withdrawals/:id { status: 'approved'|'rejected', note }. Saldo berkurang saat disetujui.
  r.patch('/withdrawals/:id', staf, async (req, res) => {
    const b = req.body || {};
    if (!['approved', 'rejected'].includes(b.status)) throw bad('Status harus approved atau rejected.');
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
    const w = await db
      .prepare('SELECT w.*, u.nama, u.whatsapp, u.notif_penarikan FROM withdrawals w JOIN users u ON u.id = w.user_id WHERE w.id = ?')
      .get(Number(req.params.id));
    if (!w) throw notFound('Pengajuan tidak ditemukan.');
    if (w.status !== 'diajukan') throw new HttpError(409, 'Pengajuan ini sudah ditinjau sebelumnya.');
    if (b.status === 'approved' && (await saldo(db, w.user_id)) < w.jumlah) {
      throw new HttpError(409, `Saldo ${w.nama} tidak cukup untuk penarikan ini.`);
    }
    const now = nowIso();
    const baru = b.status === 'approved' ? 'disetujui' : 'ditolak';
    const alasan = baru === 'ditolak' ? note || 'Ditolak pengurus' : null;
    const pemroses = req.akun.role === 'admin' ? null : req.akun.id;
    const upd = await db
      .prepare(
        `UPDATE withdrawals SET status = ?, alasan_tolak = ?, catatan_tinjau = ?, diproses_oleh = ?, diproses_at = ?,
           disetujui_at = ? WHERE id = ? AND status = 'diajukan'`
      )
      .run(baru, alasan, note || null, pemroses, now, baru === 'disetujui' ? now : null, w.id);
    if (!upd.changes) throw new HttpError(409, 'Pengajuan ini sudah ditinjau sebelumnya.');

    if (w.notif_penarikan) {
      await kirimAman(
        w.whatsapp,
        baru === 'disetujui'
          ? `Pengajuan penarikan ${rupiah(w.jumlah)} disetujui pengurus Bank Sampah Sakura.`
          : `Pengajuan penarikan ${rupiah(w.jumlah)} ditolak: ${alasan}.`
      );
    }
    const row = await db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(w.id);
    const c = await db.prepare('SELECT id, nama, no_nasabah FROM users WHERE id = ?').get(w.user_id);
    res.json({
      withdrawal: keWithdrawal(row, { id: c.id, name: c.nama, code: c.no_nasabah || null, balance: await saldo(db, c.id) }),
    });
  });

  return r;
};
