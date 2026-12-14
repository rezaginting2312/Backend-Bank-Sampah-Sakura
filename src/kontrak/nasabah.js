/** Kontrak frontend: halaman nasabah (/me...). Token nasabah. */
const bcrypt = require('bcryptjs');
const config = require('../config');
const { transaction } = require('../db');
const { minPenarikan } = require('../services/settings');
const { HttpError, bad, nowIso, todayWIB, asyncRouter } = require('../utils');
const {
  METODE_KE_DB, keCustomer, keWithdrawal, saldo, ambilSetoran, ambilSettings, wajibLogin,
} = require('./helpers');

const keProfil = (u) => {
  const { id, code, name, phone, rtRw, address, joinedAt, status } = keCustomer(u);
  return { id, code, name, phone, rtRw, address, joinedAt, status };
};

module.exports = (db) => {
  const r = asyncRouter();
  const nasabah = wajibLogin(db, ['nasabah']);

  const penarikanSaya = async (userId) =>
    (await db.prepare('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(userId)).map((w) =>
      keWithdrawal(w)
    );

  r.get('/me', nasabah, async (req, res) => res.json(keProfil(req.akun)));

  r.patch('/me', nasabah, async (req, res) => {
    const address = typeof (req.body || {}).address === 'string' ? req.body.address.trim() : '';
    if (address.length < 5) throw bad('Tulis alamat lengkap, minimal 5 huruf.', { address: 'Minimal 5 huruf' });
    if (address.length > 255) throw bad('Alamat terlalu panjang (maksimal 255 karakter).', { address: 'Maksimal 255 karakter' });
    await db.prepare('UPDATE users SET alamat = ?, updated_at = ? WHERE id = ?').run(address, nowIso(), req.akun.id);
    const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.akun.id);
    res.json({ profile: keProfil(u) });
  });

  r.post('/me/password', nasabah, async (req, res) => {
    const b = req.body || {};
    const lama = typeof b.currentPassword === 'string' ? b.currentPassword : '';
    const baru = typeof b.newPassword === 'string' ? b.newPassword : '';
    if (baru.length < 8 || baru.length > 72) throw bad('Kata sandi baru minimal 8 karakter.', { newPassword: 'Minimal 8 karakter' });
    if (!(await bcrypt.compare(lama, req.akun.password_hash))) {
      throw bad('Kata sandi lama tidak cocok.', { currentPassword: 'Kata sandi lama salah' });
    }
    const hash = await bcrypt.hash(baru, config.bcryptRounds);
    await db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), req.akun.id);
    res.json({ message: 'Kata sandi diperbarui.' });
  });

  r.get('/me/summary', nasabah, async (req, res) => {
    const id = req.akun.id;
    const setoran = await ambilSetoran(db, { where: 'd.user_id = ?', args: [id] });
    const penarikan = await penarikanSaya(id);
    const bulan = todayWIB().slice(0, 7);
    const perJenis = new Map();
    for (const d of setoran) {
      for (const it of d.items) {
        const row = perJenis.get(it.wasteTypeId) || { wasteTypeId: it.wasteTypeId, name: it.name, icon: it.icon, weightKg: 0, value: 0 };
        row.weightKg = Math.round((row.weightKg + it.weightKg) * 1000) / 1000;
        row.value += it.subtotal;
        perJenis.set(it.wasteTypeId, row);
      }
    }
    const jumlah = (list, k) => list.reduce((s, x) => s + x[k], 0);
    const kg = (list) => Math.round(jumlah(list, 'totalWeightKg') * 1000) / 1000;
    res.json({
      balance: await saldo(db, id),
      lastDeposit: setoran[0] || null,
      depositCount: setoran.length,
      firstDepositDate: setoran.length ? setoran[setoran.length - 1].date : null,
      totalWeightKg: kg(setoran),
      monthWeightKg: kg(setoran.filter((d) => d.date.startsWith(bulan))),
      totalValue: jumlah(setoran, 'totalValue'),
      totalWithdrawn: jumlah(penarikan.filter((w) => w.status === 'approved'), 'amount'),
      byType: [...perJenis.values()].sort((a, b) => b.weightKg - a.weightKg),
      recentDeposits: setoran.slice(0, 5),
      pendingWithdrawal: penarikan.find((w) => w.status === 'pending') || null,
      schedule: (await ambilSettings(db)).schedule,
    });
  });

  r.get('/me/deposits', nasabah, async (req, res) => {
    res.json(await ambilSetoran(db, { where: 'd.user_id = ?', args: [req.akun.id] }));
  });

  r.get('/me/withdrawals', nasabah, async (req, res) => {
    res.json({
      balance: await saldo(db, req.akun.id),
      minWithdrawal: await minPenarikan(db),
      withdrawals: await penarikanSaya(req.akun.id),
    });
  });

  // Aturan: 1 pengajuan pending saja, minimal sesuai pengaturan, tidak melebihi saldo. Saldo BELUM berkurang.
  r.post('/me/withdrawals', nasabah, async (req, res) => {
    const b = req.body || {};
    const amount = Number(b.amount);
    const metode = METODE_KE_DB[b.method];
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
    if (!Number.isInteger(amount) || amount <= 0) throw bad('Jumlah penarikan tidak valid.', { amount: 'Isi angka rupiah' });
    if (!metode) throw bad('Pilih metode pencairan: Tunai di lokasi atau Transfer ke e-wallet.', { method: 'Metode tidak valid' });
    const min = await minPenarikan(db);
    if (amount < min) throw bad(`Minimal penarikan Rp ${min.toLocaleString('id-ID')}.`, { amount: 'Di bawah minimal' });

    const row = await transaction(db, async (tx) => {
      const pending = await tx
        .prepare("SELECT id FROM withdrawals WHERE user_id = ? AND status = 'diajukan'")
        .get(req.akun.id);
      if (pending) throw new HttpError(409, 'Masih ada pengajuan yang menunggu. Tunggu sampai ditinjau pengurus.');
      if (amount > (await saldo(tx, req.akun.id))) {
        throw new HttpError(409, 'Jumlah melebihi saldo tabunganmu.', { amount: 'Melebihi saldo' });
      }
      const ins = await tx
        .prepare('INSERT INTO withdrawals (user_id, jumlah, metode, catatan, created_at) VALUES (?,?,?,?,?)')
        .run(req.akun.id, amount, metode, note || null, nowIso());
      return tx.prepare('SELECT * FROM withdrawals WHERE id = ?').get(ins.lastInsertRowid);
    });
    res.status(201).json({ withdrawal: keWithdrawal(row) });
  });

  return r;
};
