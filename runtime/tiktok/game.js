import config from "./js/boot_config";
import boot from "./js/defold_engine";
import { start } from "./js/bootstrap";

const ready = start("tiktok", config, globalThis, boot);
ready.catch((error) => console.error("[DefoldMiniGame] startup failed", error));
export default ready;
