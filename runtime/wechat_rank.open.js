// WeChat open data context. No friend data crosses back into the main domain.
const surface = wx.getSharedCanvas();
const ctx = surface.getContext("2d");
let sequence = 0;

function render(message, rows = []) {
  const w = surface.width, h = surface.height;
  ctx.fillStyle = "#123749";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#87ead1";
  ctx.textAlign = "center";
  ctx.font = "bold 38px sans-serif";
  ctx.fillText(message, w / 2, 72);
  ctx.font = "28px sans-serif";
  rows.slice(0, 10).forEach((row, index) => {
    const y = 145 + index * 58;
    ctx.fillStyle = index < 3 ? "#ffe080" : "#ffffff";
    ctx.textAlign = "left";
    ctx.fillText((index + 1) + "    " + Array.from(row.name).slice(0, 10).join(""), 32, y);
    ctx.textAlign = "right";
    ctx.fillText(String(row.level), w - 32, y);
  });
  ctx.textAlign = "center";
  ctx.fillStyle = "#deeff7";
  ctx.fillText("轻触屏幕关闭", w / 2, h - 32);
}

wx.onMessage((message) => {
  if (!message || message.channel !== "minigame.rank") return;
  const id = ++sequence;
  if (!message.show) return ctx.clearRect(0, 0, surface.width, surface.height);
  render("正在读取好友榜");
  function fail() { if (id === sequence) render("好友榜暂不可用"); }
  try {
    wx.getFriendCloudStorage({
      keyList: [message.key],
      success(result) {
        if (id !== sequence) return;
        try {
          const rows = [];
          for (const user of result.data) {
            const item = (user.KVDataList || []).find((kv) => kv.key === message.key);
            const level = item && Number(item.value);
            if (Number.isSafeInteger(level) && level >= 0) rows.push({ name: String(user.nickname || "玩家"), level });
          }
          rows.sort((a, b) => b.level - a.level);
          render(rows.length ? message.title : "暂无好友成绩", rows);
        } catch (_) { fail(); }
      },
      fail,
    });
  } catch (_) { fail(); }
});
