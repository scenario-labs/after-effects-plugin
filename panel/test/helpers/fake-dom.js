"use strict";
// A small DOM for the page tests (node --test, no dependency). It covers what
// page/view.js uses: elements, text, attributes, classList, events that
// bubble, focus, value, checked, disabled, hidden, and querySelector by id
// and by [data-x] or [data-x="v"]. It records every listener the page adds
// and every write to storage, cookies and the console.

const registry = []; // { node, type } for every addEventListener call

class FakeEvent {
  constructor(type, init) {
    this.type = type;
    this.bubbles = !init || init.bubbles !== false;
    this.defaultPrevented = false;
    this.propagationStopped = false;
    this.target = null;
    this.currentTarget = null;
    Object.assign(this, init || {});
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.propagationStopped = true;
  }
}

class Target {
  constructor() {
    this.listeners = {};
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
    registry.push({ node: this, type });
  }
  removeEventListener(type, fn) {
    const l = this.listeners[type] || [];
    const i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  }
  fire(ev) {
    ev.currentTarget = this;
    for (const fn of (this.listeners[ev.type] || []).slice()) fn.call(this, ev);
  }
}

class Node extends Target {
  constructor(doc, tag) {
    super();
    this.ownerDocument = doc;
    this.tagName = tag ? tag.toUpperCase() : null;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = {};
    this._text = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.selected = false;
    this.readOnly = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.style = {};
    this.src = "";
    const self = this;
    this.classList = {
      add: (...c) => self._setClasses(self._classes().concat(c)),
      remove: (...c) => self._setClasses(self._classes().filter((x) => c.indexOf(x) < 0)),
      contains: (c) => self._classes().indexOf(c) >= 0,
      toggle: (c, on) => {
        const has = self._classes().indexOf(c) >= 0;
        const want = on === undefined ? !has : !!on;
        if (want && !has) self.classList.add(c);
        if (!want && has) self.classList.remove(c);
        return want;
      }
    };
  }
  _classes() {
    return (this.attributes.class || "").split(/\s+/).filter(Boolean);
  }
  _setClasses(list) {
    this.attributes.class = Array.from(new Set(list)).join(" ");
  }
  get className() {
    return this.attributes.class || "";
  }
  set className(v) {
    this.attributes.class = String(v);
  }
  get id() {
    return this.attributes.id || "";
  }
  set id(v) {
    this.attributes.id = String(v);
  }
  get hidden() {
    return Object.prototype.hasOwnProperty.call(this.attributes, "hidden");
  }
  set hidden(v) {
    if (v) this.attributes.hidden = "";
    else delete this.attributes.hidden;
  }
  get children() {
    return this.childNodes;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "readonly") this.readOnly = true;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }
  removeAttribute(name) {
    delete this.attributes[name];
    if (name === "src") this.src = "";
  }
  appendChild(child) {
    return this.insertBefore(child, null);
  }
  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this._text = "";
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(child);
    else this.childNodes.splice(i, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i < 0) throw new Error("not a child");
    this.childNodes.splice(i, 1);
    child.parentNode = null;
    if (this.ownerDocument.activeElement && !this.ownerDocument.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = null;
    return child;
  }
  replaceChild(fresh, old) {
    this.insertBefore(fresh, old);
    this.removeChild(old);
    return old;
  }
  get textContent() {
    if (!this.childNodes.length) return this._text;
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    while (this.childNodes.length) this.removeChild(this.childNodes[0]);
    this._text = String(v);
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  dispatchEvent(ev) {
    ev.target = this;
    const path = [];
    for (let n = this; n; n = n.parentNode) path.push(n);
    const doc = this.ownerDocument;
    if (path[path.length - 1] === doc.documentElement) path.push(doc);
    if (doc.defaultView && path[path.length - 1] === doc) path.push(doc.defaultView);
    for (const n of path) {
      n.fire(ev);
      if (!ev.bubbles || ev.propagationStopped) break;
    }
    return !ev.defaultPrevented;
  }
  click() {
    return this.dispatchEvent(new FakeEvent("click"));
  }
  descendants() {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelectorAll(sel) {
    const match = matcher(sel);
    return this.descendants().filter(match);
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

function matcher(sel) {
  let m = /^#([\w-]+)$/.exec(sel);
  if (m) return (n) => n.attributes.id === m[1];
  m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel);
  if (m) return (n) => Object.prototype.hasOwnProperty.call(n.attributes, m[1]) && (m[2] === undefined || n.attributes[m[1]] === m[2]);
  m = /^([a-z]+)$/i.exec(sel);
  if (m) return (n) => n.tagName === m[1].toUpperCase();
  throw new Error("selector not supported by the fake DOM: " + sel);
}

class Doc extends Node {
  constructor() {
    super(null, null);
    this.ownerDocument = this;
    this.activeElement = null;
    this.visibilityState = "visible";
    this.cookieWrites = [];
    this.documentElement = new Node(this, "html");
    this.documentElement.parentNode = null;
    this.head = new Node(this, "head");
    this.body = new Node(this, "body");
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.defaultView = null;
  }
  set cookie(v) {
    this.cookieWrites.push(v);
  }
  get cookie() {
    return "";
  }
  createElement(tag) {
    return new Node(this, tag);
  }
  contains(n) {
    for (let x = n; x; x = x.parentNode) if (x === this.documentElement) return true;
    return false;
  }
  descendants() {
    return [this.documentElement].concat(this.documentElement.descendants());
  }
  getElementById(id) {
    return this.querySelector("#" + id);
  }
  dispatchEvent(ev) {
    ev.target = this;
    this.fire(ev);
    if (ev.bubbles && !ev.propagationStopped && this.defaultView) this.defaultView.fire(ev);
    return !ev.defaultPrevented;
  }
}

function storage(log, name) {
  return {
    setItem: (k, v) => log.push([name, k, v]),
    getItem: () => null,
    removeItem: () => {},
    clear: () => {}
  };
}

// Timers the test advances by hand.
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) {
      if (typeof fn !== "function") throw new Error("a timer takes a function");
      const id = ++seq;
      pending.set(id, { fn, at: now + (ms || 0) });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of pending) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        pending.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
    count() {
      return pending.size;
    }
  };
}

function createWindow() {
  const doc = new Doc();
  const timers = fakeTimers();
  const storageWrites = [];
  const urls = { made: [], revoked: [] };
  class Blob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts && opts.type;
    }
  }
  const win = new Target();
  Object.assign(win, {
    document: doc,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    timers,
    Blob,
    URL: {
      createObjectURL(blob) {
        const u = "blob:fake/" + (urls.made.length + 1);
        urls.made.push({ url: u, blob });
        return u;
      },
      revokeObjectURL(u) {
        urls.revoked.push(u);
      }
    },
    urls,
    localStorage: storage(storageWrites, "localStorage"),
    sessionStorage: storage(storageWrites, "sessionStorage"),
    storageWrites,
    opened: [],
    open(u) {
      win.opened.push(u);
      return {};
    }
  });
  doc.defaultView = win;
  return { window: win, document: doc };
}

module.exports = { createWindow, FakeEvent, registry };
