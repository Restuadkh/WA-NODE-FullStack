const jwt = require("jsonwebtoken");
const config = require("../../config/config");
const { User } = require("../models");

// Algoritma dikunci agar token tidak bisa dipalsukan dengan algoritma lain
const JWT_ALGORITHMS = ["HS256"];

// Login dashboard: header "Authorization: Bearer <jwt>"
async function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    return res.status(401).json({ error: true, message: "Token tidak ditemukan" });
  }

  let payload;
  try {
    payload = jwt.verify(header.slice(7), config.jwt.secret, { algorithms: JWT_ALGORITHMS });
  } catch {
    return res.status(401).json({ error: true, message: "Token tidak valid atau kedaluwarsa" });
  }

  // JWT stateless tetap valid setelah akun dihapus (atau dipakai di DB/lingkungan lain dengan
  // JWT_SECRET yang sama). Tanpa pengecekan ini, req.user.id bisa menunjuk ke user yang
  // tidak ada dan INSERT pesan menyebabkan FK error messages.sent_by_user_id -> users.id.
  // Ambil juga role terbaru agar perubahan role langsung berlaku tanpa login ulang.
  try {
    const user = payload?.id
      ? await User.findByPk(payload.id, { attributes: ["id", "name", "email", "role"] })
      : null;
    if (!user) {
      return res.status(401).json({ error: true, message: "Akun tidak ditemukan atau sudah dihapus" });
    }
    req.user = { ...payload, id: user.id, name: user.name, email: user.email, role: user.role };
    return next();
  } catch (err) {
    return next(err);
  }
}

const requireRole =
  (...roles) =>
  (req, res, next) =>
    roles.includes(req.user?.role)
      ? next()
      : res.status(403).json({ error: true, message: "Anda tidak punya akses untuk aksi ini" });

module.exports = { authMiddleware, requireRole, JWT_ALGORITHMS };
