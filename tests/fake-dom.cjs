// Minimal DOM stand-in for loading content.js under node:vm. It implements only
// what the list/overlay code paths touch: element trees, class/tag/id selectors,
// listeners, dataset/style/classList, focus and a document with documentElement.
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

function matches(el, selector) {
  return selector.split(',').some((part) => {
    const s = part.trim();
    if (s === '*') return true;
    if (s.startsWith('.')) return s.slice(1).split('.').every((c) => el.classList.contains(c));
    if (s.startsWith('#')) return el.id === s.slice(1);
    const m = /^([a-z0-9-]+)((?:\.[\w-]+)*)$/i.exec(s);
    if (!m) return false;
    if (el.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
    return !m[2] || m[2].slice(1).split('.').every((c) => el.classList.contains(c));
  });
}

class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, init); this.type = type; this.defaultPrevented = false; this.propagationStopped = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
}

class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = XHTML_NS;
    this.nodeType = 1;
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
    this.attributes = {};
    this.listeners = {};
    this._text = '';
    this.id = '';
    const classes = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : Boolean(force); if (on) classes.add(c); else classes.delete(c); return on; }
    };
    Object.defineProperty(this, 'className', { get: () => [...classes].join(' '), set: (v) => { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); } });
  }
  // Shadow roots link to their host, like the real composed tree.
  get isConnected() { let n = this; while (n.parentNode || n.host) n = n.parentNode || n.host; return n === this.ownerDocument; }
  getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n; }
  attachShadow() { const root = new FakeElement(this.ownerDocument, '#shadow-root'); root.nodeType = 11; root.host = this; root.activeElement = null; root.getElementById = (id) => root.querySelector(`#${id}`); this.shadowRoot = root; return root; }
  showModal() { this.open = true; }
  close() { if (!this.open) return; this.open = false; this.dispatchEvent(new FakeEvent('close')); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode && this.parentNode !== this.ownerDocument ? this.parentNode : null; }
  get textContent() { return this._text + this.children.map((c) => c.textContent || '').join(''); }
  set textContent(v) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = String(v); }
  set innerHTML(v) { this.textContent = v; }
  appendChild(child) {
    if (child.isFragment) { child.children.slice().forEach((c) => this.appendChild(c)); child.children = []; return child; }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this; this.children.push(child); return child;
  }
  removeChild(child) { this.children = this.children.filter((c) => c !== child); child.parentNode = null; return child; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) { this.children.slice().forEach((c) => this.removeChild(c)); this._text = ''; nodes.forEach((n) => this.appendChild(n)); }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  closest(selector) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (matches(n, selector)) return n; return null; }
  querySelectorAll(selector) { const out = []; const walk = (n) => n.children.forEach((c) => { if (matches(c, selector)) out.push(c); walk(c); }); walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  hasAttribute(k) { return k in this.attributes; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(type, fn, opts) { (this.listeners[type] ||= []).push({ fn, capture: opts === true || Boolean(opts?.capture), once: Boolean(opts?.once) }); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((l) => l.fn !== fn); }
  dispatchEvent(event) {
    if (!event.target) event.target = this;
    const path = []; for (let n = this; n; n = n.parentNode) path.push(n);
    for (const node of path.slice().reverse()) node._fire?.(event, true);
    for (const node of path) { if (event.propagationStopped) break; node._fire?.(event, false); }
    return !event.defaultPrevented;
  }
  _fire(event, capture) {
    for (const l of (this.listeners[event.type] || []).slice()) {
      if (l.capture !== capture && !(event.target === this)) continue;
      if (l.once) this.removeEventListener(event.type, l.fn);
      l.fn.call(this, event);
    }
  }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  select() {}
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  setPointerCapture() {}
  releasePointerCapture() {}
}

function createDocument() {
  const doc = {
    nodeType: 9,
    contentType: 'text/html',
    baseURI: 'https://example.test/',
    listeners: {},
    createElement: (tag) => new FakeElement(doc, tag),
    createElementNS: (_ns, tag) => new FakeElement(doc, tag),
    createTextNode: (text) => { const n = new FakeElement(doc, '#text'); n.nodeType = 3; n._text = String(text); return n; },
    createDocumentFragment: () => { const f = new FakeElement(doc, '#fragment'); f.isFragment = true; return f; },
    addEventListener(type, fn, opts) { (doc.listeners[type] ||= []).push({ fn, capture: opts === true || Boolean(opts?.capture) }); },
    removeEventListener(type, fn) { doc.listeners[type] = (doc.listeners[type] || []).filter((l) => l.fn !== fn); },
    // Dispatches a document-level event (capture listeners first, like the real keydown path).
    dispatch(type, init = {}) { const e = new FakeEvent(type, init); for (const l of (doc.listeners[type] || []).slice()) l.fn(e); return e; },
    querySelector: (s) => doc.documentElement.querySelector(s),
    querySelectorAll: (s) => doc.documentElement.querySelectorAll(s),
    getElementById: (id) => doc.documentElement.querySelector(`#${id}`)
  };
  doc.documentElement = new FakeElement(doc, 'html');
  doc.documentElement.parentNode = doc;
  doc.body = doc.documentElement.appendChild(new FakeElement(doc, 'body'));
  doc.activeElement = doc.body;
  return doc;
}

module.exports = { createDocument, FakeElement, FakeEvent, XHTML_NS };
