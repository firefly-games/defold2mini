const { createProbe } = require("./probe.js");
const build = "__BUILD__";
const canvas = wx.createCanvas();
const ctx = canvas.getContext("2d");
const legacy = () => wx.getSystemInfoSync();
const win = wx.getWindowInfo ? wx.getWindowInfo() : legacy();
const device = wx.getDeviceInfo ? wx.getDeviceInfo() : legacy();
const app = wx.getAppBaseInfo ? wx.getAppBaseInfo() : legacy();
const width = win.windowWidth, height = win.windowHeight;
const ratio = Math.min(3, win.pixelRatio || 1);
canvas.width = Math.round(width * ratio);
canvas.height = Math.round(height * ratio);
const top = Math.max(65, (win.statusBarHeight || 20) + 48);
const scale = Math.min(width / 375, (height - top - 24) / 638);
const left = (width - 375 * scale) / 2;
ctx.scale(ratio, ratio);
ctx.fillStyle = "#091625";
ctx.fillRect(0, 0, width, height);
ctx.translate(left, top + (height - top - 24 - 638 * scale) / 2);
ctx.scale(scale, scale);
const offsetY = top + (height - top - 24 - 638 * scale) / 2;
const white = "#f3f8ff", soft = "#a6bed3", mint = "#64e5c9", gold = "#ffc471", blue = "#92cfff";
const names = ["首次单查", "并发 A", "并发 B", "延迟复查", "wx.login", "登录后检查"];
let view, selected = -1, details = [];
function box(x, y, w, h, fill) {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
}
function text(s, x, y, size, color, align = "left", bold = false) {
  ctx.font = (bold ? "bold " : "") + size + "px sans-serif";
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(String(s), x, y);
}
function wrap(s) {
  const lines = [];
  let line = "";
  ctx.font = "13px sans-serif";
  for (const c of s) {
    if (ctx.measureText(line + c).width > 310) {
      lines.push(line);
      line = "";
    }
    line += c;
  }
  return lines.concat(line);
}
function draw(state) {
  view = state;
  const net = state.net || { type: "…", proxy: "?", weak: "?" };
  const interrupted = state.hidden || state.changed;
  box(0, 0, 375, 638, "#091625");
  text("微信会话检查", 18, 17, 22, white, "left", true);
  text(build, 357, 17, 14, blue, "right", true);
  text(String(device.platform).toUpperCase() + "   微信 " + app.version + "   基础库 " + app.SDKVersion, 18, 48, 12, soft);
  text("#" + state.run, 357, 48, 13, soft, "right");
  box(18, 68, 339, 64, "#142c42");
  box(18, 68, 4, 64, interrupted ? gold : mint);
  text(net.type, 32, 88, 16, blue, "left", true);
  text("系统代理 " + net.proxy + "     弱网 " + net.weak, 343, 88, 13, white, "right");
  const status = state.busy ? "正在检查，请保持前台" : interrupted ? "网络切换或中途离开，请点「仅复测」"
    : state.rows[4] ? "已完成登录对照，请截图" : "已完成检查，请先截图";
  text(status, 32, 114, 14, interrupted ? gold : mint);
  text("wx.checkSession", 20, 155, 14, soft);
  text("结果", 215, 155, 13, soft, "center");
  text("耗时", 350, 155, 13, soft, "right");
  details = [];
  names.forEach((name, i) => {
    const row = state.rows[i];
    const y = 185 + i * 35;
    box(18, y - 17, 339, 1, "#21364c");
    text(name, 22, y, 15, row ? white : soft);
    let value = row ? row.stage + (row.tag || "") : "—";
    if (row && row.detail) {
      if (!details.includes(row.detail)) details.push(row.detail);
      value += "  [" + (details.indexOf(row.detail) + 1) + "]";
    }
    text(value, 215, y, 15, !row ? soft : row.stage === "OK" ? mint : gold, "center", true);
    text(row && row.ms !== undefined ? row.ms + " ms" : "—", 350, y, 14, soft, "right");
  });
  box(18, 384, 339, 128, "#102438");
  const all = details.map((d, i) => "[" + (i + 1) + "] " + d).flatMap(wrap);
  const pages = Math.max(1, Math.ceil(all.length / 5));
  if (selected < 0 || selected >= pages) selected = 0;
  text("错误详情", 30, 404, 13, soft);
  if (pages > 1) text("点此翻页  " + (selected + 1) + "/" + pages, 342, 404, 13, blue, "right");
  if (!all.length) text(state.busy ? "正在等待微信回调" : "未收到会话错误", 30, 437, 15, mint);
  all.slice(selected * 5, selected * 5 + 5).forEach((line, i) => text(line, 30, 428 + i * 17, 13, white));
  const canLogin = !state.busy && !interrupted && !state.rows[4];
  box(18, 530, 162, 48, state.busy ? "#223649" : mint);
  box(194, 530, 163, 48, canLogin ? "#214567" : "#223649");
  text("仅复测", 99, 554, 16, state.busy ? soft : "#092638", "center", true);
  text("登录后检查", 275, 554, 16, canLogin ? white : soft, "center", true);
  text(state.loginAttempted ? "此前已尝试登录，本轮沿用当前会话" : "仅点「登录后检查」才会调用 wx.login", 187, 600, 13, soft, "center");
  text("微信直调   /   不保存登录码，不上传诊断数据", 187, 624, 12, soft, "center");
}
const probe = createProbe(wx, draw);
wx.onHide(probe.hide);
wx.onShow(() => { if (view) draw(view); });
if (wx.onNetworkStatusChange) wx.onNetworkStatusChange(probe.change);
wx.onTouchEnd(event => {
  const touch = event.changedTouches[0];
  if (!touch || !view || view.busy) return;
  const x = (touch.clientX - left) / scale, y = (touch.clientY - offsetY) / scale;
  if (y >= 384 && y <= 512) { selected++; draw(view); }
  if (y < 530 || y > 578) return;
  selected = 0;
  if (x >= 18 && x <= 180) probe.run();
  if (x >= 194 && x <= 357) probe.login();
});
probe.run();
