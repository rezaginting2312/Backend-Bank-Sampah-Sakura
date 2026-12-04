/**
 * Saldo = total nilai setoran - total penarikan yang tidak ditolak.
 * Penarikan berstatus diajukan/disetujui/dicairkan langsung mengurangi saldo
 * (dana "dipesan"), dan dikembalikan bila penarikan ditolak.
 */
async function getSaldo(db, userId) {
  const masuk = (await db
    .prepare('SELECT COALESCE(SUM(total_nilai),0) AS s FROM deposits WHERE user_id = ?')
    .get(userId)).s;
  const keluar = (await db
    .prepare("SELECT COALESCE(SUM(jumlah),0) AS s FROM withdrawals WHERE user_id = ? AND status != 'ditolak'")
    .get(userId)).s;
  return masuk - keluar;
}

async function getStatistik(db, userId, monthStart, monthEnd) {
  const total = await db
    .prepare(
      'SELECT COUNT(*) AS jumlah, COALESCE(SUM(total_berat),0) AS berat, COALESCE(SUM(total_nilai),0) AS nilai FROM deposits WHERE user_id = ?'
    )
    .get(userId);
  const bulanIni = await db
    .prepare('SELECT COUNT(*) AS jumlah FROM deposits WHERE user_id = ? AND tanggal >= ? AND tanggal < ?')
    .get(userId, monthStart, monthEnd);
  return {
    jumlah_setoran: total.jumlah,
    total_berat_kg: Math.round(total.berat * 1000) / 1000,
    total_nilai: total.nilai,
    setoran_bulan_ini: bulanIni.jumlah,
  };
}

module.exports = { getSaldo, getStatistik };
