import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { en } from '../src/i18n/en';
import { es } from '../src/i18n/es';
import { ru } from '../src/i18n/ru';
import {
  DEFAULT_LANG, LANGS, catalogs, getLang, langOf, readSavedLang, resolveLang, saveLang, setLang, t, type Lang,
} from '../src/i18n';
import { resolveConfig } from '../src/config';
import { describeHistory, displayUser, firstName, hoverLines, initials, localName, shortName } from '../src/model/people';
import { boldNames } from '../src/render/overlay';

/**
 * The i18n guard: the catalogs agree (keys, non-empty values, placeholders), the language is
 * resolved in the documented order, and no UI text is left as a literal in the source (a scan of
 * the places where text reaches the user).
 */

const CATALOGS: Record<Lang, Record<string, string>> = { en, es, ru };
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('catalogs', () => {
  it('en, es and ru have exactly the same keys, and the index serves the three', () => {
    const keys = Object.keys(en).sort();
    expect(keys.length).toBeGreaterThan(200);
    for (const l of LANGS) expect(Object.keys(CATALOGS[l]).sort(), l).toEqual(keys);
    expect(Object.keys(catalogs).sort()).toEqual([...LANGS].sort());
  });

  it('no value is empty or only spaces', () => {
    for (const l of LANGS) for (const [k, v] of Object.entries(CATALOGS[l])) expect(v.trim(), `${l} ${k}`).not.toBe('');
  });

  it('every key has the same placeholders in every language', () => {
    for (const [k, v] of Object.entries(en)) {
      for (const l of LANGS) expect(placeholders(CATALOGS[l][k]), `${l} ${k}`).toEqual(placeholders(v));
    }
  });

  it('no text is left in another language: Russian has no Latin words but brand and technical ones; es and en no Cyrillic', () => {
    const latinOk = new Set(['PNG', 'PDF', 'Esc', 'Sans', 'Serif', 'Mono', 'V', 'H', 'I', 'D', 'E', 'A', 'L', 'T', 'N', 'R', 'O', 'F', 'K', 'Z']);
    for (const [k, v] of Object.entries(ru)) {
      for (const w of v.replace(/\{\w+\}/g, '').match(/[A-Za-z]+/g) ?? []) expect(latinOk.has(w), `ru ${k}: "${w}"`).toBe(true);
    }
    for (const l of ['en', 'es'] as const) for (const [k, v] of Object.entries(CATALOGS[l])) expect(/[Ѐ-ӿ]/.test(v), `${l} ${k}`).toBe(false);
  });
});

describe('t()', () => {
  it('interpolates in the current language', () => {
    setLang('es');
    expect(t('app.follow', { name: 'Ana' })).toBe('Seguir a Ana');
    setLang('ru');
    expect(t('app.follow', { name: 'Ana' })).toBe('Следовать за Ana');
    setLang('en');
    expect(t('app.follow', { name: 'Ana' })).toBe('Follow Ana');
  });

  it('falls back to English, then to the key', () => {
    const cat = catalogs.ru as Record<string, string>;
    const saved = cat['app.live'];
    delete cat['app.live'];
    try {
      setLang('ru');
      expect(t('app.live')).toBe('Live');
      expect(t('no.such.key' as never)).toBe('no.such.key');
    } finally {
      cat['app.live'] = saved;
      setLang('en');
    }
  });

  it('setLang takes only a supported language (else English)', () => {
    setLang('xx' as Lang);
    expect(getLang()).toBe('en');
    expect(DEFAULT_LANG).toBe('en');
  });
});

describe('resolveLang(saved, navLangs, explicit)', () => {
  it('English when nothing says otherwise', () => {
    expect(resolveLang(null, [], null)).toBe('en');
    expect(resolveLang(undefined, undefined)).toBe('en');
  });
  it('the browser: the first supported of navigator.languages, in its order; anything else is English', () => {
    expect(resolveLang(null, ['es-ES', 'en'])).toBe('es');
    expect(resolveLang(null, ['ru-RU'])).toBe('ru');
    expect(resolveLang(null, ['fr-FR', 'de'])).toBe('en');
    expect(resolveLang(null, ['fr-FR', 'ru', 'es'])).toBe('ru');
    expect(resolveLang(null, ['en-GB', 'es'])).toBe('en');
    expect(resolveLang(null, ['pt-BR', 'es-419'])).toBe('es');
  });
  it('a saved choice beats the browser', () => {
    expect(resolveLang('ru', ['es-ES'])).toBe('ru');
    expect(resolveLang('en', ['ru-RU'])).toBe('en');
    expect(resolveLang('xx', ['es'])).toBe('es');
  });
  it('?lang= beats both; an unsupported one is ignored', () => {
    expect(resolveLang('en', ['es'], 'ru')).toBe('ru');
    expect(resolveLang('ru', ['ru'], 'EN')).toBe('en');
    expect(resolveLang('ru', ['es'], 'fr')).toBe('ru');
    expect(resolveLang(null, ['es'], '')).toBe('es');
  });
  it('langOf reads the base of a tag', () => {
    expect(langOf('es-ES')).toBe('es');
    expect(langOf('ru_RU')).toBe('ru');
    expect(langOf(' EN ')).toBe('en');
    expect(langOf('eng')).toBeNull();
    expect(langOf(null)).toBeNull();
  });
});

describe('the saved choice never throws', () => {
  const throwing = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('SecurityError'); },
  } as unknown as Storage;
  it('reads null and writes nothing where storage throws (the gate sandbox) or is absent', () => {
    expect(readSavedLang(throwing)).toBeNull();
    expect(() => saveLang(throwing, 'ru')).not.toThrow();
    expect(readSavedLang(null)).toBeNull();
    expect(() => saveLang(null, 'ru')).not.toThrow();
  });
  it('round-trips through a working storage under canvas.lang, and drops what is not a language', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
    saveLang(s, 'es');
    expect(m.get('canvas.lang')).toBe('es');
    expect(readSavedLang(s)).toBe('es');
    m.set('canvas.lang', 'fr');
    expect(readSavedLang(s)).toBeNull();
  });
});

describe('resolveConfig: the wrapper language', () => {
  const loc = (q = '') => new URL(`http://h/_canvas/u/x/index.html${q}`) as unknown as Location;
  const none = { getElementById: () => null } as unknown as Document;
  const inline = (o: object) => ({ getElementById: () => ({ textContent: JSON.stringify(o) }) }) as unknown as Document;
  it('?lang= > saved > the browser > English', () => {
    expect(resolveConfig(loc(), none, false).lang).toBe('en');
    expect(resolveConfig(loc(), none, false, { languages: ['ru-RU'] }).lang).toBe('ru');
    expect(resolveConfig(loc(), none, false, { saved: 'es', languages: ['ru-RU'] }).lang).toBe('es');
    expect(resolveConfig(loc('?lang=ru'), none, false, { saved: 'en', languages: ['es'] }).lang).toBe('ru');
  });
  it('an inline lang (the deployment) is the default in place of the browser, below the saved choice and ?lang=', () => {
    expect(resolveConfig(loc(), inline({ lang: 'es' }), false, { languages: ['ru'] }).lang).toBe('es');
    expect(resolveConfig(loc(), inline({ lang: 'es' }), false, { saved: 'ru' }).lang).toBe('ru');
    expect(resolveConfig(loc('?lang=en'), inline({ lang: 'es' }), false).lang).toBe('en');
    expect(resolveConfig(loc(), inline({ lang: 'xx' }), false, { languages: ['ru'] }).lang).toBe('ru');
  });
});

describe('names and history in each language', () => {
  const users = (id: string) => ({
    ivan: { name: 'Iván Pérez', anonymous: false },
    dan: { name: 'Ana Torres', anonymous: false },
    'anon:v1': { name: 'Anónimo 4821', anonymous: true },
  } as Record<string, { name: string; anonymous: boolean }>)[id];

  it('the server\'s "Anónimo NNNN" reads in the UI language, the number kept; other names are untouched', () => {
    setLang('en');
    expect(localName('Anónimo 4821', true)).toBe('Anonymous 4821');
    expect(shortName('Anónimo 4821', true)).toBe('Anonymous 4821');
    expect(firstName('Anónimo 4821', true)).toBe('Anonymous 4821');
    expect(displayUser(users, 'anon:v1').name).toBe('Anonymous 4821');
    expect(displayUser(users, 'anon:1234').name).toBe('Anonymous 1234');
    expect(displayUser(users, 'anon:opaque-id').name).toBe('Anonymous');
    expect(localName('Anónimo 4821', false)).toBe('Anónimo 4821');
    expect(localName('Ana Torres', true)).toBe('Ana Torres');
    setLang('ru');
    expect(shortName('Anónimo 4821', true)).toBe('Аноним 4821');
    expect(initials('Anónimo 4821', true)).toBe('А');
    setLang('es');
    expect(shortName('Anónimo 4821', true)).toBe('Anónimo 4821');
    setLang('en');
  });

  it('history lines', () => {
    const move = { t: 0, by: 'dan', verb: 'move', shapeId: 's', shapeType: 'geo', geo: 'rectangle', owner: 'ivan' } as const;
    const anon = { t: 0, by: 'anon:v1', verb: 'create', shapeId: 's', shapeType: 'arrow' } as const;
    setLang('en');
    expect(describeHistory(move, users)).toBe('Ana moved a rectangle by Iván');
    expect(describeHistory(anon, users)).toBe('Anonymous 4821 added an arrow');
    setLang('ru');
    expect(describeHistory(move, users)).toBe('Ana переместил(а) прямоугольник (автор: Iván)');
    expect(describeHistory(anon, users)).toBe('Аноним 4821 добавил(а) стрелку');
    setLang('en');
  });

  it('the hover card bolds the author in any language', () => {
    const now = new Date(2026, 10, 9, 10, 20).getTime();
    const a = { createdBy: 'ivan', createdAt: new Date(2026, 10, 9, 10, 14).getTime(), updatedBy: 'dan', updatedAt: new Date(2026, 10, 9, 10, 16).getTime() };
    const s = { id: 's', type: 'geo', geo: 'rectangle' } as never;
    for (const [l, bold] of [
      ['en', '<b>Rectangle</b> · drawn by <b>Iván P.</b>'],
      ['es', '<b>Rectángulo</b> · dibujado por <b>Iván P.</b>'],
      ['ru', '<b>Прямоугольник</b> · автор: <b>Iván P.</b>'],
    ] as const) {
      setLang(l);
      expect(boldNames(hoverLines(s, a, users, now)[0], 'Iván P.'), l).toBe(bold);
    }
    setLang('en');
  });
});

// ------------------------------------------------------------------ the source scan

/**
 * A small lexer: the source without comments, each string or template literal replaced by a
 * marker `§n§` (a template's `${…}` expressions follow its marker, in parentheses, lexed the same
 * way). Regex literals are recognised, so a quote inside one does not start a string.
 */
interface Lit { text: string; template: boolean }
function lex(src: string): { code: string; lits: Lit[] } {
  const lits: Lit[] = [];
  let i = 0;
  const regexBefore = /[(,=:[!&|?{};+\-*%<>~^]$|(?:^|[^\w$])(?:return|typeof|case|of|in|do|else|void|yield|await)$/;
  const lastSig = (out: string) => out.replace(/\s+$/, '');
  function readString(q: string): string {
    let s = '';
    i++;
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') {
        s += src[i + 1] ?? '';
        i += 2;
      } else s += src[i++];
    }
    i++;
    return s;
  }
  function readTemplate(): string {
    // at the opening backtick
    i++;
    let text = '';
    const exprs: string[] = [];
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') {
        text += src[i + 1] ?? '';
        i += 2;
      } else if (src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        exprs.push(code('}'));
        i++; // the closing brace
      } else text += src[i++];
    }
    i++;
    lits.push({ text, template: true });
    return `§${lits.length - 1}§` + exprs.map((e) => ` (${e})`).join('');
  }
  function readRegex() {
    i++;
    let cls = false;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') i += 2;
      else {
        i++;
        if (c === '[') cls = true;
        else if (c === ']') cls = false;
        else if (c === '/' && !cls) break;
        else if (c === '\n') break;
      }
    }
    while (/[a-z]/i.test(src[i] ?? '')) i++;
  }
  /** Code until `stop` at depth 0 (the end of a template expression) or the end of the source. */
  function code(stop: string | null): string {
    let out = '';
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (stop && c === stop && depth === 0) return out;
      if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
      } else if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        i = end < 0 ? src.length : end + 2;
        out += ' ';
      } else if (c === '/' && (regexBefore.test(lastSig(out)) || lastSig(out) === '')) {
        readRegex();
        out += '/re/';
      } else if (c === '"' || c === "'") {
        lits.push({ text: readString(c), template: false });
        out += `§${lits.length - 1}§`;
      } else if (c === '`') {
        out += readTemplate();
      } else {
        if (c === '{' || c === '(' || c === '[') depth++;
        else if (c === '}' || c === ')' || c === ']') depth--;
        out += c;
        i++;
      }
    }
    return out;
  }
  const out = code(null);
  return { code: out, lits };
}

/** The end of the expression that starts at `from`: a `;`, a `,` or a closing bracket at depth 0, or a line that does not continue it. */
function exprEnd(code: string, from: number, stopAtComma: boolean): number {
  let depth = 0;
  for (let j = from; j < code.length; j++) {
    const c = code[j];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return j;
      depth--;
    } else if (depth === 0 && (c === ';' || (stopAtComma && c === ','))) return j;
    else if (depth === 0 && c === '\n') {
      const next = code.slice(j + 1).match(/^\s*(\S\S?)/)?.[1] ?? '';
      const prev = code.slice(from, j).trimEnd().slice(-1);
      if (!/^(\?|:|\.|\+|\|\||&&)/.test(next) && !/[=?:+|&,(]/.test(prev)) return j;
    }
  }
  return code.length;
}

/** The argument ranges of the call whose `(` is at `open`. */
function callArgs(code: string, open: number): [number, number][] {
  const args: [number, number][] = [];
  let depth = 0;
  let start = open + 1;
  for (let j = open + 1; j < code.length; j++) {
    const c = code[j];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        if (code.slice(start, j).trim()) args.push([start, j]);
        return args;
      }
      depth--;
    } else if (c === ',' && depth === 0) {
      args.push([start, j]);
      start = j + 1;
    }
  }
  return args;
}

const TEXT_ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'data-tip']);

/** Is this literal text for a person to read? Any accented or non-Latin letter, or two words or more with a space. `strict`: any word (document.title). */
function looksLikeText(text: string, strict: boolean): boolean {
  const words = text.match(/\p{L}{2,}/gu) ?? [];
  if (/[^\x00-\x7F]/.test(text) && /\p{L}/u.test(text.replace(/[\x00-\x7F]/g, ''))) return true;
  if (strict) return words.length > 0;
  return text.includes(' ') && words.length >= 2;
}

/** Literal UI text in `src`: string literals that reach the user through a text sink. */
export function scanSource(src: string): string[] {
  const { code, lits } = lex(src);
  const found: string[] = [];
  // a catalog key, t('app.live') / msg('app.live'), is not text
  const keys = new Set([...code.matchAll(/(?<![\w$.])(?:t|msg|has)\s*\(\s*§(\d+)§/g)].map((m) => Number(m[1])));
  const check = (from: number, to: number, sink: string, opts: { html?: boolean; strict?: boolean } = {}) => {
    for (const m of code.slice(from, to).matchAll(/§(\d+)§/g)) {
      if (keys.has(Number(m[1]))) continue;
      let text = lits[Number(m[1])].text;
      if (opts.html) text = text.replace(/<[^>]*>/g, ' ');
      if (looksLikeText(text, !!opts.strict)) found.push(`${sink}: ${JSON.stringify(lits[Number(m[1])].text)}`);
    }
  };
  const docTitle = new Set<number>();
  for (const m of code.matchAll(/\bdocument\.title\s*=(?!=)/g)) {
    docTitle.add(m.index! + 'document'.length);
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, false), 'document.title', { strict: true });
  }
  for (const m of code.matchAll(/\.(textContent|innerText|title|placeholder|ariaLabel|innerHTML|outerHTML)\s*=(?!=)/g)) {
    if (docTitle.has(m.index!)) continue;
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, false), m[1], { html: /HTML/.test(m[1]) });
  }
  for (const m of code.matchAll(/\.setAttribute\(\s*§(\d+)§\s*,/g)) {
    if (!TEXT_ATTRS.has(lits[Number(m[1])].text)) continue;
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, true), `setAttribute(${lits[Number(m[1])].text})`);
  }
  for (const m of code.matchAll(/(?:§(\d+)§|\b(title|placeholder|alt))\s*:(?!:)/g)) {
    const key = m[2] ?? lits[Number(m[1])].text;
    if (!TEXT_ATTRS.has(key)) continue;
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, true), `${key}:`);
  }
  for (const m of code.matchAll(/\b(toast|toastFn|alert|confirm|prompt|insertAdjacentText|createTextNode)\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    for (const [a, b] of callArgs(code, open)) check(a, b, `${m[1]}()`);
  }
  // h(tag, attrs, ...children): a child given as a literal
  for (const m of code.matchAll(/(?<![\w$.])h\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    for (const [a, b] of callArgs(code, open).slice(2)) if (/^\s*§\d+§\s*$/.test(code.slice(a, b))) check(a, b, 'h() child');
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'i18n') out.push(...sourceFiles(p));
    } else if (/\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('source scan: no UI text outside the catalogs', () => {
  it('finds literal text in every sink it knows', () => {
    const cases: [string, string][] = [
      ["el.textContent = 'Hola mundo';", 'textContent'],
      ['btn.title = "Open the panel";', 'title'],
      ["el.placeholder = 'Type here';", 'placeholder'],
      ["el.textContent = 'Añadir';", 'textContent'],
      ["el.textContent = 'Скрыть';", 'textContent'],
      ["el.innerHTML = '<b>Hello world</b>';", 'innerHTML'],
      ["el.setAttribute('aria-label', 'Close the panel');", 'setAttribute(aria-label)'],
      ["h('button', { class: 'btn', title: 'Open menu' });", 'title:'],
      ["h('button', { 'aria-label': `Zoom ${n} in` });", 'aria-label:'],
      ["h('span', { class: 'x' }, 'Some words here');", 'h() child'],
      ["h('span', {}, icon, 'Añadir');", 'h() child'],
      ["ed.toast('Saved it', 3000);", 'toast()'],
      ['alert(`Something ${x} failed`);', 'alert()'],
      ["confirm('Delete everything?')", 'confirm()'],
      ['document.title = `${title} · canvas`;', 'document.title'],
      ["el.textContent = on\n  ? 'Seguir a alguien'\n  : t('x');", 'textContent'],
    ];
    for (const [src, sink] of cases) {
      const found = scanSource(src);
      expect(found.length, src).toBe(1);
      expect(found[0].startsWith(`${sink}: `), `${src} -> ${found[0]}`).toBe(true);
    }
  });

  it('leaves alone what is not UI text (the false positives of a plain word scan included)', () => {
    const clean = [
      "el.textContent = 'part';",
      "el.textContent = 'side';",
      "test('the side panel goes over the page', () => { expect(x).toBe('over') });",
      "el.className = 'panel topleft';",
      "h('div', { class: 'btn small', 'data-testid': 'some test id' });",
      "h('span', { class: 'lbl-short lbl-word' }, msg('canvas.hide.short'));",
      "h('button', {}, '◇▾');",
      "h('span', {}, ' · ');",
      "el.title = c;",
      "el.textContent = `${Math.round(z * 100)}%`;",
      "count.textContent = n ? ` · ${n}` : '';",
      "followShort.textContent = '◉';",
      "svg.innerHTML = `<path d=\"${d}\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\"/>`;",
      "el.innerHTML = laser ? `<svg width=\"22\" class=\"dot\"><circle cx=\"11\"/></svg><span class=\"lbl\" style=\"background:${C}\"></span>` : '';",
      "// el.textContent = 'Hola mundo';",
      "/* toast('Some words here') */",
      "const q = s.replace(/[&<>\"']/g, (c) => c); el.textContent = q;",
      "ed.toast(t('app.export.failed', { error: String(err) }));",
      "ed.toast(`${t('app.share.copied')}: ${ed.cfg.shareUrl}`);",
      "document.title = t('app.docTitle', { title: x });",
      "el.setAttribute('data-testid', 'remote cursor here');",
      "const o = { title: string };",
      "el.setAttribute('transform', `translate(${x} ${y})`);",
    ];
    for (const src of clean) expect(scanSource(src), src).toEqual([]);
  });

  it('client/src has no UI text outside src/i18n', () => {
    const root = path.resolve(__dirname, '../src');
    const files = sourceFiles(root);
    expect(files.length).toBeGreaterThan(30);
    const found: string[] = [];
    for (const f of files) for (const hit of scanSource(fs.readFileSync(f, 'utf8'))) found.push(`${path.relative(root, f)}: ${hit}`);
    expect(found).toEqual([]);
  });
});
