const { transaction } = require('../db');
const { bad, notFound, HttpError, nowIso, todayWIB, isValidDate, round3 } = require('../utils');
const { getSaldo } = require('./saldo');

/**
 * Catat satu setoran (bisa beberapa jenis sampah sekaligus).
 * Harga per kg diambil dari master saat itu dan disimpan sebagai snapshot,
 * sehingga perubahan harga di kemudian hari tidak mengubah riwayat.
 */
async function createDeposit(db, { nasabahId, petugasId, tanggal, items }) {
  const tgl = tanggal || todayWIB();
  if (!isValidDate(tgl)) throw bad('Tanggal tidak valid', { tanggal: 'Format YYYY-MM-DD' });
  if (tgl > todayWIB()) throw bad('Tanggal tidak boleh di masa depan', { tanggal: 'Tanggal di masa depan' });

  if (!Array.isArray(items) || items.length === 0) {
    throw bad('Minimal satu jenis sampah harus diisi', { items: 'Minimal satu baris' });
  }
  if (items.length > 20) throw bad('Terlalu banyak baris dalam satu setoran', { items: 'Maksimal 20 baris' });

  const nasabah = await db
    .prepare("SELECT * FROM users WHERE id = ? AND role = 'nasabah'")
    .get(nasabahId);
  if (!nasabah) throw notFound('Nasabah tidak ditemukan');
  if (!nasabah.aktif) throw new HttpError(409, 'Nasabah ini sudah dinonaktifkan');

  const lines = [];
  for (const [i, it] of items.entries()) {
    const jenis = await db.prepare('SELECT * FROM waste_types WHERE id = ?').get(Number(it.jenis_id));
    if (!jenis || !jenis.aktif) {
      throw bad(`Jenis sampah pada baris ${i + 1} tidak valid`, { [`items[${i}].jenis_id`]: 'Jenis tidak valid' });
    }
    const berat = Number(it.berat_kg);
    if (!Number.isFinite(berat) || berat <= 0 || berat > 1000) {
      throw bad(`Berat pada baris ${i + 1} tidak valid`, { [`items[${i}].berat_kg`]: 'Isi 0,01 s/d 1000 kg' });
    }
    const beratR = round3(berat);
    lines.push({
      jenis,
      berat_kg: beratR,
      harga_per_kg: jenis.harga_per_kg,
      subtotal: Math.round(beratR * jenis.harga_per_kg),
    });
  }

  const totalBerat = round3(lines.reduce((s, l) => s + l.berat_kg, 0));
  const totalNilai = lines.reduce((s, l) => s + l.subtotal, 0);

  const depositId = await transaction(db, async (tx) => {
    const r = await tx
      .prepare(
        'INSERT INTO deposits (user_id, petugas_id, tanggal, total_berat, total_nilai, created_at) VALUES (?,?,?,?,?,?)'
      )
      .run(nasabahId, petugasId, tgl, totalBerat, totalNilai, nowIso());
    for (const l of lines) {
      await tx
        .prepare('INSERT INTO deposit_items (deposit_id, waste_type_id, berat_kg, harga_per_kg, subtotal) VALUES (?,?,?,?,?)')
        .run(r.lastInsertRowid, l.jenis.id, l.berat_kg, l.harga_per_kg, l.subtotal);
    }
    return Number(r.lastInsertRowid);
  });

  return { ...(await getDeposit(db, depositId)), saldo_baru: await getSaldo(db, nasabahId), nasabah };
}

async function getDeposit(db, id) {
  const d = await db
    .prepare(
      `SELECT d.*, u.nama AS nasabah_nama, u.no_nasabah, p.nama AS petugas_nama
       FROM deposits d JOIN users u ON u.id = d.user_id JOIN users p ON p.id = d.petugas_id
       WHERE d.id = ?`
    )
    .get(id);
  if (!d) return null;
  const items = await db
    .prepare(
      `SELECT i.id, i.waste_type_id AS jenis_id, w.nama AS jenis, i.berat_kg, i.harga_per_kg, i.subtotal
       FROM deposit_items i JOIN waste_types w ON w.id = i.waste_type_id
       WHERE i.deposit_id = ? ORDER BY i.id`
    )
    .all(id);
  return {
    id: d.id,
    tanggal: d.tanggal,
    nasabah: { id: d.user_id, nama: d.nasabah_nama, no_nasabah: d.no_nasabah },
    petugas: d.petugas_nama,
    total_berat_kg: d.total_berat,
    total_nilai: d.total_nilai,
    items: items.map((i) => ({ ...i })),
    dibuat: d.created_at,
  };
}

/** Batalkan setoran (salah input). Ditolak bila saldo nasabah jadi minus. */
async function voidDeposit(db, id) {
  return await transaction(db, async (tx) => {
    const d = await tx.prepare('SELECT * FROM deposits WHERE id = ?').get(id);
    if (!d) throw notFound('Setoran tidak ditemukan');
    if ((await getSaldo(tx, d.user_id)) - d.total_nilai < 0) {
      throw new HttpError(
        409,
        'Setoran tidak bisa dibatalkan karena saldo nasabah akan menjadi minus (sebagian sudah ditarik)'
      );
    }
    await tx.prepare('DELETE FROM deposit_items WHERE deposit_id = ?').run(id);
    await tx.prepare('DELETE FROM deposits WHERE id = ?').run(id);
    return d;
  });
}

module.exports = { createDeposit, getDeposit, voidDeposit };
