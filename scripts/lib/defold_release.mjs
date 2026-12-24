export const LOADER_PATHS = Object.freeze([
  "com.dynamo.cr/com.dynamo.cr.bob/src/com/dynamo/bob/bundle/resources/web/dmloader.js",
  "com.dynamo.cr/com.dynamo.cr.bob/src/com/dynamo/bob/bundle/resources/jsweb/dmloader.js",
]);

/** HTTP client for downloading official Defold release artefacts and loader templates. */
export class DefoldReleaseClient {
  #fetchImpl;

  constructor(fetchImpl = fetch) {
    this.#fetchImpl = fetchImpl;
  }

  async download(url, { binary = false, optional = false } = {}) {
    const response = await this.#fetchImpl(url);
    if (!response.ok) {
      if (optional) return null;
      throw new Error(`GET ${url} → ${response.status}`);
    }
    return binary ? Buffer.from(await response.arrayBuffer()) : response.text();
  }

  async fetchReleaseInfo(channel) {
    return JSON.parse(await this.download(`https://d.defold.com/${channel}/info.json`));
  }

  async fetchEngine(channel, sha1Hash) {
    const base = `https://d.defold.com/archive/${channel}/${sha1Hash}/engine/wasm-web`;
    const [glue, wasm] = await Promise.all([
      this.download(`${base}/dmengine_release.js`),
      this.download(`${base}/dmengine_release.wasm`, { binary: true }),
    ]);
    return { glue, wasm };
  }

  async fetchLoaderTemplate(refs) {
    for (const ref of refs) {
      for (const path of LOADER_PATHS) {
        const template = await this.download(
          `https://raw.githubusercontent.com/defold/defold/${ref}/${path}`,
          { optional: true },
        );
        if (template) return template;
      }
    }
    return null;
  }
}
