// Identity always comes from the cloud function context, never from event fields.
exports.serve = async function serve(db, appId, openId, event) {
  const owner = appId + "_" + openId;
  if (!event || !appId || !openId) return { ok: false };
  if (event.action === "payment.verify") {
    if (typeof event.orderId !== "string" || !/^[\w-]{1,64}$/.test(event.orderId)) return { ok: false };
    // Only the merchant's trusted settlement worker may write these records.
    const orders = db.collection("minigame_orders");
    const { data } = await orders.where({ _id: event.orderId, appId, openId, status: "fulfilled" }).limit(1).get();
    return { ok: true, fulfilled: data.length === 1 };
  }

  const saves = db.collection("minigame_saves");
  async function read() {
    const { data } = await saves.where({ _id: owner }).limit(1).get();
    return data[0] || { version: 0, code: "" };
  }
  if (event.action === "cloud.read") {
    const { version, code } = await read();
    return { ok: true, version, code };
  }
  const { code, version } = event;
  if (event.action !== "cloud.save" || !Number.isSafeInteger(version) || version < 0 ||
      version >= Number.MAX_SAFE_INTEGER || typeof code !== "string" || code.length > 98304 ||
      !/^[\w.-]+$/.test(code)) return { ok: false };
  const data = { code, version: version + 1 };
  if (!version) {
    // Unique _id serializes concurrent first writes. Never replace the winner.
    try { await saves.add({ data: { _id: owner, ...data } }); }
    catch (error) {
      const current = await read();
      if (!current.version) throw error;
      return { ok: true, version: current.version, conflict: true };
    }
  } else {
    const result = await saves.where({ _id: owner, version }).update({ data });
    if (result.stats.updated !== 1) return { ok: true, version: (await read()).version, conflict: true };
  }
  return { ok: true, version: data.version };
};
