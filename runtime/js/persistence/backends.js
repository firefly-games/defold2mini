import { BinaryCodec } from "../primitives";

const IO_WARNING_MS = 30000;
const STORAGE_BLOB_WARN_BYTES = 700 * 1024;

/**
 * Session-only fallback for unavailable storage and isolated reads.
 * @returns {object} Private in-memory store. Data is lost when the session ends.
 */
export function createMemoryBackend() {
  const indexes = new Map();
  const blobs = new Map();
  return {
    kind: "memory",
    durable: false,
    loadIndex(dbKey) { return indexes.has(dbKey) ? JSON.parse(indexes.get(dbKey)) : null; },
    saveIndex(dbKey, index) { indexes.set(dbKey, JSON.stringify(index)); },
    readBlob(dbKey, id) {
      const bytes = blobs.get(`${dbKey}/${id}`);
      return bytes ? bytes.slice() : null;
    },
    writeBlob(dbKey, id, bytes) { blobs.set(`${dbKey}/${id}`, bytes.slice()); },
    removeBlob(dbKey, id) { blobs.delete(`${dbKey}/${id}`); },
    removeDatabase(dbKey) {
      indexes.delete(dbKey);
      for (const key of [...blobs.keys()]) if (key.startsWith(`${dbKey}/`)) blobs.delete(key);
    },
  };
}

function parseIndex(text) {
  const index = JSON.parse(text);
  if (!index) throw new Error("Invalid stored index");
  return index;
}

function createFsBackend(fs, rootDirectory) {
  const writable = ["access", "mkdir", "writeFile", "rename"].every(
    (name) => typeof fs[name] === "function" || typeof fs[name + "Sync"] === "function",
  );
  const ensured = new Set();

  function perform(method, options, args) {
    return new Promise((resolve, reject) => {
      if (typeof fs[method] === "function") {
        // A slow rename may still succeed. Never release the writer on a timer.
        const warning = setTimeout(() => console.warn("[persistence] still waiting for " + method), IO_WARNING_MS);
        const success = (value) => { clearTimeout(warning); resolve(value); };
        const fail = (error) => { clearTimeout(warning); reject(error); };
        try {
          const task = fs[method]({ ...options, success, fail });
          if (task && typeof task.then === "function") task.then(success, fail);
        } catch (error) { fail(error); }
      } else {
        // Older hosts yield between individual operations.
        setTimeout(() => {
          try { resolve(fs[method + "Sync"](...args)); } catch (error) { reject(error); }
        }, 0);
      }
    });
  }

  async function ensureDirectory(directory) {
    if (ensured.has(directory)) return;
    try {
      await perform("access", { path: directory }, [directory]);
    } catch (_) {
      await perform("mkdir", { dirPath: directory, recursive: true }, [directory, true]);
    }
    ensured.add(directory);
  }

  async function directoryFor(dbKey) {
    if (!writable) throw new Error("Atomic file storage unavailable");
    const directory = rootDirectory + "/" + dbKey;
    await ensureDirectory(rootDirectory);
    await ensureDirectory(directory);
    return directory;
  }

  return {
    kind: "fs",
    durable: writable,
    loadIndex(dbKey) {
      const path = `${rootDirectory}/${dbKey}/index.json`;
      let text;
      try {
        text = fs.readFileSync(path, "utf8");
      } catch (error) {
        const message = String(error.errMsg || error.message || error);
        if (error.code === "ENOENT" || /\bENOENT\b|no such file or directory/i.test(message)) return null;
        throw error;
      }
      return parseIndex(text);
    },
    async saveIndex(dbKey, index) {
      const directory = await directoryFor(dbKey);
      const path = directory + "/index.json";
      const temporary = path + ".tmp";
      const text = JSON.stringify(index);
      try {
        await perform("writeFile", { filePath: temporary, data: text, encoding: "utf8" }, [temporary, text, "utf8"]);
        await perform("rename", { oldPath: temporary, newPath: path }, [temporary, path]);
      } catch (error) {
        await this.removeFile(temporary);
        throw error;
      }
    },
    readBlob(dbKey, id) {
      try {
        return BinaryCodec.toBytes(fs.readFileSync(rootDirectory + "/" + dbKey + "/b" + id + ".bin"));
      } catch (_) { return null; }
    },
    async writeBlob(dbKey, id, bytes) {
      const directory = await directoryFor(dbKey);
      const filePath = directory + "/b" + id + ".bin";
      const data = BinaryCodec.exactBuffer(bytes);
      await perform("writeFile", { filePath, data }, [filePath, data]);
    },
    async removeFile(filePath) {
      try { await perform("unlink", { filePath }, [filePath]); } catch (_) { /* best effort */ }
    },
    removeBlob(dbKey, id) {
      return this.removeFile(rootDirectory + "/" + dbKey + "/b" + id + ".bin");
    },
    async removeDatabase(dbKey) {
      const directory = rootDirectory + "/" + dbKey;
      try {
        await perform("rmdir", { dirPath: directory, recursive: true }, [directory, true]);
      } catch (error) {
        const message = String(error.errMsg || error.message || error);
        if (error.code !== "ENOENT" && !/no such file|not exist|ENOENT/i.test(message)) throw error;
      }
      ensured.delete(directory);
    },
  };
}

function createStorageBackend(api, prefix) {
  const indexKey = (dbKey) => `${prefix}:${dbKey}:index`;
  const blobKey = (dbKey, id) => `${prefix}:${dbKey}:b:${id}`;
  return {
    kind: "storage",
    durable: true,
    loadIndex(dbKey) {
      const text = api.getStorageSync(indexKey(dbKey));
      if (text === "" || text === undefined) return null;
      return parseIndex(text);
    },
    saveIndex(dbKey, index) {
      api.setStorageSync(indexKey(dbKey), JSON.stringify(index));
    },
    readBlob(dbKey, id) {
      const text = api.getStorageSync(blobKey(dbKey, id));
      if (typeof text !== "string") return null;
      const bytes = BinaryCodec.decodeBase64(text);
      if (BinaryCodec.encodeBase64(bytes) !== text) throw new Error("Invalid stored blob encoding");
      return bytes;
    },
    writeBlob(dbKey, id, bytes) {
      if (bytes.length > STORAGE_BLOB_WARN_BYTES) {
        console.warn(
          `[DefoldMiniGame][persistence] a ${bytes.length}-byte save file is stored in key-value storage; `
          + "hosts limit the size of a single key, so keep save files small on this platform",
        );
      }
      api.setStorageSync(blobKey(dbKey, id), BinaryCodec.encodeBase64(bytes));
    },
    removeBlob(dbKey, id) {
      try { api.removeStorageSync(blobKey(dbKey, id)); } catch (_) { /* already gone */ }
    },
    removeDatabase(dbKey) {
      // Enumerating storage is unsafe on TikTok Native, so only the index is
      // dropped; orphaned blobs are unreachable and overwritten on reuse.
      const key = indexKey(dbKey);
      const current = api.getStorageSync(key);
      if (current === "" || current === undefined) return;
      api.removeStorageSync(key);
      const remaining = api.getStorageSync(key);
      if (remaining !== "" && remaining !== undefined) throw new Error("Storage index was not removed");
    },
  };
}

/**
 * Use only the backend selected by the exporter. Missing prerequisites fall back to memory.
 * @param {object} runtime Bound host API and file system.
 * @param {object} config Resolved persistence mode.
 * @returns {object} Storage operations owned by the current session.
 */
export function selectBackend({ api, fs }, { persistence }) {
  if (persistence === "fs") {
    const root = api.env && api.env.USER_DATA_PATH;
    if (typeof root === "string" && root) return createFsBackend(fs, root + "/defold-minigame/idb");
  }
  if (persistence === "storage" && api.getStorageSync && api.setStorageSync && api.removeStorageSync) {
    return createStorageBackend(api, "defold-minigame:idb");
  }
  return createMemoryBackend();
}
