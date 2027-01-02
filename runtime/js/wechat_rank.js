// Composite only while the player has the friends panel open. Defold owns the GL state.
function renderer(gl, canvas) {
  const program = gl.createProgram();
  const texture = gl.createTexture();
  const vao = gl.createVertexArray();
  function dispose() {
    gl.deleteVertexArray(vao);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
  function attach(type, source) {
    const shader = gl.createShader(type);
    try {
      gl.shaderSource(shader, "#version 300 es\n" + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error("Rank shader");
      gl.attachShader(program, shader);
    } finally { gl.deleteShader(shader); }
  }
  try {
    attach(gl.VERTEX_SHADER, `out vec2 uv;
      void main() {
        vec2 p = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
        uv = vec2(p.x, 1. - p.y);
        gl_Position = vec4(p * 2. - 1., 0., 1.);
      }`);
    attach(gl.FRAGMENT_SHADER, `precision mediump float;
      uniform sampler2D board; in vec2 uv; out vec4 color;
      void main() { color = texture(board, uv); }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Rank program");
  } catch (error) { dispose(); throw error; }

  function draw() {
    const get = (name) => gl.getParameter(gl[name]);
    const previous = get("CURRENT_PROGRAM"), oldVao = get("VERTEX_ARRAY_BINDING");
    const viewport = get("VIEWPORT"), framebuffer = get("DRAW_FRAMEBUFFER_BINDING");
    const active = get("ACTIVE_TEXTURE"), mask = get("COLOR_WRITEMASK"), flip = get("UNPACK_FLIP_Y_WEBGL");
    const flags = [gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.BLEND]
      .filter((flag) => gl.isEnabled(flag));
    const scale = 0.9 * Math.min(gl.drawingBufferWidth / canvas.width, gl.drawingBufferHeight / canvas.height);
    const w = Math.floor(canvas.width * scale), h = Math.floor(canvas.height * scale);
    gl.activeTexture(gl.TEXTURE0);
    const oldTexture = get("TEXTURE_BINDING_2D"), sampler = get("SAMPLER_BINDING");
    try {
      for (const flag of flags) gl.disable(flag);
      gl.colorMask(true, true, true, true);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.viewport((gl.drawingBufferWidth - w) >> 1, (gl.drawingBufferHeight - h) >> 1, w, h);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.bindSampler(0, null);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
      gl.bindTexture(gl.TEXTURE_2D, oldTexture);
      gl.bindSampler(0, sampler);
      gl.activeTexture(active);
      gl.bindVertexArray(oldVao);
      gl.useProgram(previous);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.viewport(...viewport);
      gl.colorMask(...mask);
      for (const flag of flags) gl.enable(flag);
    }
  }
  return { draw, dispose };
}

/**
 * @param {Map} methods Session service registry.
 * @param {object} api WeChat API.
 * @param {object} adapter Display hooks.
 * @param {Function} blocked Capture or recording is in progress.
 * @param {object} features Public leaderboard labels.
 * @returns {object} Frame and disposal hooks.
 */
export function createRank(methods, api, adapter, blocked, features) {
  let context, panel;
  function hide() {
    if (!panel) return;
    const current = panel;
    panel = null;
    try { current.dispose(); } finally { context.postMessage({ channel: "minigame.rank", show: false }); }
  }
  methods.set("rank.available", { op: "query", call: () => !!adapter.webgl2() && !blocked() });
  methods.set("rank.show", { op: "command",
    check: (args) => Object.keys(args).length ? "INVALID_ARGUMENT" : blocked() ? "BUSY" : !adapter.webgl2() && "UNSUPPORTED",
    call() {
      hide();
      context = api.getOpenDataContext();
      context.canvas.width = 600;
      context.canvas.height = 780;
      panel = renderer(adapter.webgl2(), context.canvas);
      try {
        context.postMessage({ channel: "minigame.rank", show: true,
          key: features.rank_key || "score", title: features.rank_title || "好友榜 · 前十" });
      }
      catch (error) { hide(); throw error; }
    },
  });
  methods.set("rank.hide", { op: "command", call: hide });
  return { visible: () => !!panel, dispose: hide, draw() {
    try { panel.draw(); } catch (_) {
      try { hide(); } catch (_) { /* keep the engine frame alive */ }
    }
  } };
}
