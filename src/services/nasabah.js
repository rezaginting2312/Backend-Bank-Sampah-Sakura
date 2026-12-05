const bcrypt = require('bcryptjs');
const config = require('../config');
const { transaction } = require('../db');
const { HttpError, nowIso } = require('../utils');

/** Nomor nasabah berurutan: NS-0001, NS-0002, ... */
async function nextNoNasabah(db) {
  const row = await db
    .prepare("SELECT no_nasabah FROM users WHERE role = 'nasabah' AND no_nasabah IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get();
  const last = row ? parseInt(row.no_nasabah.replace(/\D/g, ''), 10) : 0;
  return `NS-${String(last + 1).padStart(4, '0')}`;
}

async function createNasabah(db, { nama, whatsapp, password, rt, rw, alamat }) {
  const exists = await db.prepare('SELECT id FROM users WHERE whatsapp = ?').get(whatsapp);
  if (exists) {
    throw new HttpError(409, 'Nomor WhatsApp sudah terdaftar', { whatsapp: 'Nomor sudah terdaftar' });
  }
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  const now = nowIso();
  return await transaction(db, async (tx) => {
    const no = await nextNoNasabah(tx);
    const r = await tx
      .prepare(
        `INSERT INTO users (role, no_nasabah, nama, whatsapp, password_hash, rt, rw, alamat, created_at, updated_at)
         VALUES ('nasabah', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(no, nama, whatsapp, hash, rt || null, rw || '05', alamat || null, now, now);
    return await tx.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
  });
}

/** Bentuk user yang aman dikirim ke klien (tanpa password_hash). */
function publicUser(u) {
  return {
    id: u.id,
    role: u.role,
    no_nasabah: u.no_nasabah,
    nama: u.nama,
    whatsapp: u.whatsapp,
    rt: u.rt,
    rw: u.rw,
    alamat: u.alamat,
  };
}

/** Kata sandi sementara 10 karakter (tanpa karakter yang mudah tertukar). */
function tempPassword() {
  const chars = 'abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY346789';
  let out = '';
  const bytes = require('crypto').randomBytes(10);
  for (const b of bytes) out += chars[b % chars.length];
  return out;
}

module.exports = { createNasabah, publicUser, tempPassword, nextNoNasabah };
