import "./js/boot_config";
import "./adapter";
import { startMiniGame } from "./js/bootstrap";

startMiniGame({
  platform: "wechat",
  label: "WeChat",
  entryTrace: "wechat_entry",
  updateModal: {
    title: "更新提示",
    content: "新版本已准备好，是否重启应用？",
  },
});
