// Local-only report for a device without a connected console. No identifiers or
// session data leave the game. The operator can share the final screen.
export function createDeviceCheck(info, now, mode = "native", buildId = "LOCAL") {
  const run = String(now()).slice(-6);
  const platform = String(info.platform || "unknown").toUpperCase();
  const version = String(info.SDKVersion || "-").slice(0, 12);
  let lastTurn = 0, advanced = now(), ready = false, complete = false;
  let hidden, error = "", capacity = 0, low = Infinity, high = 0, lua = 0;
  const checks = {};
  const returns = [];
  const pending = new Map();
  const fail = reason => { if (!error) error = reason; };
  const sessionErrors = () => Object.values(checks).filter(value => value !== "success").length;
  const resumed = () => returns.length === 2 && !hidden && pending.size === 0;
  function visibility(event, queue) {
    if (!event.visible) {
      if (!hidden) hidden = { at: now(), polls: queue.polls, deferred: queue.deferredPolls, ready };
    } else if (hidden) {
      if (queue.polls !== hidden.polls) fail("Read while hidden");
      if (queue.deferredPolls !== hidden.deferred) fail("Poll attempted while hidden");
      const elapsed = now() - hidden.at;
      if (hidden.ready) pending.set(event.version, { elapsed, shown: now() });
      hidden = null;
      advanced = now();
    }
  }
  function mark(text) {
    if (text.startsWith("FAIL ")) fail(text.slice(5));
    const session = /^session one_(go|gui) (\S+)$/.exec(text);
    if (session) checks[session[1]] = session[2];
    const sample = /^sample .*luaKiB=(\d+)$/.exec(text);
    if (sample) {
      ready = true;
      lua = Number(sample[1]);
    }
    const show = /^visibility (\d+) true$/.exec(text);
    if (show) {
      const id = Number(show[1]);
      const visit = pending.get(id);
      pending.delete(id);
      if (visit && returns.length < 2 && visit.elapsed >= (returns.length ? 10000 : 2000)) {
        returns.push({ seconds: (visit.elapsed / 1000).toFixed(1), ms: now() - visit.shown });
      }
    }
  }
  const checkLabel = actor => checks[actor] === "success" ? "OK" : checks[actor] || "...";
  const visitLabel = i => returns[i] ? returns[i].seconds + "s / " + returns[i].ms + "ms" : "waiting";
  function screen(turn, q, foreground, duration, failures = {}) {
    if (turn !== lastTurn) { lastTurn = turn; advanced = now(); }
    if (!complete && !hidden && now() - advanced > 30000) fail("No scene progress");
    let title = "Starting", hint = "Keep WeChat open";
    if (ready && returns.length < 2) {
      title = returns.length ? "HOME  15s" : "HOME  5s";
      hint = "Go to the phone home screen";
    } else if (ready) {
      const left = Math.max(0, Math.ceil((duration - foreground) / 1000));
      title = left ? "RUN  " + left + "s" : "Finishing";
      hint = "Keep this screen visible";
    }
    if (complete) {
      title = sessionErrors() || !checks.go || !checks.gui ? "REVIEW" : "PASS";
      const stages = Object.keys(failures).filter(key => failures[key]).map(key => key + " " + failures[key]);
      hint = stages.length ? stages.join(" / ") : "Take a screenshot";
    }
    if (error) { title = "FAIL"; hint = error.slice(0, 30); }
    return {
      title, hint, finished: !!error || complete, run, mode, buildId, platform, version,
      lines: [
        "GO " + checkLabel("go") + "   GUI " + checkLabel("gui"),
        visitLabel(0), visitLabel(1),
        turn + " / " + (turn * 4),
        q.polls + " / " + q.emptyPolls,
        [q.requests, q.subscriptions, q.queueItems].join(" / "),
        [q.rejected, q.dropped, q.failedResults].join(" / "),
        (capacity / 1048576).toFixed(1) + " MiB",
        isFinite(low) ? Math.round(low / 1024) + " - " + Math.round(high / 1024) : "-",
        lua + " KiB"
      ]
    };
  }
  return { visibility, mark, screen, fail, sessionErrors, resumed,
    memory(bytes, used) {
      capacity = bytes;
      if (ready && used > 0) { low = Math.min(low, used); high = Math.max(high, used); }
    },
    complete() {
      if (!resumed()) fail("Missing lifecycle");
      complete = true;
    },
  };
}
