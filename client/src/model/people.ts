import { getLang, has, t } from '../i18n';
import { personColor } from './colors';
import type { Attribution, HistoryEntry, Shape, ShapeType, GeoKind, UserInfo } from './types';

/**
 * The name to show. The server names an anonymous visitor "Anónimo NNNN" on the wire and in the
 * document (docs/protocol.md; server/src/identity.ts), whatever the UI language: here it reads
 * "Anonymous 4821" / "Anónimo 4821" / "Аноним 4821", the number kept. Other names are shown as given.
 */
export function localName(name: string, anonymous = false): string {
  if (!anonymous) return name;
  const m = /^Anónimo(?: (\d+))?$/.exec(name);
  if (!m) return name;
  return m[1] ? t('people.anon', { n: m[1] }) : t('people.anon.bare');
}

/** "Ana Torres" -> "Ana T."; anonymous pseudonyms (in the UI language) and single names stay whole. */
export function shortName(name: string, anonymous = false): string {
  if (anonymous) return localName(name, true);
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name;
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

/** First name for history lines ("Ana moved…"). */
export function firstName(name: string, anonymous = false): string {
  if (anonymous) return localName(name, true);
  return name.trim().split(/\s+/)[0] || name;
}

export function displayUser(users: (id: string) => UserInfo | undefined, id: string): { name: string; anonymous: boolean; color: string } {
  const u = users(id);
  if (u) return { name: localName(u.name, u.anonymous), anonymous: u.anonymous, color: u.color || personColor(id, u.anonymous) };
  const anon = id.startsWith('anon:');
  // anonymous ids are opaque (anon:<visitor id>); only a legacy anon:NNNN carries the number
  const name = anon ? (/^anon:\d{4}$/.test(id) ? t('people.anon', { n: id.slice(5) }) : t('people.anon.bare')) : id || '?';
  return { name, anonymous: anon, color: personColor(id, anon) };
}

export function shapeTypeLabel(type: ShapeType, geo?: GeoKind, highlight?: boolean): string {
  if (type === 'geo') return geo && has(`geo.${geo}`) ? t(`geo.${geo}` as never) : t('geo.rectangle');
  if (type === 'draw' && highlight) return t('shape.highlight');
  return t(`shape.${type}` as never);
}

export function shapeArticle(type: ShapeType, geo?: GeoKind, highlight?: boolean): string {
  if (type === 'geo') {
    const k = `a.geo.${geo}`;
    return has(k) ? t(k) : t('a.geo');
  }
  if (type === 'draw' && highlight) return t('a.highlight');
  return t(`a.${type}` as never);
}

/** One Intl.DateTimeFormat per language and kind: building one costs far more than using it, and the history formats every line. */
const FORMATS = {
  time: { hour: '2-digit', minute: '2-digit' },
  date: { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
const formatters = new Map<string, Intl.DateTimeFormat>();
function dateFormat(kind: keyof typeof FORMATS): Intl.DateTimeFormat {
  const k = `${getLang()} ${kind}`;
  let f = formatters.get(k);
  if (!f) formatters.set(k, (f = new Intl.DateTimeFormat(getLang(), FORMATS[kind])));
  return f;
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/**
 * When, in the UI language (Intl, the locale of getLang()): the time today ("10:14 AM" / "10:14"),
 * "yesterday" and the time, else the day and month in the language's order and the time
 * (en "11/08, 10:14 AM", es "8/11, 10:14", ru "08.11, 10:14").
 */
export function formatTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  if (sameDay(d, new Date(now))) return dateFormat('time').format(d);
  if (sameDay(d, new Date(now - 86400000))) return `${t('history.yesterday')} ${dateFormat('time').format(d)}`;
  return dateFormat('date').format(d);
}

/** formatTime with "today" before a time of today. */
export function formatTimeVerbose(ts: number, now = Date.now()): string {
  const s = formatTime(ts, now);
  return sameDay(new Date(ts), new Date(now)) ? `${t('history.today')} ${s}` : s;
}

export function describeHistory(e: HistoryEntry, users: (id: string) => UserInfo | undefined): string {
  const who = displayUser(users, e.by);
  let what = shapeArticle(e.shapeType, e.geo, e.highlight);
  if (e.owner && e.owner !== e.by) {
    const o = displayUser(users, e.owner);
    what = t('what.owned', { what, owner: firstName(o.name, o.anonymous) });
  }
  const key = e.verb === 'create' && e.shapeType === 'draw' ? 'verb.create.draw' : (`verb.${e.verb}` as const);
  return t(key as never, { who: firstName(who.name, who.anonymous), what });
}

/** "Rectangle · drawn by Iván P." / "today 10:14 · edited by Ana T. 10:16" */
export function hoverLines(s: Shape, a: Attribution | undefined, users: (id: string) => UserInfo | undefined, now = Date.now()): [string, string] {
  const type = shapeTypeLabel(s.type, s.type === 'geo' ? s.geo : undefined, s.type === 'draw' ? s.highlight : undefined);
  if (!a) return [type, ''];
  const c = displayUser(users, a.createdBy);
  const line1 = t('hover.drawnBy', { type, name: shortName(c.name, c.anonymous) });
  let line2 = formatTimeVerbose(a.createdAt, now);
  if (a.updatedBy && (a.updatedBy !== a.createdBy || a.updatedAt - a.createdAt > 60000)) {
    const u = displayUser(users, a.updatedBy);
    line2 = t('hover.editedBy', { time: line2, name: shortName(u.name, u.anonymous), time2: formatTime(a.updatedAt, now) });
  }
  return [line1, line2];
}

export function initials(name: string, anonymous: boolean): string {
  if (anonymous) return t('people.anon.bare').charAt(0).toUpperCase();
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase() || '?';
}
