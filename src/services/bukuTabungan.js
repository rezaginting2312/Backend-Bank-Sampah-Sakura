// Versi standalone membawa font bawaan (AFM) di dalam paketnya, sehingga aman di hosting serverless yang tidak menyertakan file data pdfkit
const PDFDocument = require('pdfkit/js/pdfkit.standalone.js');
const { getSaldo } = require('./saldo');

const rupiah = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`;
const STATUS = { diajukan: 'Diajukan', disetujui: 'Disetujui', dicairkan: 'Dicairkan', ditolak: 'Ditolak' };

/** Susun mutasi (setoran = kredit, penarikan = debet) berurutan beserta saldo berjalan. */
async function buildLedger(db, userId) {
  const deposits = (await db
    .prepare(
      `SELECT d.id, d.tanggal, d.created_at, d.total_nilai,
              GROUP_CONCAT(w.nama || ' ' || i.berat_kg || ' kg', ', ') AS ket
       FROM deposits d
       JOIN deposit_items i ON i.deposit_id = d.id
       JOIN waste_types w ON w.id = i.waste_type_id
       WHERE d.user_id = ? GROUP BY d.id`
    )
    .all(userId))
    .map((d) => ({ tanggal: d.tanggal, at: d.created_at, ket: `Setoran: ${d.ket}`, kredit: d.total_nilai, debet: 0 }));

  const withdrawals = (await db
    .prepare("SELECT * FROM withdrawals WHERE user_id = ? AND status != 'ditolak'")
    .all(userId))
    .map((w) => ({
      tanggal: w.created_at.slice(0, 10),
      at: w.created_at,
      ket: `Penarikan (${w.metode}) - ${STATUS[w.status]}`,
      kredit: 0,
      debet: w.jumlah,
    }));

  const rows = [...deposits, ...withdrawals].sort((a, b) => (a.at < b.at ? -1 : 1));
  let saldo = 0;
  return rows.map((r) => ({ ...r, saldo: (saldo += r.kredit - r.debet) }));
}

/** Menulis buku tabungan PDF ke stream (mis. response Express). */
async function streamBukuTabungan(db, user, out) {
  // Ambil semua data dulu, baru mulai menulis ke stream (bila gagal, respons error masih bisa dikirim)
  const ledger = await buildLedger(db, user.id);
  const saldoAkhir = await getSaldo(db, user.id);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  doc.pipe(out);

  doc.fontSize(18).font('Helvetica-Bold').text('Bank Sampah Sakura', { align: 'center' });
  doc.fontSize(10).font('Helvetica').text('RW 05 Srengseng Sawah - Buku Tabungan', { align: 'center' });
  doc.moveDown();
  doc.fontSize(10)
    .text(`Nama           : ${user.nama}`)
    .text(`No. Nasabah : ${user.no_nasabah}`)
    .text(`RT/RW         : ${user.rt || '-'}/${user.rw}`)
    .text(`Dicetak        : ${new Date().toLocaleDateString('id-ID')}`);
  doc.moveDown();

  const cols = [40, 100, 300, 380, 460]; // tanggal, keterangan, kredit, debet, saldo
  const header = (y) => {
    doc.font('Helvetica-Bold').fontSize(9);
    ['Tanggal', 'Keterangan', 'Setoran', 'Penarikan', 'Saldo'].forEach((t, i) =>
      doc.text(t, cols[i], y, { width: (cols[i + 1] || 555) - cols[i] - 4 })
    );
    doc.moveTo(40, y + 14).lineTo(555, y + 14).stroke();
    doc.font('Helvetica');
    return y + 20;
  };

  let y = header(doc.y);
  for (const r of ledger) {
    const ketHeight = doc.heightOfString(r.ket, { width: 196, fontSize: 9 });
    if (y + ketHeight > 780) {
      doc.addPage();
      y = header(40);
    }
    doc.fontSize(9);
    doc.text(r.tanggal, cols[0], y, { width: 56 });
    doc.text(r.ket, cols[1], y, { width: 196 });
    doc.text(r.kredit ? rupiah(r.kredit) : '-', cols[2], y, { width: 76 });
    doc.text(r.debet ? rupiah(r.debet) : '-', cols[3], y, { width: 76 });
    doc.text(rupiah(r.saldo), cols[4], y, { width: 95 });
    y += Math.max(ketHeight, 12) + 6;
  }

  if (y + 40 > 780) {
    doc.addPage();
    y = 40;
  }
  doc.moveTo(40, y).lineTo(555, y).stroke();
  doc.font('Helvetica-Bold').fontSize(11).text(`Saldo saat ini: ${rupiah(saldoAkhir)}`, 40, y + 8);
  doc.end();
}

module.exports = { streamBukuTabungan, buildLedger };
