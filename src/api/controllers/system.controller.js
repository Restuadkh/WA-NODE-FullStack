const manager = require("../whatsapp/manager");

// Ringkasan proses + worker WhatsApp untuk monitoring (admin).
// Bentuk seragam untuk mode embedded & separated — lihat manager.stats().
function getWorkers(req, res) {
  res.json(manager.stats());
}

module.exports = { getWorkers };
