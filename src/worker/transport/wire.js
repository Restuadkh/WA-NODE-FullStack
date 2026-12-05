"use strict";

/**
 * Codec JSON-friendly untuk Buffer/Long. Dipakai transport JARINGAN (ws) yang tidak
 * punya advanced serialization V8. Transport IPC memakai `serialization: "advanced"`
 * sehingga Buffer/Long lolos apa adanya dan tidak memerlukan codec ini.
 *
 * Praktis hanya Buffer yang perlu penanda khusus; Long sudah dinormalkan `sanitize()`
 * menjadi Number sebelum sampai sini.
 */
const BUFFER_TAG = "__wa_buf__";

function encode(value) {
  if (value === null || value === undefined) return value;
  if (Buffer.isBuffer(value)) return { [BUFFER_TAG]: value.toString("base64") };
  if (value instanceof Uint8Array) return { [BUFFER_TAG]: Buffer.from(value).toString("base64") };
  if (value instanceof Date) return value.toISOString();
  if (typeof value.toNumber === "function" && typeof value.low === "number" && typeof value.high === "number") {
    return value.toNumber();
  }
  if (Array.isArray(value)) return value.map(encode);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) out[key] = encode(value[key]);
    return out;
  }
  return value;
}

function decode(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(decode);
  if (typeof value === "object") {
    if (typeof value[BUFFER_TAG] === "string") return Buffer.from(value[BUFFER_TAG], "base64");
    const out = {};
    for (const key of Object.keys(value)) out[key] = decode(value[key]);
    return out;
  }
  return value;
}

module.exports = { encode, decode, BUFFER_TAG };
