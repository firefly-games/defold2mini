// Deploy separately as a WeChat cloud function. Deny all direct client access to both collections.
const cloud = require("wx-server-sdk");
const { serve } = require("./service");
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event) => {
  const { APPID, OPENID } = cloud.getWXContext();
  if (!APPID || APPID !== process.env.MINIGAME_APP_ID || !OPENID) return { ok: false };
  return serve(cloud.database(), APPID, OPENID, event);
};
