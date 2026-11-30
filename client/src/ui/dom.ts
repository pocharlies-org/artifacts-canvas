import { onLangChange, t, type MessageKey } from '../i18n';

type Params = Record<string, string | number>;

/**
 * A catalog text that follows the UI language. Given to h() as an attribute value or a child, it
 * is written now and written again on every change of language (setLang), wherever the element
 * is. Texts an update function computes use t() and redraw on the editor's 'lang' event instead.
 *
 * Two rules, or a switch of language undoes the code's work:
 *   - an attribute or text node bound with msg() belongs to the binding: code must not change it
 *     later (`el.title = …`, `node.textContent = …`), since the next setLang writes the catalog
 *     text back over it. A text that changes with state is t() in an update function, not msg();
 *   - msg() runs once, when the element is built: calling h() with a new msg() on every update
 *     adds a binding each time (the old ones go only when their node is collected).
 */
export class Msg {
  constructor(
    readonly key: MessageKey,
    readonly params?: Params,
  ) {}

  toString(): string {
    return t(this.key, this.params);
  }
}

export function msg(key: MessageKey, params?: Params): Msg {
  return new Msg(key, params);
}

/** The nodes h() wrote a Msg into: an attribute of an element, or a text node (attr null). Weak: a node that goes is forgotten. */
interface Binding {
  node: WeakRef<Node>;
  attr: string | null;
  m: Msg;
}
const bindings = new Set<Binding>();

function bind(node: Node, attr: string | null, m: Msg) {
  bindings.add({ node: new WeakRef(node), attr, m });
}

/** Write every bound text in the current language. */
export function rewriteBound() {
  for (const b of bindings) {
    const n = b.node.deref();
    if (!n) {
      bindings.delete(b);
      continue;
    }
    const s = b.m.toString();
    if (b.attr) (n as Element).setAttribute(b.attr, s);
    else n.textContent = s;
  }
}
onLangChange(rewriteBound);

type Attrs = Record<string, string | number | boolean | Msg | ((e: Event) => void) | undefined>;
type Child = Node | string | Msg | null | undefined | false;

/** Tiny DOM builder. Strings become text nodes (never HTML); a Msg follows the language. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (v instanceof Msg) {
      el.setAttribute(k, v.toString());
      bind(el, k, v);
    } else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (c instanceof Msg) {
      const text = document.createTextNode(c.toString());
      bind(text, null, c);
      el.append(text);
    } else el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: HTMLElement) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Close open popovers when clicking elsewhere. */
export function installPopoverDismiss() {
  document.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement;
    for (const p of document.querySelectorAll<HTMLElement>('.popover.open')) {
      const owner = p.dataset.owner ? document.getElementById(p.dataset.owner) : null;
      if (!p.contains(target) && !(owner && owner.contains(target))) p.classList.remove('open');
    }
  });
}
