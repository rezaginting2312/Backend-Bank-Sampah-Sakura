/** Penerjemah data backend Reza <-> bentuk data yang dipakai frontend SakuraCycle (lihat README frontend). */
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { HttpError, bad, normalizePhone } = require('../utils');
const { getSettings } = require('../services/settings');

const IKON_KATEGORI = { Plastik: 'bottle', 'Kertas & kardus': 'paper', 'Logam & kaleng': 'can', Kaca: 'jar' };
const JABATAN = ['Ketua', 'Wakil ketua', 'Sekretaris', 'Bendahara', 'Petugas timbang'];
const JUMLAH_RT = 13;

const METODE_KE_FRONTEND = { tunai: 'Tunai di lokasi', ewallet: 'Transfer ke e-wallet', transfer: 'Transfer ke e-wallet' };
const METODE_KE_DB = { 'Tunai di lokasi': 'tunai', 'Transfer ke e-wallet': 'ewallet' };
const STATUS_TARIK = { diajukan: 'pending', disetujui: 'approved', dicairkan: 'approved', ditolak: 'rejected' };

/** 6281234 -> 081234 (frontend memakai format 08xx). */
const nomorLokal = (p) => (typeof p === 'string' && p.startsWith('62') ? `0${p.slice(2)}` : p || '');

/** ISO timestamp -> YYYY-MM-DD menurut WIB. */
const tanggalWIB = (iso) => (iso ? new Date(Date.parse(iso) + 7 * 3600 * 1000).toISOString().slice(0, 10) : null);

const dua = (v) => String(v).padStart(2, '0');

/** "RT 03 / RW 05" -> { rt: '03', rw: '05' }. RT wajib 01-13 (13 RT di RW 05). */
function bacaRtRw(teks) {
  const s = typeof teks === 'string' ? teks : '';
  const rt = /RT\s*\.?\s*0*(\d{1,2})/i.exec(s);
  const rw = /RW\s*\.?\s*0*(\d{1,2})/i.exec(s);
  const n = rt ? Number(rt[1]) : 0;
  if (!n || n > JUMLAH_RT) {
    throw bad(`Pilih RT 01 sampai RT ${dua(JUMLAH_RT)}.`, { rtRw: `Pilih RT 01 sampai RT ${dua(JUMLAH_RT)}` });
  }
  return { rt: dua(n), rw: rw ? dua(Number(rw[1])) : '05' };
}

const teksRtRw = (u) => (u.rt ? `RT ${dua(u.rt)} / RW ${dua(u.rw || '05')}` : `RW ${dua(u.rw || '05')}`);
const statusNasabah = (u) => u.status_daftar || (u.aktif ? 'active' : 'inactive');

function keCustomer(u, balance = 0) {
  return {
    id: u.id,
    code: u.no_nasabah || null,
    name: u.nama,
    phone: nomorLokal(u.whatsapp),
    rtRw: teksRtRw(u),
    address: u.alamat || '',
    status: statusNasabah(u),
    joinedAt: u.bergabung_at || tanggalWIB(u.created_at),
    balance,
  };
}

const keOfficer = (u) => ({
  id: u.id,
  name: u.nama,
  phone: nomorLokal(u.whatsapp),
  position: u.jabatan || 'Petugas timbang',
  status: u.aktif ? 'active' : 'inactive',
});

/** User untuk sesi login (ditampilkan di header dashboard). */
function keSessionUser(akun) {
  if (akun.role === 'admin') {
    return { id: akun.id, name: akun.nama, role: 'admin', detail: 'Administrator', status: 'active' };
  }
  if (akun.role === 'pengurus') {
    return { id: akun.id, name: akun.nama, role: 'pengurus', detail: akun.jabatan || 'Petugas timbang', status: 'active' };
  }
  const detail = [akun.no_nasabah, akun.rt ? `RT ${dua(akun.rt)}` : null].filter(Boolean).join(', ');
  return { id: akun.id, name: akun.nama, role: 'nasabah', detail, status: statusNasabah(akun) };
}

function keWasteType(w, infoKategori = {}) {
  const info = infoKategori[w.kategori] || {};
  return {
    id: String(w.id), // string, karena <select> di frontend membandingkan nilai sebagai teks
    name: w.nama,
    icon: IKON_KATEGORI[w.kategori],
    category: w.kategori,
    pricePerKg: w.harga_per_kg,
    examples: w.contoh || info.contoh || '',
    requirement: w.syarat || info.syarat || '',
  };
}

function keWithdrawal(w, customer) {
  const status = STATUS_TARIK[w.status] || 'pending';
  const out = {
    id: w.id,
    customerId: w.user_id,
    amount: w.jumlah,
    method: METODE_KE_FRONTEND[w.metode] || w.metode,
    note: (status !== 'pending' && (w.catatan_tinjau || w.alasan_tolak)) || w.catatan || '',
    status,
    createdAt: tanggalWIB(w.created_at),
  };
  const ditinjau = w.disetujui_at || w.diproses_at;
  if (status !== 'pending' && ditinjau) out.reviewedAt = tanggalWIB(ditinjau);
  if (customer) out.customer = customer;
  return out;
}

// ---------------------------------------------------------------------------
// Saldo versi frontend: setoran - penarikan yang SUDAH disetujui.
// (Saldo versi Reza di services/saldo.js juga mengurangi pengajuan yang masih menunggu.)
// ---------------------------------------------------------------------------
const SQL_SALDO = `
  COALESCE((SELECT SUM(total_nilai) FROM deposits d WHERE d.user_id = u.id), 0)
  - COALESCE((SELECT SUM(jumlah) FROM withdrawals w WHERE w.user_id = u.id AND w.status IN ('disetujui','dicairkan')), 0)`;

async function saldo(db, userId) {
  const r = await db.prepare(`SELECT ${SQL_SALDO} AS s FROM users u WHERE u.id = ?`).get(userId);
  return r ? Number(r.s) : 0;
}

/** Ambil setoran lengkap dengan item-itemnya, terbaru dulu. */
async function ambilSetoran(db, { where = '', args = [], limit } = {}) {
  const rows = await db
    .prepare(
      `SELECT d.id, d.tanggal, d.user_id, d.total_berat, d.total_nilai, u.nama, u.no_nasabah, p.nama AS petugas
       FROM deposits d JOIN users u ON u.id = d.user_id LEFT JOIN users p ON p.id = d.petugas_id
       ${where ? `WHERE ${where}` : ''} ORDER BY d.tanggal DESC, d.id DESC ${limit ? 'LIMIT ?' : ''}`
    )
    .all(...args, ...(limit ? [limit] : []));
  if (!rows.length) return [];
  const items = await db
    .prepare(
      `SELECT i.deposit_id, i.waste_type_id, w.nama, w.kategori, i.berat_kg, i.harga_per_kg, i.subtotal
       FROM deposit_items i JOIN waste_types w ON w.id = i.waste_type_id
       WHERE i.deposit_id IN (${rows.map(() => '?').join(',')}) ORDER BY i.id`
    )
    .all(...rows.map((r) => r.id));
  const perSetoran = new Map();
  for (const i of items) {
    const list = perSetoran.get(i.deposit_id) || [];
    list.push({
      wasteTypeId: String(i.waste_type_id),
      name: i.nama,
      icon: IKON_KATEGORI[i.kategori],
      weightKg: i.berat_kg,
      pricePerKg: i.harga_per_kg,
      subtotal: i.subtotal,
    });
    perSetoran.set(i.deposit_id, list);
  }
  return rows.map((d) => ({
    id: d.id,
    date: d.tanggal,
    customerId: d.user_id,
    customer: { id: d.user_id, name: d.nama, code: d.no_nasabah || null },
    officerName: d.petugas || 'Pengurus',
    items: perSetoran.get(d.id) || [],
    totalWeightKg: d.total_berat,
    totalValue: d.total_nilai,
    status: 'recorded',
  }));
}

function jamTampil(s) {
  if (s.jam_buka && s.jam_tutup) return `${s.jam_buka} - ${s.jam_tutup}`;
  return s.jam_buka || s.jam_tutup || '';
}

async function ambilSettings(db) {
  const s = await getSettings(db);
  const wa = normalizePhone(s.whatsapp_kontak || '');
  return {
    schedule: { day: s.jadwal_hari, time: jamTampil(s), place: s.tempat },
    minWithdrawal: parseInt(s.min_penarikan, 10) || 0,
    pricingUpdatedAt: s.harga_diubah || null,
    profile: {
      region: s.wilayah || 'RW 05 Srengseng Sawah',
      address: s.alamat || '',
      whatsapp: wa ? nomorLokal(wa) : s.whatsapp_kontak || '',
      email: s.email || '',
      instagram: (s.instagram || '').replace(/^@/, ''),
      mapEmbed: s.map_embed || '',
    },
  };
}

// ---------------------------------------------------------------------------
// Token & hak akses
// ---------------------------------------------------------------------------
/** Token pengguna (nasabah/pengurus) sama formatnya dengan token Reza, jadi endpoint lama Reza ikut bisa dipakai.
 *  Token admin memakai sub "adm:<id>" supaya tidak pernah tertukar dengan id di tabel users. */
function buatToken(akun) {
  const sub = akun.role === 'admin' ? `adm:${akun.id}` : akun.id;
  return jwt.sign({ sub, role: akun.role }, config.jwtSecret, { expiresIn: '7d' });
}

function wajibLogin(db, peranBoleh) {
  return async (req, _res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return next(new HttpError(401, 'Silakan masuk terlebih dahulu.'));
    let akun = null;
    try {
      const p = jwt.verify(token, config.jwtSecret);
      if (p.role === 'admin') {
        const id = String(p.sub).startsWith('adm:') ? Number(String(p.sub).slice(4)) : 0;
        const a = id ? await db.prepare('SELECT * FROM admins WHERE id = ?').get(id) : null;
        if (a && a.aktif) akun = { ...a, role: 'admin' };
      } else {
        const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(p.sub);
        const sah = u && u.aktif && u.role === p.role && (u.role !== 'nasabah' || statusNasabah(u) === 'active');
        if (sah) akun = u;
      }
    } catch {
      akun = null;
    }
    if (!akun) return next(new HttpError(401, 'Sesi berakhir, silakan masuk lagi.'));
    if (!peranBoleh.includes(akun.role)) return next(new HttpError(403, 'Kamu tidak punya akses ke halaman ini.'));
    req.akun = akun;
    return next();
  };
}

// Hash palsu agar waktu respons login sama walau akun tidak ada
const HASH_PALSU = bcrypt.hashSync('bukan-sandi-siapa-pun', config.bcryptRounds);

module.exports = {
  IKON_KATEGORI, JABATAN, JUMLAH_RT, METODE_KE_DB, STATUS_TARIK,
  nomorLokal, tanggalWIB, bacaRtRw, statusNasabah,
  keCustomer, keOfficer, keSessionUser, keWasteType, keWithdrawal,
  SQL_SALDO, saldo, ambilSetoran, ambilSettings,
  buatToken, wajibLogin, HASH_PALSU,
};
