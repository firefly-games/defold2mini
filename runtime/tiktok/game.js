import "./js/boot_config";
import "./adapter";
import { startMiniGame } from "./js/bootstrap";

startMiniGame({
  platform: "tiktok",
  label: "TikTok",
  updateModal: {
    title: "Update available",
    content: "A new version is ready. Restart now?",
  },
});
