/**
 * Local static preview server powered by `sirv` and `get-port`.
 *
 * Listens on loopback addresses only (`127.0.0.1` + `::1`) and skips ports
 * already claimed by another server on the machine.
 */

import { existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";

import getPort, { portNumbers } from "get-port";
import sirv from "sirv";

/** Away from the defaults of common tools (Vite 5173 and 4173, 3000, 8000, 8080). */
export const DEFAULT_PORT = 4780;
const ATTEMPTS = 20;

const NORMALIZED_TYPES = {
  "text/html;charset=utf-8": "text/html; charset=utf-8",
  "text/css": "text/css; charset=utf-8",
};

function sendText(response, status, text, method = "GET") {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(method === "HEAD" ? undefined : text);
}

function createHandler(root) {
  const serve = sirv(root, { dev: true, etag: false });

  return (request, response) => {
    const method = request.method;
    if (method !== "GET" && method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
      response.end("Method not allowed");
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
      sendText(response, 400, "Bad request", method);
      return;
    }
    const target = resolve(root, `.${pathname}`);
    if (target !== root && !target.startsWith(root + sep)) {
      sendText(response, 403, "Forbidden", method);
      return;
    }
    if (existsSync(target) && statSync(target).isDirectory() && !pathname.endsWith("/")) {
      response.writeHead(301, { Location: `${pathname}/` });
      response.end();
      return;
    }
    // RFC 9110: ignore unrecognized range units instead of returning 206.
    if (request.headers.range && !/^bytes=/i.test(String(request.headers.range).trim())) {
      delete request.headers.range;
    }

    const originalWriteHead = response.writeHead.bind(response);
    response.writeHead = (status, headers) => {
      if (headers && typeof headers === "object") {
        const normalized = { "Accept-Ranges": "bytes", ...headers };
        if (NORMALIZED_TYPES[normalized["Content-Type"]]) {
          normalized["Content-Type"] = NORMALIZED_TYPES[normalized["Content-Type"]];
        }
        return originalWriteHead(status, normalized);
      }
      return originalWriteHead(status, headers);
    };

    serve(request, response, () => sendText(response, 404, "Not found", method));
  };
}

function listen(server, port, host) {
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => { server.removeListener("error", fail); done(); });
  });
}

function close(server) {
  return new Promise((done) => server.close(() => done()));
}

async function listenOnLoopback(root, port) {
  const handler = createHandler(root);
  const servers = [createServer(handler)];
  try {
    await listen(servers[0], port, "127.0.0.1");
    const second = createServer(handler);
    try {
      await listen(second, port, "::1");
      servers.push(second);
    } catch (error) {
      if (error.code === "EADDRINUSE") throw error;
    }
    return servers;
  } catch (error) {
    await Promise.all(servers.filter((server) => server.listening).map(close));
    throw error;
  }
}

/**
 * @param {object} options
 * @param {string} options.root the built site
 * @param {number} [options.port] where to start looking (default 4780)
 * @param {boolean} [options.strict] fail instead of moving to another port
 * @returns {Promise<{ port: number, url: string, skipped: number[], close: () => Promise<void> }>}
 */
export async function startPreviewServer(options) {
  const root = resolve(options.root);
  if (!existsSync(join(root, "index.html"))) {
    throw new Error(`${root} has no index.html. Run \`node website/build.mjs\` first.`);
  }
  const first = options.port === undefined ? DEFAULT_PORT : options.port;
  if (!Number.isInteger(first) || first < 1 || first > 65535) {
    throw new Error(`"${options.port}" is not a port number`);
  }
  const last = options.strict ? first : Math.min(first + ATTEMPTS - 1, 65535);
  const skipped = [];

  for (let candidate = first; candidate <= last; candidate += 1) {
    const chosen = await getPort({ port: portNumbers(candidate, last) });
    if (chosen < candidate || chosen > last) break;
    while (candidate < chosen) {
      skipped.push(candidate);
      candidate += 1;
    }
    try {
      const servers = await listenOnLoopback(root, chosen);
      return {
        port: chosen,
        url: `http://127.0.0.1:${chosen}/`,
        skipped,
        close: () => Promise.all(servers.map(close)).then(() => undefined),
      };
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      skipped.push(chosen);
    }
  }

  if (options.strict) {
    throw new Error(`port ${first} is in use by another program. Stop it, or choose another port with PORT=<number>.`);
  }
  throw new Error(`ports ${first} to ${last} are all in use. Choose one with PORT=<number>.`);
}
