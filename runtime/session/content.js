import { PackageLoader } from "./package_loader";
import { BinaryCodec } from "./primitives";
import { matches, nonempty, INVALID } from "./arguments";

const pathFor = (name) => "/tmp/defold-minigame-content/" + name + ".zip";

export function createContent(runtime, config, trace) {
  const timeout = config.startTimeoutMs;
  const loader = new PackageLoader(runtime, config, timeout, trace);
  const archives = new Map(config.contentArchives.map((file) => [file.name, file]));
  const staged = new Set();
  const reading = new Map();
  let files;
  let running = false;
  let playable = false;

  function checkPackage(args) {
    return !(matches(args, { name: nonempty }) && loader.knows(args.name)) && INVALID;
  }
  function checkArchive(args) {
    return checkPackage(args) || (!archives.has(args.name) && INVALID);
  }
  function request(name, send, prefetch = false) {
    const options = { name, success: () => send({ name }), fail: () => send(null, "HOST_ERROR") };
    if (prefetch) loader.prefetch(options);
    else loader.load(options);
    return () => loader.detach(options);
  }
  function remove(name) {
    if (!staged.has(name)) return;
    files.remove(pathFor(name));
    staged.delete(name);
    trace("content_archive_released", { name });
  }

  function stage({ name }, send) {
    if (staged.has(name)) {
      send({ name });
      return;
    }
    const existing = reading.get(name);
    if (existing) {
      existing.add(send);
      return () => existing.delete(send);
    }
    const listeners = new Set([send]);
    reading.set(name, listeners);
    const archive = archives.get(name);
    let timer;
    function finish(code, data) {
      if (reading.get(name) !== listeners) return;
      reading.delete(name);
      clearTimeout(timer);
      if (!listeners.size) return;
      if (!code) {
        try {
          const bytes = BinaryCodec.requireBytes(data);
          if (bytes.byteLength !== archive.size) throw new Error("Incorrect archive size");
          files.write(pathFor(name), bytes);
          staged.add(name);
          trace("content_archive_staged", { name, bytes: bytes.byteLength });
        } catch (_) {
          try { files.remove(pathFor(name)); } catch (_) { /* write may have failed before creation */ }
          code = "HOST_ERROR";
        }
      }
      for (const listener of listeners) listener({ name }, code);
    }
    request(name, (_, code) => {
      if (code || !listeners.size) return finish(code);
      timer = setTimeout(() => finish("TIMEOUT"), timeout);
      try {
        const read = runtime.fs.readFile({
          filePath: archive.path,
          success: (result) => finish(null, result && result.data),
          fail: () => finish("HOST_ERROR"),
        });
        if (read && typeof read.then === "function") {
          read.then((result) => finish(null, result && result.data), () => finish("HOST_ERROR"));
        }
      } catch (_) { finish("HOST_ERROR"); }
    });
    return () => listeners.delete(send);
  }

  return {
    bindFiles(access) { files = access; },
    running() {
      running = true;
      if (playable) loader.startAutomatic();
    },
    playable() {
      playable = true;
      if (running) loader.startAutomatic();
    },
    register(methods) {
      if (!runtime.api.loadSubpackage) return;
      const texts = config.packageTexts || [];
      if (texts.length && runtime.platform !== "tiktok") methods.set("package.text", {
        op: "query",
        check(args) {
          if (!matches(args, { name: nonempty, key: nonempty })) return INVALID;
          if (!texts.some(({ name, key }) => name === args.name && key === args.key)) return "FORBIDDEN";
          if (!loader.status(args.name).loaded) return "BUSY";
        },
        call({ name, key }) {
          const text = runtime.fs.readFileSync(name + "/" + key + ".txt", "utf8");
          if (typeof text !== "string") throw new Error("Invalid text asset");
          return { text };
        },
      });
      methods.set("package.status", {
        op: "query", check: checkPackage, call: ({ name }) => loader.status(name),
      });
      methods.set("package.progress", {
        op: "subscribe", check: checkPackage, coalesce: (event) => event.phase,
        call: ({ name }, send) => loader.subscribe(name, send),
      });
      methods.set("package.load", {
        op: "request", check: checkPackage, call: ({ name }, send) => request(name, send),
      });
      if (loader.canPrefetch()) methods.set("package.prefetch", {
        op: "request", check: checkPackage,
        call({ name }, send) {
          return request(name, send, true);
        },
      });
      if (!archives.size || !files || typeof runtime.fs.readFile !== "function") return;
      methods.set("content.info", {
        op: "query", check: checkArchive, call: ({ name }) => ({ uri: "zip:" + pathFor(name), timeoutMs: timeout }),
      });
      methods.set("content.stage", {
        op: "request", check: (args) => checkArchive(args) || (!running && "BUSY"), call: stage,
      });
      methods.set("content.release", {
        op: "command", check: (args) => checkArchive(args) || (reading.has(args.name) && "BUSY"),
        call: ({ name }) => remove(name),
      });
    },
  };
}
