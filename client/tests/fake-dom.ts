import { vi } from 'vitest';

/**
 * A minimal DOM for unit tests that build the real Editor and ArtifactFrame (vitest runs in node,
 * without a DOM). Elements keep attributes, classes, styles, children, listeners and a settable
 * bounding box; nothing is laid out or rendered. `install()` puts document, window, location,
 * ResizeObserver and requestAnimationFrame (a 16 ms timer, so fake timers drive it) on the global
 * object; `vi.unstubAllGlobals()` takes them away.
 */

type Listener = (e: any) => void;

class Events {
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener) {
    let s = this.listeners.get(type);
    if (!s) this.listeners.set(type, (s = new Set()));
    s.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  /** Call every listener of `type` with `e`. */
  dispatch(type: string, e: Record<string, unknown> = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
  }
}

class ClassList {
  constructor(private el: FakeElement) {}
  private get set(): Set<string> {
    return new Set(this.el.className.split(/\s+/).filter(Boolean));
  }
  private write(s: Set<string>) {
    this.el.className = [...s].join(' ');
  }
  add(...c: string[]) {
    const s = this.set;
    c.forEach((x) => s.add(x));
    this.write(s);
  }
  remove(...c: string[]) {
    const s = this.set;
    c.forEach((x) => s.delete(x));
    this.write(s);
  }
  toggle(c: string, on?: boolean): boolean {
    const want = on ?? !this.contains(c);
    if (want) this.add(c);
    else this.remove(c);
    return want;
  }
  contains(c: string) {
    return this.set.has(c);
  }
}

function styleObject(): Record<string, any> {
  const props = new Map<string, string>();
  return {
    setProperty: (k: string, v: string) => props.set(k, v),
    removeProperty: (k: string) => props.delete(k),
    getPropertyValue: (k: string) => props.get(k) ?? '',
  };
}

export class FakeElement extends Events {
  readonly tagName: string;
  className = '';
  readonly classList = new ClassList(this);
  readonly style = styleObject();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  innerHTML = '';
  textContent = '';
  hidden = false;
  /** What getBoundingClientRect answers. */
  rect = { left: 0, top: 0, width: 0, height: 0 };
  /** An iframe's window: postMessage is a spy. */
  contentWindow: { postMessage: ReturnType<typeof vi.fn> } | null = null;
  private attrs = new Map<string, string>();
  private found = new Map<string, FakeElement>();
  [k: string]: any;

  constructor(tag: string, private doc: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    if (this.tagName === 'IFRAME') this.contentWindow = { postMessage: vi.fn() };
  }
  setAttribute(k: string, v: string) {
    if (k === 'class') this.className = String(v);
    else this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return k === 'class' ? this.className : (this.attrs.get(k) ?? null);
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  appendChild<T extends FakeElement>(c: T): T {
    c.remove();
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  append(...cs: FakeElement[]) {
    for (const c of cs) this.appendChild(c);
  }
  remove() {
    const p = this.parentNode;
    if (!p) return;
    const i = p.children.indexOf(this);
    if (i >= 0) p.children.splice(i, 1);
    this.parentNode = null;
  }
  contains(n: unknown): boolean {
    return n === this || this.children.some((c) => c.contains(n));
  }
  /** One stand-in element per selector (the overlay writes its trails into `.trails`). */
  querySelector(sel: string): FakeElement {
    let el = this.found.get(sel);
    if (!el) this.found.set(sel, (el = new FakeElement('g', this.doc)));
    return el;
  }
  getBoundingClientRect() {
    const r = this.rect;
    return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height };
  }
  setPointerCapture() {}
  focus() {
    this.doc.activeElement = this;
  }
  blur() {
    if (this.doc.activeElement === this) this.doc.activeElement = this.doc.body;
  }
}

export class FakeDocument extends Events {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  activeElement: FakeElement | null;
  readyState = 'complete';
  /** The box every new element reports (the view): tests move one with its `rect`. */
  view = { left: 0, top: 0, width: 1200, height: 800 };
  constructor() {
    super();
    this.documentElement = new FakeElement('html', this);
    this.body = this.documentElement.appendChild(new FakeElement('body', this));
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    const el = new FakeElement(tag, this);
    el.rect = { ...this.view };
    return el;
  }
  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag);
  }
  createTextNode(text: string) {
    const t = new FakeElement('#text', this);
    t.textContent = text;
    return t;
  }
}

export class FakeWindow extends Events {
  setTimeout = (fn: () => void, ms?: number) => setTimeout(fn, ms);
  clearTimeout = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  open = vi.fn();
}

export interface FakeDom {
  document: FakeDocument;
  window: FakeWindow;
}

/** Put the fake DOM on the global object (undo with vi.unstubAllGlobals()). */
export function install(): FakeDom {
  const document = new FakeDocument();
  const window = new FakeWindow();
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', window);
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:5180', pathname: '/_canvas/sample-report.html', search: '', hash: '', href: 'http://127.0.0.1:5180/_canvas/sample-report.html', assign: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
  return { document, window };
}
