/**
 * Touch input frame-gating and virtual keyboard bridges.
 */

const MAX_HELD_TOUCHES = 256;

function pickCoordinate(...values) {
  for (const value of values) {
    if (value === undefined || value === null || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return 0;
}

/**
 * @param {string} type DOM input event name.
 * @param {object} canvas Target shared by input listeners.
 * @param {object} performance Millisecond clock.
 * @returns {object} Cancelable event for synchronous dispatch.
 */
function createBaseEvent(type, canvas, performance) {
  return {
    type,
    target: canvas,
    currentTarget: canvas,
    srcElement: canvas,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    timeStamp: performance.now(),
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
}

/**
 * @param {object} options Host, canvas, events and clock. Attach once for the canvas lifetime.
 */
class TouchInputBridge {
  constructor({ api, canvas, events, performance }) {
    this._api = api;
    this._canvas = canvas;
    this._events = events;
    this._performance = performance;
    this._touchChanged = new Set();
    this._heldTouches = [];
    this._active = new Map();
  }

  attach() {
    this._api.onTouchStart((raw) => this._forward("touchstart", "mousedown", raw));
    this._api.onTouchMove((raw) => this._forward("touchmove", "mousemove", raw));
    this._api.onTouchEnd((raw) => this._forward("touchend", "mouseup", raw));
    if (typeof this._api.onTouchCancel === "function") {
      this._api.onTouchCancel((raw) => this._forward("touchcancel", "mouseup", raw));
    }
  }

  cancelAll() {
    this._heldTouches.length = 0;
    this._touchChanged.clear();
    const changedTouches = Array.from(this._active.values());
    if (changedTouches.length) this._deliver("touchcancel", "mouseup", { touches: [], changedTouches });
  }

  hasPendingFrameWork() {
    return this._touchChanged.size > 0 || this._heldTouches.length > 0;
  }

  endOfFrame() {
    this._touchChanged.clear();
    while (this._heldTouches.length > 0 && !this._mustWait(this._heldTouches[0][0], this._heldTouches[0][2])) {
      const [touchType, mouseType, raw] = this._heldTouches.shift();
      this._deliver(touchType, mouseType, raw);
    }
  }

  _wrapTouch(raw) {
    const source = raw || {};
    // TikTok Native documents screenX/screenY; WeChat and Douyin use clientX/clientY.
    const clientX = pickCoordinate(source.clientX, source.pageX, source.screenX);
    const clientY = pickCoordinate(source.clientY, source.pageY, source.screenY);
    return {
      identifier: source.identifier ?? 0,
      clientX,
      clientY,
      pageX: pickCoordinate(source.pageX, clientX),
      pageY: pickCoordinate(source.pageY, clientY),
      screenX: pickCoordinate(source.screenX, clientX),
      screenY: pickCoordinate(source.screenY, clientY),
      radiusX: source.radiusX ?? 0,
      radiusY: source.radiusY ?? 0,
      rotationAngle: source.rotationAngle ?? 0,
      force: source.force ?? 1,
      target: this._canvas,
    };
  }

  _wrapTouchList(raw) {
    const list = [];
    if (raw) {
      for (let index = 0; index < raw.length; index += 1) list.push(this._wrapTouch(raw[index]));
    }
    list.item = (index) => list[index] || null;
    return list;
  }

  _touchEvent(type, raw) {
    const event = createBaseEvent(type, this._canvas, this._performance);
    event.touches = this._wrapTouchList(raw && raw.touches);
    event.changedTouches = this._wrapTouchList(raw && raw.changedTouches);
    event.targetTouches = event.touches;
    return event;
  }

  _mouseEvent(type, touch) {
    const event = createBaseEvent(type, this._canvas, this._performance);
    Object.assign(event, {
      clientX: touch.clientX, clientY: touch.clientY,
      pageX: touch.pageX, pageY: touch.pageY,
      screenX: touch.screenX, screenY: touch.screenY,
      offsetX: touch.clientX, offsetY: touch.clientY,
      movementX: 0, movementY: 0,
      button: 0, buttons: type === "mouseup" ? 0 : 1, detail: 0,
    });
    return event;
  }

  _mustWait(touchType, raw) {
    if (touchType === "touchmove") return false;
    const changed = (raw && raw.changedTouches) || [];
    return changed.some((entry) => this._touchChanged.has(entry.identifier));
  }

  _forward(touchType, mouseType, raw) {
    if (this._heldTouches.length > 0 || this._mustWait(touchType, raw)) {
      if (this._heldTouches.length >= MAX_HELD_TOUCHES) this._heldTouches.shift();
      this._heldTouches.push([touchType, mouseType, raw]);
      return;
    }
    this._deliver(touchType, mouseType, raw);
  }

  _deliver(touchType, mouseType, raw) {
    const changed = (raw && raw.changedTouches) || [];
    if (changed.length === 0) return;
    if (touchType !== "touchmove") {
      for (const entry of changed) this._touchChanged.add(entry.identifier);
    }
    for (const touch of changed) {
      if (touchType === "touchstart" || touchType === "touchmove") this._active.set(touch.identifier, touch);
      else this._active.delete(touch.identifier);
    }
    if (this._events.has(touchType)) {
      this._events.emit(touchType, this._touchEvent(touchType, raw));
    } else if (mouseType) {
      this._events.emit(mouseType, this._mouseEvent(mouseType, this._wrapTouch(changed[0])));
    }
    if (touchType === "touchend") {
      this._events.emit("click", this._mouseEvent("click", this._wrapTouch(changed[0])));
    }
  }
}

/**
 * @param {object} options Host and canvas bindings used to forward virtual keyboard input.
 */
class KeyboardBridge {
  constructor({ api, canvasHost, events, performance, logger }) {
    this._api = api;
    this._canvasHost = canvasHost;
    this._events = events;
    this._performance = performance;
    this._logger = logger;
    this._visible = false;
    this._lastValue = "";
    this._bound = false;
  }

  get visible() {
    return this._visible;
  }

  setVisible(show) {
    if (show === this._visible) return;
    this._visible = show;
    this._lastValue = "";
    try {
      if (show) {
        this._bind();
        this._api.showKeyboard({
          defaultValue: "",
          maxLength: 1000,
          multiple: false,
          confirmHold: false,
          confirmType: "done",
        });
      } else {
        this._api.hideKeyboard({});
      }
    } catch (_) {
      this._logger.warn("the host keyboard call failed: HOST_ERROR");
    }
  }

  _keyEvent(type, keyCode, charCode, key) {
    const event = createBaseEvent(type, this._canvasHost.canvas, this._performance);
    Object.assign(event, {
      keyCode,
      which: charCode || keyCode,
      charCode: charCode || 0,
      key: key || "",
      code: "",
      location: 0,
      repeat: false,
      altKey: false,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
    });
    return event;
  }

  _pressKey(keyCode, key) {
    this._events.emit("keydown", this._keyEvent("keydown", keyCode, 0, key));
    this._events.emit("keyup", this._keyEvent("keyup", keyCode, 0, key));
  }

  _typeText(text) {
    for (const character of text) {
      const codePoint = character.codePointAt(0);
      this._events.emit("keypress", this._keyEvent("keypress", codePoint, codePoint, character));
    }
  }

  _onInput(res) {
    const value = String((res && res.value) || "");
    let prefix = 0;
    const limit = Math.min(value.length, this._lastValue.length);
    while (prefix < limit && value[prefix] === this._lastValue[prefix]) prefix += 1;
    const removed = Array.from(this._lastValue.slice(prefix)).length;
    for (let index = 0; index < removed; index += 1) this._pressKey(8, "Backspace");
    this._typeText(value.slice(prefix));
    this._lastValue = value;
  }

  _onConfirm() {
    this._pressKey(13, "Enter");
  }

  _onComplete() {
    this._visible = false;
    this._lastValue = "";
    this._canvasHost.clearContentEditable();
  }

  _bind() {
    if (this._bound) return;
    this._bound = true;
    this._api.onKeyboardInput((res) => this._onInput(res));
    if (typeof this._api.onKeyboardConfirm === "function") {
      this._api.onKeyboardConfirm(() => this._onConfirm());
    }
    if (typeof this._api.onKeyboardComplete === "function") {
      this._api.onKeyboardComplete(() => this._onComplete());
    }
  }
}

export {
  KeyboardBridge,
  TouchInputBridge,
  createBaseEvent,
};
