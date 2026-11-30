import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { en } from '../src/i18n/en';
import { es } from '../src/i18n/es';
import { ru } from '../src/i18n/ru';
import {
  DEFAULT_LANG, LANGS, catalogs, formatMB, getLang, langOf, readSavedLang, resolveLang, saveLang, setLang, t, type Lang,
} from '../src/i18n';
import { resolveConfig } from '../src/config';
import { describeHistory, displayUser, firstName, formatTime, formatTimeVerbose, hoverLines, initials, localName, shortName } from '../src/model/people';
import { langFromOtherTab, langOnRestore, urlForLang } from '../src/ui/lang';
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
    // the name in apposition to a noun that takes the case: never declined (ru.ts, notes)
    expect(t('app.follow', { name: 'Ana' })).toBe('Следовать за участником Ana');
    expect(t('app.following', { name: 'Аноним 4821' })).toBe('Вы следуете за участником Аноним 4821');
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

describe('langFromOtherTab: a choice saved in another tab', () => {
  it('switches a page without ?lang= to it', () => {
    expect(langFromOtherTab('canvas.lang', 'ru', 'en', '')).toBe('ru');
    expect(langFromOtherTab('canvas.lang', 'es', 'en', '?room=x&canvas=1')).toBe('es');
  });
  it('leaves alone a page whose URL names its language with a valid ?lang=, whatever the case or region', () => {
    expect(langFromOtherTab('canvas.lang', 'ru', 'es', '?lang=es')).toBeNull();
    expect(langFromOtherTab('canvas.lang', 'ru', 'en', '?room=x&lang=EN')).toBeNull();
    expect(langFromOtherTab('canvas.lang', 'en', 'es', '?lang=es-ES')).toBeNull();
  });
  it('an invalid ?lang= does not count (resolveLang ignores it too)', () => {
    expect(langFromOtherTab('canvas.lang', 'ru', 'en', '?lang=fr')).toBe('ru');
    expect(langFromOtherTab('canvas.lang', 'ru', 'en', '?lang=')).toBe('ru');
  });
  it('ignores another key, a value that is no language, and the language the page already has', () => {
    expect(langFromOtherTab('other', 'ru', 'en', '')).toBeNull();
    expect(langFromOtherTab('canvas.lang', 'fr', 'en', '')).toBeNull();
    expect(langFromOtherTab('canvas.lang', null, 'en', '')).toBeNull();
    expect(langFromOtherTab('canvas.lang', 'en', 'en', '')).toBeNull();
  });
});

describe('urlForLang: the URL of a page switched to a language', () => {
  it('a valid ?lang= is rewritten to the new language, the rest of the query kept', () => {
    expect(urlForLang('?lang=es', 'ru')).toBe('?lang=ru');
    expect(urlForLang('?room=x&lang=EN&canvas=1', 'es')).toBe('?room=x&lang=es&canvas=1');
    expect(urlForLang('?lang=es-ES', 'es')).toBe('?lang=es');
  });
  it('an invalid ?lang= is removed, not rewritten (it would pin the tab to a language its URL never named)', () => {
    expect(urlForLang('?lang=fr', 'ru')).toBe('');
    expect(urlForLang('?room=x&lang=fr&canvas=1', 'ru')).toBe('?room=x&canvas=1');
    expect(urlForLang('?lang=', 'es')).toBe('');
  });
  it('leaves alone a URL without ?lang=, or one that already says the language', () => {
    expect(urlForLang('', 'ru')).toBeNull();
    expect(urlForLang('?room=x', 'ru')).toBeNull();
    expect(urlForLang('?lang=ru', 'ru')).toBeNull();
  });
});

describe('langOnRestore: a page shown again from the back/forward cache', () => {
  it('takes the saved choice made while it was frozen', () => {
    expect(langOnRestore(true, 'ru', 'en', '')).toBe('ru');
    expect(langOnRestore(true, 'es', 'ru', '?room=x')).toBe('es');
    // an invalid ?lang= does not count
    expect(langOnRestore(true, 'ru', 'en', '?lang=fr')).toBe('ru');
  });
  it('not on a fresh load, without a saved choice, with the same language, or with a valid ?lang=', () => {
    expect(langOnRestore(false, 'ru', 'en', '')).toBeNull();
    expect(langOnRestore(true, null, 'en', '')).toBeNull();
    expect(langOnRestore(true, 'en', 'en', '')).toBeNull();
    expect(langOnRestore(true, 'ru', 'es', '?lang=es')).toBeNull();
    expect(langOnRestore(true, 'ru', 'es', '?lang=ES-es')).toBeNull();
  });
});

describe('numbers and times in the UI language (Intl)', () => {
  it('sizes: the language\'s decimal mark and the catalog\'s unit', () => {
    const MiB = 1024 * 1024;
    setLang('en');
    expect(formatMB(MiB, 2)).toBe('1.00 MB');
    expect(formatMB(1.5 * MiB, 1)).toBe('1.5 MB');
    expect(formatMB(5 * MiB)).toBe('5 MB');
    setLang('es');
    expect(formatMB(MiB, 2)).toBe('1,00 MB');
    setLang('ru');
    expect(formatMB(1.5 * MiB, 1)).toBe('1,5 МБ');
    setLang('en');
  });

  it('times: today the time, yesterday "yesterday" and the time, else day and month in the language\'s order', () => {
    const now = new Date(2026, 10, 9, 10, 20).getTime();
    const today = new Date(2026, 10, 9, 10, 14).getTime();
    const yesterday = new Date(2026, 10, 8, 16, 5).getTime();
    const earlier = new Date(2026, 10, 3, 9, 7).getTime();
    setLang('en');
    expect(formatTime(today, now)).toMatch(/^10:14\s?AM$/u);
    expect(formatTimeVerbose(today, now)).toMatch(/^today 10:14\s?AM$/u);
    expect(formatTime(yesterday, now)).toMatch(/^yesterday 04:05\s?PM$/u);
    // month first in English
    expect(formatTime(earlier, now)).toMatch(/^11\/03,? 09:07\s?AM$/u);
    setLang('es');
    expect(formatTime(today, now)).toBe('10:14');
    expect(formatTimeVerbose(today, now)).toBe('hoy 10:14');
    expect(formatTime(yesterday, now)).toBe('ayer 16:05');
    // day first
    expect(formatTime(earlier, now)).toMatch(/^0?3\/11,? 0?9:07$/);
    expect(formatTimeVerbose(earlier, now)).toBe(formatTime(earlier, now));
    setLang('ru');
    expect(formatTime(today, now)).toBe('10:14');
    expect(formatTimeVerbose(today, now)).toBe('сегодня 10:14');
    expect(formatTime(yesterday, now)).toBe('вчера 16:05');
    expect(formatTime(earlier, now)).toMatch(/^03\.11,? 09:07$/);
    setLang('en');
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

  /**
   * Every history verb, as a whole line, in the three languages: a change to a verb, to `a.*` or to
   * `what.owned` changes a line here, so it is made on purpose. Russian puts `{what}` in the
   * accusative (`a.*`), so every ru verb must govern the accusative directly (ru.ts, the notes).
   */
  it('every verb line in en, es and ru, as decided (DO-33051 review round 3)', () => {
    const people = (id: string) => ({
      ana: { name: 'Ana Torres', anonymous: false },
      ivan: { name: 'Iván Pérez', anonymous: false },
      maria: { name: 'Мария Иванова', anonymous: false },
      'anon:v1': { name: 'Anónimo 4821', anonymous: true },
    } as Record<string, { name: string; anonymous: boolean }>)[id];
    const e = (by: string, verb: string, shapeType: string, extra: object = {}) => ({ t: 0, by, verb, shapeId: 's', shapeType, ...extra }) as never;
    const entries = [
      e('ana', 'create', 'geo', { geo: 'star' }),
      e('maria', 'create', 'draw', { highlight: true }),
      e('ivan', 'create', 'draw'),
      e('ana', 'create', 'text', { owner: 'ivan' }),
      e('ivan', 'move', 'line'),
      e('ana', 'resize', 'note', { owner: 'maria' }),
      e('maria', 'resize', 'geo', { geo: 'pentagon' }),
      e('ivan', 'rotate', 'arrow'),
      e('maria', 'edit', 'note'),
      e('ana', 'style', 'line', { owner: 'ivan' }),
      e('ivan', 'delete', 'draw', { highlight: true }),
      e('maria', 'order', 'geo', { geo: 'star' }),
      e('ivan', 'order', 'image', { owner: 'ana' }),
      e('ana', 'group', 'geo', { geo: 'rectangle' }),
      e('anon:v1', 'lock', 'frame'),
    ];
    const want: Record<Lang, string[]> = {
      en: [
        'Ana added a star',
        'Мария drew a highlight',
        'Iván drew a stroke',
        'Ana added a text box by Iván',
        'Iván moved a line',
        'Ana resized a note by Мария',
        'Мария resized a shape',
        'Iván rotated an arrow',
        'Мария edited a note',
        'Ana restyled a line by Iván',
        'Iván deleted a highlight',
        'Мария reordered a star',
        'Iván reordered an image by Ana',
        'Ana grouped a rectangle',
        'Anonymous 4821 locked a frame',
      ],
      es: [
        'Ana añadió una estrella',
        'Мария dibujó un resaltado',
        'Iván dibujó un trazo',
        'Ana añadió un texto de Iván',
        'Iván movió una línea',
        'Ana cambió el tamaño de una nota de Мария',
        'Мария cambió el tamaño de una forma',
        'Iván giró una flecha',
        'Мария editó una nota',
        'Ana cambió el estilo de una línea de Iván',
        'Iván borró un resaltado',
        'Мария reordenó una estrella',
        'Iván reordenó una imagen de Ana',
        'Ana agrupó un rectángulo',
        'Anónimo 4821 bloqueó un marco',
      ],
      ru: [
        'Ana добавил(а) звезду',
        'Мария нарисовал(а) маркерный штрих',
        'Iván нарисовал(а) штрих',
        'Ana добавил(а) текст (автор: Iván)',
        'Iván переместил(а) линию',
        'Ana масштабировал(а) стикер (автор: Мария)',
        'Мария масштабировал(а) фигуру',
        'Iván повернул(а) стрелку',
        'Мария отредактировал(а) стикер',
        'Ana отформатировал(а) линию (автор: Iván)',
        'Iván удалил(а) маркерный штрих',
        'Мария переместил(а) на другой слой звезду',
        'Iván переместил(а) на другой слой изображение (автор: Ana)',
        'Ana сгруппировал(а) прямоугольник',
        'Аноним 4821 заблокировал(а) рамку',
      ],
    };
    // every verb of the stamper is in the table
    const verbs = new Set(entries.map((x) => (x as { verb: string }).verb));
    expect([...verbs].sort()).toEqual(['create', 'delete', 'edit', 'group', 'lock', 'move', 'order', 'resize', 'rotate', 'style']);
    for (const l of LANGS) {
      setLang(l);
      expect(entries.map((x) => describeHistory(x, people)), l).toEqual(want[l]);
    }
    // the hover card of a highlighter stroke: "Маркер" (the tool's name), never "Выделение" (the selection)
    const now = new Date(2026, 10, 9, 10, 20).getTime();
    const a = { createdBy: 'maria', createdAt: new Date(2026, 10, 9, 10, 14).getTime(), updatedBy: 'ana', updatedAt: new Date(2026, 10, 9, 10, 16).getTime() };
    const hl = { id: 's', type: 'draw', highlight: true } as never;
    setLang('ru');
    expect(hoverLines(hl, a, people, now)).toEqual(['Маркер · автор: Мария И.', 'сегодня 10:14 · изменил(а) Ana T. 10:16']);
    expect(t('tool.highlight')).toBe('Маркер (⇧D)');
    expect(t('tool.select')).toBe('Выбор (V)');
    expect(Object.values(ru).some((v) => /выделени/i.test(v))).toBe(false);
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

/** Is this literal text for a person to read? Any word (two letters or more), or any accented or non-Latin letter. `html`: the text between the tags. */
function looksLikeText(text: string, html = false): boolean {
  if (html) text = text.replace(/<[^>]*>/g, ' ').replace(/&#?\w+;/g, ' ');
  return /\p{L}{2,}/u.test(text) || (/[^\x00-\x7F]/.test(text) && /\p{L}/u.test(text.replace(/[\x00-\x7F]/g, '')));
}

const KEYWORDS = new Set(['typeof', 'new', 'void', 'delete', 'await', 'yield', 'in', 'of', 'instanceof', 'true', 'false', 'null', 'undefined', 'this', 'return', 'case']);

/**
 * What makes up the value of the expression code[from, to): its string literals and the plain
 * identifiers in it, at the top of the expression or in grouping parentheses (a ternary's branches,
 * `a || 'b'`, a template's `${…}`), but not inside the arguments of a call (t('key'), join(', '), a
 * nested h() and its attributes), an object literal or an index, and not a literal compared with
 * `===` / `!==` or tested with `in` (typeof v === 'string').
 */
function valueParts(code: string, from: number, to: number): { lits: number[]; ids: string[] } {
  const lits: number[] = [];
  const ids: string[] = [];
  const stack: boolean[] = [];
  let hidden = 0;
  const before = (j: number) => code.slice(from, j).trimEnd();
  for (let j = from; j < to; j++) {
    const c = code[j];
    if (c === '(' || c === '[' || c === '{') {
      // a call (also generic: seg<Fill>(…)), an index or an object hides; a grouping parenthesis or an array does not
      const hides = c === '{' || /[\w$)\]]$|[\w$]\s*<[\w$.,\s|[\]<>]*>$/.test(before(j));
      stack.push(hides);
      if (hides) hidden++;
    } else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop()) hidden--;
    } else if (c === '§') {
      const m = /^§(\d+)§/.exec(code.slice(j, j + 12))!;
      j += m[0].length - 1;
      if (hidden) continue;
      const compared = /(?:[=!]==?|\bin|\bcase)$/.test(before(j - m[0].length + 1)) || /^\s*(?:[=!]==?|in\b)/.test(code.slice(j + 1, to));
      if (!compared) lits.push(Number(m[1]));
    } else if (/[A-Za-z_$]/.test(c) && !/[\w$]/.test(code[j - 1] ?? '')) {
      const id = /^[A-Za-z_$][\w$]*/.exec(code.slice(j, to))![0];
      // a plain name: not a property (a.b), and not called or reached into (f(), x.el, x[i])
      const prop = /\.$/.test(before(j));
      const used = /^\s*(?:\(|\.|\?\.|\[|<)/.test(code.slice(j + id.length, to));
      if (!hidden && !prop && !used && !KEYWORDS.has(id)) ids.push(id);
      j += id.length - 1;
    }
  }
  return { lits, ids };
}

/**
 * Literal UI text in `src`: string literals that reach the user through a text sink. Every sink
 * here is unambiguous (what it gets is read by a person), so any word counts: an `h()` child, a
 * `title` / `aria-label` / `data-tip` / `placeholder` / `alt` (attribute, property or h() attribute),
 * `dataset.tip`, `textContent` / `innerText` / `innerHTML` (the text between the tags), `append` /
 * `prepend` / `replaceChildren`, a toast, `alert` / `confirm` / `prompt`, `document.title`. A
 * variable given to a sink is followed one level: `const label = 'Share'; el.textContent = label`.
 */
export function scanSource(src: string): string[] {
  const { code, lits } = lex(src);
  const found: string[] = [];
  // a catalog key, t('app.live') / msg('app.live'), is not text
  const keys = new Set([...code.matchAll(/(?<![\w$.])(?:t|msg|has)\s*\(\s*§(\d+)§/g)].map((m) => Number(m[1])));
  // string variables, one level: const x = 'text' (or a ternary of texts); the names given to a sink are looked up here
  const vars = new Map<string, number[]>();
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=(?!=)/g)) {
    const from = m.index! + m[0].length;
    const { lits: l } = valueParts(code, from, exprEnd(code, from, true));
    if (l.length) vars.set(m[1], [...(vars.get(m[1]) ?? []), ...l]);
  }
  const check = (from: number, to: number, sink: string, opts: { html?: boolean } = {}) => {
    const parts = valueParts(code, from, to);
    const hits = [...parts.lits.map((n) => ({ n, via: '' }))];
    for (const id of parts.ids) for (const n of vars.get(id) ?? []) hits.push({ n, via: ` (via ${id})` });
    for (const { n, via } of hits) {
      if (keys.has(n)) continue;
      if (looksLikeText(lits[n].text, opts.html)) found.push(`${sink}: ${JSON.stringify(lits[n].text)}${via}`);
    }
  };
  const docTitle = new Set<number>();
  for (const m of code.matchAll(/\bdocument\.title\s*=(?!=)/g)) {
    docTitle.add(m.index! + 'document'.length);
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, false), 'document.title');
  }
  for (const m of code.matchAll(/\.(textContent|innerText|title|placeholder|ariaLabel|alt|innerHTML|outerHTML|dataset\.tip)\s*=(?!=)/g)) {
    if (docTitle.has(m.index!)) continue;
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, false), m[1], { html: /HTML/.test(m[1]) });
  }
  for (const m of code.matchAll(/\.setAttribute\(\s*§(\d+)§\s*,/g)) {
    if (!TEXT_ATTRS.has(lits[Number(m[1])].text)) continue;
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, true), `setAttribute(${lits[Number(m[1])].text})`);
  }
  // an attribute in an object (h()'s attributes): title: …, 'aria-label': …, 'data-tip': …
  for (const m of code.matchAll(/(?:§(\d+)§|\b(title|placeholder|alt))\s*:(?!:)/g)) {
    const key = m[2] ?? lits[Number(m[1])].text;
    if (!TEXT_ATTRS.has(key)) continue;
    const from = m.index! + m[0].length;
    check(from, exprEnd(code, from, true), `${key}:`);
  }
  // calls whose arguments are text: all of them (insertAdjacent*: the second)
  for (const m of code.matchAll(/(?<![\w$])(toast|toastFn|alert|confirm|prompt|createTextNode|insertAdjacentText|insertAdjacentHTML|append|prepend|replaceChildren)\s*\(/g)) {
    // URLSearchParams / FormData / Headers .append(name, value) take no text
    if (m[1] === 'append' && /(?:params|searchParams|query|form|formData|fd|headers)\s*\.\s*$/i.test(code.slice(Math.max(0, m.index! - 40), m.index!))) continue;
    const open = m.index! + m[0].length - 1;
    const args = callArgs(code, open);
    for (const [a, b] of /^insertAdjacent/.test(m[1]) ? args.slice(1) : args) check(a, b, `${m[1]}()`, { html: m[1] === 'insertAdjacentHTML' });
  }
  // h(tag, attrs, ...children): a literal anywhere in a child (a ternary's branches, a template)
  for (const m of code.matchAll(/(?<![\w$.])h\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    for (const [a, b] of callArgs(code, open).slice(2)) check(a, b, 'h() child');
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
    // [source, the sink, how many literals]
    const cases: [string, string, number?][] = [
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
      // one word is text too in a sink that only takes text (the review's 11 injections, DO-33051)
      ["h('button', { class: 'btn' }, 'Share');", 'h() child'],
      ["h('button', { class: 'btn', title: 'Export' });", 'title:'],
      ["el.textContent = 'Share';", 'textContent'],
      ["el.textContent = 'part';", 'textContent'],
      ["h('button', {}, on ? 'Follow someone' : 'Stop following');", 'h() child', 2],
      ["h('span', {}, on ? t('app.follow.stop') : 'Follow');", 'h() child'],
      ["h('span', {}, `Following ${x} now`);", 'h() child'],
      ["h('span', {}, icon, (busy && 'Working'));", 'h() child'],
      ["el.append('Share');", 'append()'],
      ["el.prepend(icon, ' Share');", 'prepend()'],
      ["el.replaceChildren('Share');", 'replaceChildren()'],
      ["el.dataset.tip = 'Pencil';", 'dataset.tip'],
      ["h('button', { 'data-tip': 'Pencil' });", 'data-tip:'],
      ["el.setAttribute('data-tip', 'Pencil');", 'setAttribute(data-tip)'],
      ["el.ariaLabel = 'Close';", 'ariaLabel'],
      ["alert('Oops');", 'alert()'],
      ["document.title = 'Canvas';", 'document.title'],
      ["el.insertAdjacentText('beforeend', 'Share');", 'insertAdjacentText()'],
      // a variable given to a sink, one level
      ["const label = 'Share';\nel.textContent = label;", 'textContent'],
      ["const label = on ? 'Follow' : 'Stop following';\nh('b', {}, label);", 'h() child', 2],
      ["let tip: string = 'Pencil';\nh('button', { title: tip });", 'title:'],
    ];
    for (const [src, sink, n = 1] of cases) {
      const found = scanSource(src);
      expect(found.length, `${src} -> ${JSON.stringify(found)}`).toBe(n);
      for (const f of found) expect(f.startsWith(`${sink}: `), `${src} -> ${f}`).toBe(true);
    }
  });

  it('leaves alone what is not UI text (the false positives of a plain word scan included)', () => {
    const clean = [
      // words in test code are no UI text, and the scan reads client/src only (sourceFiles)
      "test('the side panel goes over the page', () => { expect(x).toBe('over') });",
      "const kind = 'part'; el.dataset.side = 'side';",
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
      // a nested h()'s attributes, a call's arguments, a comparison: not the child's text
      "h('div', {}, h('span', { class: 'lbl-full', title: msg('app.lang') }), ' ');",
      "h('span', {}, String(n).padStart(2, '0'), names.join(', '));",
      "el.append(typeof c === 'string' ? document.createTextNode(c) : c);",
      "h('span', { title: typeof v === 'string' ? v : '' });",
      "url.searchParams.append('lang', l);",
      "el.insertAdjacentText('beforeend', s);",
      "const cls = 'panel topleft';\nel.className = cls;\nel.textContent = t('app.live');",
      "const key = 'app.live';\nel.textContent = t(key);",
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
