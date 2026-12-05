/**
 * Lapisan kontrak frontend SakuraCycle.
 * Menjawab 30 endpoint persis seperti README frontend, memakai database & service milik Reza.
 * Dipasang di /api SEBELUM route Reza; endpoint lama Reza (/api/nasabah, /api/pengurus, ...) tetap jalan.
 */
const { asyncRouter } = require('../utils');

module.exports = (db) => {
  const r = asyncRouter();
  r.use(require('./publik')(db));
  r.use(require('./nasabah')(db));
  r.use(require('./pengurus')(db));
  r.use(require('./admin')(db));
  return r;
};
