const jwt = require('jsonwebtoken');
const config = require('../config');
const { HttpError } = require('../utils');

function signToken(user, remember = false) {
  return jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, {
    expiresIn: remember ? '30d' : '1d',
  });
}

/** Wajib login. Memuat user dari DB agar akun nonaktif langsung ditolak. */
function authenticate(db) {
  const find = db.prepare('SELECT * FROM users WHERE id = ?');
  return (req, _res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return next(new HttpError(401, 'Silakan masuk terlebih dahulu'));
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      const user = find.get(payload.sub);
      if (!user || !user.aktif) throw new Error('invalid');
      req.user = user;
      return next();
    } catch {
      return next(new HttpError(401, 'Sesi tidak valid atau sudah berakhir, silakan masuk lagi'));
    }
  };
}

const requireRole = (role) => (req, _res, next) =>
  req.user && req.user.role === role
    ? next()
    : next(new HttpError(403, 'Anda tidak memiliki akses ke halaman ini'));

module.exports = { signToken, authenticate, requireRole };
