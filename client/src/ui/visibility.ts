import type { Editor } from '../editor/editor';
import type { Audience } from '../collab/presence';
import { encodePath } from '../config';
import { t } from '../i18n';
import { h, msg } from './dom';
import { langSelect } from './lang';
import { decideVisibility, readLastUser, readPref, writeLastUser, writePref, type Visibility } from './canvas-pref';

/**
 * Canvas shown or hidden (ui/canvas-pref.ts decides which at load). Hidden, the artifact looks
 * like the original page; a small pill opens the canvas ("✏️ Canvas · 3": the annotations in the
 * room), says who else is viewing and annotating, links to the original (`?raw=1`, which the core
 * serves without the canvas) and has the language selector (ui/lang.ts). Its ✦ (or K) turns on the
 * hidden view's laser (Editor.setHiddenLaser), for this screen only; not on a device without hover.
 * Shown, the full editor, with "Hide canvas" in the top bar. The body carries `canvas-hidden` while
 * hidden, and `hidden-laser` while that laser is on.
 */
export interface VisibilityControl {
  /** Show or hide; `remember`: the user's choice (the toggle), kept for their next visits. */
  set(visible: boolean, remember: boolean): void;
  readonly initial: Visibility;
}

/**
 * "👁 5 viendo · 2 anotando": other people with the artifact open, and those of them with the canvas
 * shown (collab/presence.ts audienceOf: by person, never this user). Hidden when nobody else is here.
 * The pill and the top bar show the same text.
 */
export function audienceText(a: Audience): string {
  if (!a.viewing) return '';
  const viewing = t('audience.viewing', { n: a.viewing });
  return a.annotating ? `${viewing} · ${t('audience.annotating', { n: a.annotating })}` : viewing;
}

export function showAudience(el: HTMLElement, a: Audience, short?: HTMLElement) {
  el.hidden = a.viewing === 0;
  el.dataset.viewing = String(a.viewing);
  el.dataset.annotating = String(a.annotating);
  el.title = a.viewing ? t('audience.title', { v: a.viewing, a: a.annotating }) : '';
  el.setAttribute('aria-label', el.title);
  const full = audienceText(a);
  if (short) {
    (el.querySelector('.lbl-full') as HTMLElement).textContent = full;
    short.textContent = a.viewing ? t('audience.short', { n: a.viewing }) : '';
  } else el.textContent = full;
}

/** The plain artifact URL with `?raw=1`, or null when this page cannot know it. */
export function originalUrl(ed: Editor): string | null {
  const fromServer = ed.cfg.artifactUrl;
  let path: string | null = null;
  if (typeof fromServer === 'string' && fromServer.startsWith('/') && !fromServer.startsWith('//')) path = fromServer;
  else if (ed.links.artifactBase) path = ed.links.artifactBase + encodePath(ed.cfg.artifactPath);
  else if (ed.cfg.dev) path = ed.cfg.frameUrl;
  return path ? `${path}?raw=1` : null;
}

export function buildVisibility(ed: Editor, root: HTMLElement, storage: Storage | null, query: URLSearchParams): VisibilityControl {
  const initial = decideVisibility(query, readPref(storage, readLastUser(storage)));
  /** The visibility was chosen in this visit (a query parameter or the toggle): the identity does not change it. */
  let settled = initial.forced;
  /** A toggle made before the server said who the user is: remembered once it does. */
  let pendingChoice: boolean | null = null;

  const set = (visible: boolean, remember: boolean) => {
    if (remember) {
      settled = true;
      if (ed.me) writePref(storage, ed.me.id, visible);
      else pendingChoice = visible;
    }
    ed.setCanvasVisible(visible);
  };

  const count = h('span', { class: 'quiet-count', 'data-testid': 'canvas-count' });
  const pill = h('button', { class: 'quiet-pill', 'data-testid': 'canvas-show', title: msg('canvas.show'), 'aria-label': msg('canvas.show') },
    '✏️ ', h('span', { class: 'quiet-name' }, msg('canvas.pill')), count);
  pill.addEventListener('click', () => set(true, true));
  const laser = h('button', { class: 'quiet-laser', type: 'button', 'data-testid': 'canvas-laser', 'aria-pressed': 'false', title: msg('canvas.laser'), 'aria-label': msg('canvas.laser') }, '✦');
  laser.addEventListener('click', () => ed.setHiddenLaser(!ed.hiddenLaser));
  const people = h('span', { class: 'quiet-people', 'data-testid': 'canvas-people', hidden: true });
  const href = originalUrl(ed);
  const original = href ? h('a', { class: 'quiet-link', 'data-testid': 'canvas-original', href, rel: 'noreferrer' }, msg('canvas.original')) : null;
  // the language too: a first visit opens hidden, and the top bar's selector is not on screen then
  const bar = h('div', { class: 'quiet-bar', 'data-testid': 'canvas-quiet', role: 'toolbar' }, pill, laser, people, original, langSelect({ bar: true }));
  root.append(bar);

  const syncCount = () => {
    const n = ed.annotationCount();
    count.textContent = n ? ` · ${n}` : '';
  };
  const syncPeople = () => showAudience(people, ed.audience());
  const syncBody = () => document.body.classList.toggle('canvas-hidden', ed.hidden);
  const syncLaser = () => {
    laser.setAttribute('aria-pressed', String(ed.hiddenLaser));
    document.body.classList.toggle('hidden-laser', ed.hiddenLaser);
  };

  ed.on('doc', syncCount);
  ed.on('history', syncCount);
  ed.on('presence', syncPeople);
  ed.on('identity', syncPeople);
  ed.on('lang', syncPeople);
  ed.on('canvas', syncBody);
  ed.on('hiddenLaser', syncLaser);
  // the user is known: their own stored choice applies (unless this visit already decided)
  let knownUser: string | null = null;
  const onIdentity = () => {
    const id = ed.me?.id;
    if (!id || id === knownUser) return;
    knownUser = id;
    writeLastUser(storage, id);
    if (pendingChoice !== null) {
      writePref(storage, id, pendingChoice);
      pendingChoice = null;
    }
    if (settled) return;
    ed.setCanvasVisible(readPref(storage, id) === '1');
  };
  ed.on('identity', onIdentity);
  syncCount();
  syncPeople();
  if (!initial.visible) ed.setCanvasVisible(false);
  if (ed.me) onIdentity();
  syncBody();
  return { set, initial };
}
