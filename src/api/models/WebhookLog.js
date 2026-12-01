const { DataTypes } = require("sequelize");
const sequelize = require("../../config/database");
const { orderedUuid } = require("./orderedId");

// Log pengiriman webhook keluar per device. Disimpan untuk audit/debug.
const WebhookLog = sequelize.define(
  "WebhookLog",
  {
    id: { type: DataTypes.UUID, defaultValue: orderedUuid, primaryKey: true },
    device_id: { type: DataTypes.UUID, allowNull: false },
    event: { type: DataTypes.STRING(50), allowNull: false },
    url: { type: DataTypes.STRING(500), allowNull: false },
    request_id: { type: DataTypes.STRING(64), allowNull: true },
    success: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status_code: { type: DataTypes.INTEGER, allowNull: true },
    duration_ms: { type: DataTypes.INTEGER, allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    // Payload/response dipotong agar tidak membebani DB.
    payload: { type: DataTypes.TEXT, allowNull: true },
    response_body: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    indexes: [
      { fields: ["device_id", "created_at"] },
      { fields: ["device_id", "success", "created_at"] },
    ],
  },
);

module.exports = WebhookLog;
