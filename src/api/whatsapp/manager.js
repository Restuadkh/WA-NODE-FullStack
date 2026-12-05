/**
 * Facade manager WhatsApp.
 *
 *   WA_ARCH=embedded  (default) -> instance Baileys hidup di proses ini (perilaku lama).
 *   WA_ARCH=separated            -> main mem-fork 1 proses worker per device.
 *
 * Modul ini menjaga API yang sama (`ensure/get/redial/remove/refreshDevice/restoreAll/stopAll`)
 * sehingga controller & middleware tidak perlu tahu mode yang dipakai.
 * Rincian: ROADMAP-WORKER.md.
 */
const config = require("../../config/config");

const impl =
  config.whatsapp.arch === "separated"
    ? require("./workerSupervisor")
    : require("./managerEmbedded");

module.exports = { arch: config.whatsapp.arch, ...impl };
