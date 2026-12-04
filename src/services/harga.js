/** Kelompok jenis sampah (mengikuti desain: filter & kartu harga). Urutan = urutan tampil. */
const KATEGORI = ['Plastik', 'Kertas & kardus', 'Kaca', 'Logam & kaleng', 'Lainnya'];

/** Bentuk data harga untuk halaman "Harga sampah" (tren naik/turun/tetap). */
function formatJenis(w) {
  const sebelumnya = w.harga_sebelumnya;
  const selisih = sebelumnya == null ? 0 : w.harga_per_kg - sebelumnya;
  return {
    id: w.id,
    nama: w.nama,
    kategori: w.kategori,
    harga_per_kg: w.harga_per_kg,
    harga_sebelumnya: sebelumnya,
    selisih,
    tren: selisih > 0 ? 'naik' : selisih < 0 ? 'turun' : 'tetap',
    contoh: w.contoh,
    syarat: w.syarat,
    aktif: !!w.aktif,
    diperbarui: w.harga_diubah_at || w.updated_at,
  };
}

async function listJenis(db, { termasukNonaktif = false, kategori = null } = {}) {
  const where = [];
  const args = [];
  if (!termasukNonaktif) where.push('aktif = 1');
  if (kategori) {
    where.push('kategori = ?');
    args.push(kategori);
  }
  const rows = await db
    .prepare(`SELECT * FROM waste_types ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY urutan, id`)
    .all(...args);
  return rows.map(formatJenis);
}

/** Keterangan per kategori (kolom "Contoh" dan "Syarat" di tabel Rincian) yang diisi pengurus. */
async function getKategoriInfo(db) {
  const info = {};
  for (const r of await db.prepare('SELECT nama, contoh, syarat, harga_tampil FROM waste_categories').all()) {
    info[r.nama] = { contoh: r.contoh, syarat: r.syarat, harga_tampil: r.harga_tampil };
  }
  return info;
}

/**
 * Kelompokkan hasil listJenis per kategori (kategori kosong dilewati).
 * Tiap kelompok membawa rentang harga, tren (untuk lencana "Naik/Tetap/Turun"),
 * serta contoh & syarat. Contoh otomatis diambil dari 4 nama jenis pertama bila belum diisi pengurus.
 */
function groupKategori(jenis, info = {}) {
  return KATEGORI.map((nama) => {
    const items = jenis.filter((j) => j.kategori === nama);
    if (!items.length) return null;
    const harga = items.map((j) => j.harga_per_kg);
    const berubah = items.filter((j) => j.selisih !== 0);
    const selisih = berubah.length ? Math.round(berubah.reduce((s, j) => s + j.selisih, 0) / berubah.length) : 0;
    return {
      nama,
      jumlah_jenis: items.length,
      harga_min: Math.min(...harga),
      harga_maks: Math.max(...harga),
      // Teks harga untuk kartu kategori: isian pengurus, atau rentang otomatis
      harga_tampil:
        (info[nama] && info[nama].harga_tampil) ||
        (Math.min(...harga) === Math.max(...harga)
          ? `Rp ${Math.min(...harga).toLocaleString('id-ID')}/kg`
          : `Rp ${Math.min(...harga).toLocaleString('id-ID')} – ${Math.max(...harga).toLocaleString('id-ID')}/kg`),
      // Rata-rata perubahan harga dari jenis yang harganya berubah
      selisih_rata_rata: selisih,
      tren: selisih > 0 ? 'naik' : selisih < 0 ? 'turun' : 'tetap',
      jumlah_naik: items.filter((j) => j.tren === 'naik').length,
      jumlah_turun: items.filter((j) => j.tren === 'turun').length,
      contoh: (info[nama] && info[nama].contoh) || items.slice(0, 4).map((j) => j.nama).join(', '),
      syarat: (info[nama] && info[nama].syarat) || null,
      jenis: items,
    };
  }).filter(Boolean);
}

module.exports = { KATEGORI, formatJenis, listJenis, groupKategori, getKategoriInfo };
