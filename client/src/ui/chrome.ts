import type { Editor } from '../editor/editor';
import { t, type MessageKey } from '../i18n';
import { COLOR_ORDER, strokeColor } from '../model/colors';
import { describeHistory, displayUser, firstName, formatTime, initials, localName, shortName } from '../model/people';
import { GEO_KINDS, type Arrowheads, type Dash, type Fill, type Font, type GeoKind, type Size } from '../model/types';
import { people, peers } from '../collab/presence';
import type { ToolId } from '../tools/tools';
import { Minimap } from '../render/minimap';
import { download, exportCanvas, type ExportFormat, type ExportScope } from '../export/export';
import { geoOutline } from '../geometry/geo';
import { polyPath } from '../render/shapeSvg';
import { clear, h, installPopoverDismiss, msg, type Msg } from './dom';
import { langSelect } from './lang';
import { buildPresentation, startPresentation, stopPresentation } from './present';
import { showAudience, type VisibilityControl } from './visibility';

/** Builds the panels of the approved mockup around the canvas and keeps them in sync. */
export function buildChrome(ed: Editor, root: HTMLElement, visibility?: VisibilityControl) {
  installPopoverDismiss();
  const toastEl = h('div', { class: 'toast', 'data-testid': 'toast', role: 'status' });
  root.append(toastEl);
  let toastTimer = 0;
  ed.toastFn = (msg, ms = 2600) => {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), ms);
  };

  // The three bottom panels share one flex row (zoom | toolbar | minimap) so they can
  // never overlap at narrow desktop widths (1280): the centered toolbar used to collide
  // with the zoom panel there.
  const bottomRow = h('div', { class: 'bottomrow' });
  bottomRow.append(bottomLeft(ed), toolbar(ed), minimapPanel(ed));

  const people = peoplePanel(ed);
  const style = stylePanel(ed);
  const right = topRight(ed, visibility);
  // the top-left bar keeps clear of the top-right one at any width and in any language: its title
  // takes what is left (styles.css, --topright-w; a phone puts the right bar on a row of its own)
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => root.style.setProperty('--topright-w', `${Math.ceil(right.getBoundingClientRect().width)}px`)).observe(right);
  }
  root.append(
    topLeft(ed),
    right,
    people,
    style,
    ...autoHideSides(ed, people, style),
    bottomRow,
    banner(ed),
  );
  buildPresentation(ed, root);
}

// ------------------------------------------------------------------ top left: title, live, annotations

function topLeft(ed: Editor): HTMLElement {
  const title = h('span', { class: 'title', 'data-testid': 'title' });
  const live = h('span', { class: 'pill', 'data-testid': 'live' });
  // a phone shows the toggle as 👁 / 🙈 (its label in aria-label and title): the bar keeps room for the title and the language
  const annFull = h('span', { class: 'lbl-full' });
  const annShort = h('span', { class: 'lbl-short', 'aria-hidden': 'true' });
  const annBtn = h('button', { class: 'pill pill-btn', id: 'ann-toggle', 'data-testid': 'annotations-toggle', 'aria-haspopup': 'true' }, annFull, annShort);
  const menu = h('div', { class: 'popover', 'data-owner': 'ann-toggle', role: 'menu' });
  const panelsBtn = h('button', { class: 'pill pill-btn panels-btn', title: msg('app.panels.people'), 'aria-label': msg('app.panels.people'), onclick: () => document.body.classList.toggle('panels-open') }, '☰');
  const renderMenu = () => {
    clear(menu);
    menu.append(
      h('button', { class: 'menu-item', 'data-testid': 'annotations-show', onclick: () => { ed.setAnnotationsVisible(true); menu.classList.remove('open'); } }, t('app.annotations.show')),
      h('button', { class: 'menu-item', 'data-testid': 'annotations-hide', onclick: () => { ed.setAnnotationsVisible(false); menu.classList.remove('open'); } }, t('app.annotations.hide')),
    );
  };
  annBtn.addEventListener('click', () => {
    renderMenu();
    menu.classList.toggle('open');
  });
  // a language chosen while the menu is open (in another tab): its items in the new one
  ed.on('lang', () => {
    if (menu.classList.contains('open')) renderMenu();
  });
  const update = () => {
    title.textContent = ed.frame.title || ed.cfg.title || ed.cfg.artifactPath || t('app.untitled');
    document.title = t('app.docTitle', { title: title.textContent });
    const s = ed.status;
    live.className = 'pill' + (s === 'synced' || s === 'connected' ? ' live' : ' off');
    live.textContent = ed.readOnly && ed.me ? t('app.readonly') : s === 'synced' || s === 'connected' ? t('app.live') : s === 'connecting' ? t('app.connecting') : t('app.offline');
    live.dataset.status = s;
    const ann = ed.annotationsVisible ? t('app.annotations.visible') : t('app.annotations.hidden');
    annFull.textContent = `${ann} ▾`;
    annShort.textContent = `${ed.annotationsVisible ? '👁' : '🙈'} ▾`;
    annBtn.title = ann;
    annBtn.setAttribute('aria-label', ann);
  };
  ed.on('status', update);
  ed.on('visibility', update);
  ed.on('identity', update);
  ed.on('notice', update);
  ed.on('lang', update);
  update();
  return h('div', { class: 'panel topleft' }, panelsBtn, title, live, h('span', { class: 'anchor' }, annBtn, menu), langSelect());
}

// ------------------------------------------------------------------ top right: avatars, follow, present, share, export

/** A desktop's top bar shows the first 6 people, this user included, and "+N" for the rest. */
const DESKTOP_AVATARS = 6;
/**
 * A phone's top bar shows 3 of the others (not this user) and a "+N" chip that names the rest, so
 * the row fits the screen and "Presentar" is never cut; the audience count next to it adds up the same.
 */
const PHONE_AVATARS = 3;

function topRight(ed: Editor, visibility?: VisibilityControl): HTMLElement {
  const avatars = h('div', { class: 'avatars', 'data-testid': 'avatars' });
  // who else is here, as on the hidden canvas's pill: "👁 5 viendo · 2 anotando" ("👁 5" on a phone)
  const audienceShort = h('span', { class: 'lbl-short' });
  const audience = h('span', { class: 'audience', 'data-testid': 'audience', hidden: true }, h('span', { class: 'lbl-full' }), audienceShort);
  // the canvas off: the artifact as the plain page, with a pill to bring the canvas back (ui/visibility.ts)
  // the narrowest phones show it as an icon (styles.css, max-width 380px), as the people panel's 🙈
  const hideBtn = h('button', { class: 'btn', 'data-testid': 'canvas-hide', title: msg('canvas.hide'), 'aria-label': msg('canvas.hide') },
    h('span', { class: 'lbl-full' }, msg('canvas.hide')), h('span', { class: 'lbl-short lbl-word' }, msg('canvas.hide.short')),
    h('span', { class: 'lbl-icon', 'aria-hidden': 'true' }, '🙈'));
  hideBtn.addEventListener('click', () => (visibility ? visibility.set(false, true) : ed.setCanvasVisible(false)));
  // a phone shows the follow button as an icon (its label in aria-label and title): the row must fit
  const followFull = h('span', { class: 'lbl-full' });
  const followShort = h('span', { class: 'lbl-short', 'aria-hidden': 'true' });
  const followBtn = h('button', { class: 'btn', id: 'follow-btn', 'data-testid': 'follow' }, followFull, followShort);
  const followMenu = h('div', { class: 'popover', 'data-owner': 'follow-btn', role: 'menu' });
  // the button says what presenting does: fullscreen with the laser, and the others follow
  const presentBtn = h('button', { class: 'btn primary', 'data-testid': 'present', title: msg('app.present.title') });
  const shareBtn = h('button', { class: 'btn', 'data-testid': 'share', 'aria-label': msg('app.share') },
    h('span', { class: 'lbl-full' }, msg('app.share')), h('span', { class: 'lbl-short' }, '⤴'));
  const exportBtn = h('button', { class: 'btn', id: 'export-btn', 'data-testid': 'export', 'aria-label': msg('app.export') },
    h('span', { class: 'lbl-full' }, msg('app.export')), h('span', { class: 'lbl-short' }, '⤓'));
  const exportMenu = h('div', { class: 'popover right', 'data-owner': 'export-btn', role: 'menu' });

  const others = () => {
    if (!ed.conn) return [];
    const seen = new Map<string, { id: string; name: string; anonymous: boolean; color: string }>();
    for (const p of peers(ed.conn.awareness)) {
      const u = p.state.user!;
      if (u.id !== ed.me?.id && !seen.has(u.id)) seen.set(u.id, u);
    }
    return [...seen.values()];
  };

  const update = () => {
    clear(avatars);
    const ppl = ed.conn ? people(ed.conn.awareness) : [];
    // Both stacks are built on every presence change, so their "+N" stays right as people come
    // and go; the stylesheet shows the one for the width (desk-only / phone-only), rotation included.
    const notMe = ppl.filter((p) => p.id !== ed.me?.id);
    const onPhone = new Set(notMe.slice(0, PHONE_AVATARS).map((p) => p.id));
    ppl.forEach((p, i) => {
      const desk = i < DESKTOP_AVATARS;
      const phone = onPhone.has(p.id);
      if (!desk && !phone) return;
      const av = h('button', { class: 'av' + (desk ? '' : ' phone-only') + (phone ? '' : ' desk-only'), style: `background:${p.color}`, title: localName(p.name, p.anonymous) + (p.id === ed.me?.id ? ` ${t('app.you')}` : ''), 'data-user': p.name },
        initials(p.name, p.anonymous));
      if (p.id !== ed.me?.id) av.addEventListener('click', () => ed.follow(p.id));
      avatars.append(av);
    });
    if (ppl.length > DESKTOP_AVATARS) avatars.append(h('span', { class: 'av more desk-only' }, `+${ppl.length - DESKTOP_AVATARS}`));
    const rest = notMe.slice(PHONE_AVATARS);
    if (rest.length) {
      // the people it stands for, in its label; the full list is the people panel, which it opens
      const label = t('app.avatars.more', { n: rest.length, names: rest.map((p) => localName(p.name, p.anonymous)).join(', ') });
      avatars.append(h('button', { class: 'av more phone-only', 'data-testid': 'avatars-more', title: label, 'aria-label': label,
        onclick: () => document.body.classList.add('panels-open') }, `+${rest.length}`));
    }
    const o = others();
    const following = ed.followingUserId ? displayUser((u) => ed.doc.user(u), ed.followingUserId) : null;
    const followed = o.find((x) => x.id === ed.followingUserId);
    const followingName = followed ? localName(followed.name, followed.anonymous) : following?.name ?? null;
    if (ed.followingUserId) {
      followFull.textContent = t('app.follow.stop');
      followShort.textContent = '◉';
      followBtn.classList.add('on');
      followBtn.title = t('app.following', { name: followingName ?? '' });
    } else {
      followBtn.classList.remove('on');
      followFull.textContent = o.length === 1 ? t('app.follow', { name: firstName(o[0].name, o[0].anonymous) }) : t('app.follow.none');
      followShort.textContent = '◎';
      followBtn.title = followFull.textContent;
    }
    followBtn.setAttribute('aria-label', followFull.textContent ?? '');
    followBtn.disabled = !o.length && !ed.followingUserId;
    showAudience(audience, ed.audience(), audienceShort);
    presentBtn.textContent = ed.presenting ? t('app.present.stop') : t('app.present');
    presentBtn.classList.toggle('on', ed.presenting);
  };
  // the people to follow, by name ("Anonymous 4821" is in the UI language)
  const renderFollowMenu = (o: ReturnType<typeof others>) => {
    clear(followMenu);
    for (const p of o) {
      followMenu.append(h('button', { class: 'menu-item', onclick: () => { ed.follow(p.id); followMenu.classList.remove('open'); } },
        h('span', { class: 'dot', style: `background:${p.color}` }), ` ${localName(p.name, p.anonymous)}`));
    }
  };
  followBtn.addEventListener('click', () => {
    if (ed.followingUserId) {
      ed.stopFollowing();
      return;
    }
    const o = others();
    if (o.length === 1) {
      ed.follow(o[0].id);
      return;
    }
    renderFollowMenu(o);
    followMenu.classList.toggle('open');
  });
  ed.on('lang', () => {
    if (followMenu.classList.contains('open')) renderFollowMenu(others());
  });
  // fullscreen needs this click: startPresentation asks for it inside the gesture
  presentBtn.addEventListener('click', () => (ed.presenting ? stopPresentation(ed) : startPresentation(ed)));
  shareBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(ed.cfg.shareUrl);
    } catch {
      /* clipboard may be unavailable (http); still show the link */
    }
    ed.toast(`${t('app.share.copied')}: ${ed.cfg.shareUrl}`);
  });
  const items: [MessageKey, ExportFormat, ExportScope][] = [
    ['app.export.pngView', 'png', 'view'],
    ['app.export.pngFull', 'png', 'full'],
    ['app.export.pdfView', 'pdf', 'view'],
    ['app.export.pdfFull', 'pdf', 'full'],
  ];
  for (const [key, fmt, scope] of items) {
    exportMenu.append(h('button', {
      class: 'menu-item', 'data-testid': `export-${fmt}-${scope}`,
      onclick: async () => {
        exportMenu.classList.remove('open');
        ed.toast(t('app.export.working'));
        try {
          const { blob, filename, artifact } = await exportCanvas(ed, fmt, scope);
          download(blob, filename);
          // the file is there, but say what it lacks: a silent export with no page is a wrong export
          if (artifact === 'missing') ed.toast(t('app.export.noArtifact'), 8000);
          else if (artifact === 'partial') ed.toast(t('app.export.partial'), 8000);
        } catch (err) {
          ed.toast(t('app.export.failed', { error: String((err as Error)?.message ?? err) }));
        }
      },
    }, msg(key)));
  }
  exportBtn.addEventListener('click', () => exportMenu.classList.toggle('open'));
  ed.on('presence', update);
  ed.on('follow', update);
  ed.on('present', update);
  ed.on('identity', update);
  ed.on('lang', update);
  update();
  return h('div', { class: 'panel topright' }, hideBtn, avatars, audience,
    h('span', { class: 'anchor' }, followBtn, followMenu), presentBtn, shareBtn,
    h('span', { class: 'anchor' }, exportBtn, exportMenu));
}

// ------------------------------------------------------------------ side panels: shown at their edge

/** The pointer this close to the left or right edge of the screen brings that side's panel. */
export const EDGE_PX = 24;
/** A side panel goes this long after the pointer left it (or its edge). */
export const SIDE_HIDE_MS = 1000;

/**
 * A desktop shows the page edge to edge: the side panels (who is here and drew, on the left; the
 * style, on the right) are hidden and overlay the page when they show. A side shows when the mouse
 * comes within EDGE_PX of its screen edge or over its handle (a thin tab at the edge), stays while
 * the pointer is on it, and goes SIDE_HIDE_MS after the pointer left. A tap (or click) on a handle
 * toggles that side, for touch screens. The style panel also shows while shapes are selected, so a
 * selection can be styled at once. A phone keeps its ☰ drawers (styles.css): the handles and the
 * edge do nothing there. Presentation mode and the hidden canvas hide both, as before.
 */
function autoHideSides(ed: Editor, left: HTMLElement, right: HTMLElement): HTMLElement[] {
  interface Side { panel: HTMLElement; handle: HTMLElement; hovered: boolean; pinned: boolean; timer: number }
  const mk = (panel: HTMLElement, side: 'left' | 'right'): Side => ({
    panel,
    handle: h('button', { class: `edge-handle ${side}`, 'data-testid': `edge-${side}`, type: 'button',
      title: msg(side === 'left' ? 'app.panels.left' : 'app.panels.right'), 'aria-label': msg(side === 'left' ? 'app.panels.left' : 'app.panels.right'), 'aria-expanded': 'false' }),
    hovered: false, pinned: false, timer: 0,
  });
  const L = mk(left, 'left');
  const R = mk(right, 'right');
  const desktop = () => window.innerWidth > 760;
  const wanted = (s: Side) => s.hovered || s.pinned || (s === R && ed.selection.size > 0);
  const set = (s: Side, on: boolean) => {
    s.panel.classList.toggle('shown', on);
    s.handle.classList.toggle('open', on);
    s.handle.setAttribute('aria-expanded', String(on));
  };
  const show = (s: Side) => {
    clearTimeout(s.timer);
    s.timer = 0;
    set(s, true);
  };
  const hideSoon = (s: Side) => {
    clearTimeout(s.timer);
    s.timer = window.setTimeout(() => {
      s.timer = 0;
      if (!wanted(s)) set(s, false);
    }, SIDE_HIDE_MS);
  };
  /** The pointer came to the edge (or the handle): show, and go unless it moves onto the panel. */
  const reveal = (s: Side) => {
    show(s);
    if (!wanted(s)) hideSoon(s);
  };
  for (const s of [L, R]) {
    s.panel.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse' || !s.panel.classList.contains('shown')) return;
      s.hovered = true;
      show(s);
    });
    s.panel.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      s.hovered = false;
      hideSoon(s);
    });
    s.handle.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse' && !e.buttons) reveal(s);
    });
    // a tap (or a click) toggles the side and keeps it until the next one
    s.handle.addEventListener('click', () => {
      s.pinned = !s.pinned;
      if (s.pinned) show(s);
      else {
        s.hovered = false;
        set(s, wanted(s));
      }
    });
  }
  // near an edge, with no button pressed (not while drawing a stroke there)
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || e.buttons || !desktop() || document.body.classList.contains('present-mode')) return;
    if (e.clientX <= EDGE_PX) reveal(L);
    else if (e.clientX >= window.innerWidth - EDGE_PX) reveal(R);
  }, { passive: true, capture: true });
  // the style panel while something is selected (to style it), then as usual
  ed.on('selection', () => {
    if (ed.selection.size) show(R);
    else if (!wanted(R)) hideSoon(R);
  });
  return [L.handle, R.handle];
}

// ------------------------------------------------------------------ left: who drew + history

function peoplePanel(ed: Editor): HTMLElement {
  // who else is here now, viewers apart from annotators (collab/presence.ts audienceOf)
  const here = h('div', { class: 'rows', 'data-testid': 'here-now' });
  const renderHere = () => {
    clear(here);
    const a = ed.audience();
    if (!a.members.length) here.append(h('div', { class: 'empty' }, t('people.now.empty')));
    for (const m of a.members) {
      const kind = m.annotating ? 'annotating' : 'viewing';
      here.append(h('div', { class: `prow ${kind}`, 'data-testid': 'here-row', 'data-activity': kind, 'data-user': m.user.name },
        h('span', { class: 'dot', style: `${m.annotating ? 'background' : 'border-color'}:${m.user.color}` }),
        h('span', { class: 'n' }, localName(m.user.name, m.user.anonymous)),
        h('span', { class: 'tag' }, m.annotating ? t('people.now.annotating') : t('people.now.viewing'))));
    }
  };
  const rows = h('div', { class: 'rows', 'data-testid': 'authors' });
  const hist = h('div', { class: 'history-list', 'data-testid': 'history' });
  let frame = 0;
  const update = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  };
  const render = () => {
    clear(rows);
    const counts = ed.doc.countsByAuthor();
    const hidden = ed.renderer.hiddenAuthors;
    const ids = [...counts.keys()].filter((k) => k).sort((a, b) => (counts.get(b)! - counts.get(a)!) || a.localeCompare(b));
    for (const id of hidden) if (!ids.includes(id)) ids.push(id);
    if (!ids.length) rows.append(h('div', { class: 'empty' }, t('people.empty')));
    for (const id of ids) {
      const u = displayUser((x) => ed.doc.user(x), id);
      const isHidden = hidden.has(id);
      rows.append(h('div', { class: 'prow' + (isHidden ? ' hidden' : ''), 'data-author-id': id, 'data-testid': 'author-row' },
        h('span', { class: 'dot', style: `background:${u.color}` }),
        h('span', { class: 'n' }, u.name + (id === ed.me?.id ? ` ${t('app.you')}` : '')),
        h('span', { class: 'c', 'data-testid': 'author-count' }, String(counts.get(id) ?? 0)),
        h('button', { class: 'eye', title: t('people.toggle'), 'aria-pressed': String(!isHidden), 'data-testid': 'author-eye', onclick: () => ed.setAuthorHidden(id, !isHidden) }, isHidden ? '🙈' : '👁'),
      ));
    }
    clear(hist);
    const entries = ed.doc.historyEntries().slice(-8).reverse();
    if (!entries.length) hist.append(h('div', { class: 'empty' }, t('history.empty')));
    for (const e of entries) {
      hist.append(h('div', { 'data-testid': 'history-entry' }, h('span', { class: 't' }, formatTime(e.t)), ' ', describeHistory(e, (x) => ed.doc.user(x))));
    }
  };
  ed.on('history', update);
  ed.on('visibility', update);
  ed.on('identity', update);
  // presence changes at the awareness pace (a laser, a cursor): the list redraws once per frame at most
  let hereFrame = 0;
  const updateHere = () => {
    if (hereFrame) return;
    hereFrame = requestAnimationFrame(() => {
      hereFrame = 0;
      renderHere();
    });
  };
  ed.on('presence', updateHere);
  ed.on('identity', updateHere);
  ed.on('lang', update);
  ed.on('lang', updateHere);
  render();
  renderHere();
  return h('div', { class: 'panel people side', 'data-testid': 'people-panel' }, h('h4', {}, msg('people.now')), here,
    h('h4', { style: 'margin-top:10px' }, msg('people.title')), rows,
    h('div', { class: 'history' }, h('h4', { style: 'margin-top:10px' }, msg('history.title')), hist));
}

// ------------------------------------------------------------------ right: style panel

function seg<T extends string>(name: string, values: T[], label: (v: T) => string | Msg, get: () => T, set: (v: T) => void) {
  const wrap = h('div', { class: 'seg', 'data-testid': `seg-${name}`, role: 'radiogroup' });
  const spans = values.map((v) => {
    const b = h('button', { 'data-value': v, role: 'radio', onclick: () => set(v) }, label(v));
    wrap.append(b);
    return b;
  });
  const sync = () => spans.forEach((b, i) => {
    const on = values[i] === get();
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  });
  return { el: wrap, sync };
}

function stylePanel(ed: Editor): HTMLElement {
  const swatches = h('div', { class: 'swatches', 'data-testid': 'swatches' });
  const sw = COLOR_ORDER.map((c) => {
    const b = h('button', { class: 'sw', style: `background:${strokeColor(c)}${c === 'white' ? ';border:1px solid #ccc' : ''}`, title: msg(`color.${c}`), 'aria-label': msg(`color.${c}`), 'data-color': c, onclick: () => ed.applyStyle({ color: c }) });
    swatches.append(b);
    return b;
  });
  // each swatch shows its colour as the board draws it: `black` is near-white on a dark board
  const paint = () => sw.forEach((b, i) => (b.style.background = strokeColor(COLOR_ORDER[i], ed.dark)));
  ed.on('theme', paint);
  paint();
  const fill = seg<Fill>('fill', ['none', 'semi', 'solid', 'pattern'], (v) => msg(`style.fill.${v}`), () => ed.style.fill, (v) => ed.applyStyle({ fill: v }));
  const dash = seg<Dash>('dash', ['solid', 'dashed', 'dotted', 'draw'], (v) => msg(`style.dash.${v}`), () => ed.style.dash, (v) => ed.applyStyle({ dash: v }));
  const size = seg<Size>('size', ['s', 'm', 'l', 'xl'], (v) => v.toUpperCase(), () => ed.style.size, (v) => ed.applyStyle({ size: v }));
  const font = seg<Font>('font', ['draw', 'sans', 'serif', 'mono'], (v) => msg(`style.font.${v}`), () => ed.style.font, (v) => ed.applyStyle({ font: v }));
  const heads = seg<Arrowheads>('arrowheads', ['none', 'end', 'both', 'dot'], (v) => ({ none: '—', end: '→', both: '↔', dot: '●' })[v], () => ed.style.arrowheads, (v) => ed.applyStyle({ arrowheads: v }));
  const opacity = h('input', { type: 'range', min: 10, max: 100, step: 5, 'data-testid': 'opacity', 'aria-label': msg('style.opacity') });
  opacity.addEventListener('input', () => ed.applyStyle({ opacity: Number(opacity.value) / 100 }));
  const front = h('button', { class: 'btn', onclick: () => ed.bringToFront() }, msg('style.front'));
  const back = h('button', { class: 'btn', onclick: () => ed.sendToBack() }, msg('style.back'));
  const group = h('button', { class: 'btn', 'data-testid': 'group', onclick: () => ed.toggleGroup() });
  const lock = h('button', { class: 'btn', 'data-testid': 'lock', onclick: () => ed.toggleLock() });
  const sync = () => {
    sw.forEach((b, i) => b.classList.toggle('on', COLOR_ORDER[i] === ed.style.color));
    for (const s of [fill, dash, size, font, heads]) s.sync();
    opacity.value = String(Math.round(ed.style.opacity * 100));
    group.textContent = ed.isGrouped() ? t('style.ungroup') : t('style.group');
    const sel = ed.selected();
    lock.textContent = sel.length && sel.every((s) => s.locked) ? t('style.unlock') : t('style.lock');
    const none = !sel.length;
    for (const b of [front, back, group, lock]) b.disabled = none;
  };
  ed.on('style', sync);
  ed.on('selection', sync);
  ed.on('lang', sync);
  sync();
  return h('div', { class: 'panel stylepanel side', 'data-testid': 'style-panel' },
    h('h4', {}, msg('style.color')), swatches,
    h('h4', {}, msg('style.fill')), fill.el,
    h('h4', {}, msg('style.dash')), dash.el,
    h('h4', {}, msg('style.size')), size.el,
    h('h4', {}, msg('style.font')), font.el,
    h('h4', {}, msg('style.arrowheads')), heads.el,
    h('h4', {}, msg('style.opacity')), opacity,
    h('div', { class: 'row', style: 'margin-top:10px' }, front, back),
    h('div', { class: 'row', style: 'margin-top:6px' }, group, lock),
  );
}

// ------------------------------------------------------------------ bottom left: undo/redo/zoom

function bottomLeft(ed: Editor): HTMLElement {
  const undo = h('button', { class: 'tool', 'data-tip': msg('ctl.undo'), 'aria-label': msg('ctl.undo'), 'data-testid': 'undo', onclick: () => ed.undo() }, '↶');
  const redo = h('button', { class: 'tool', 'data-tip': msg('ctl.redo'), 'aria-label': msg('ctl.redo'), 'data-testid': 'redo', onclick: () => ed.redo() }, '↷');
  const pct = h('button', { class: 'zoom-pct', 'data-testid': 'zoom-pct', title: '100%', onclick: () => ed.zoomTo(1) });
  // the camera changes on every step of a pan: the text is written only when the rounded zoom
  // changes (a rewrite lays the bar out and paints it again, every step)
  let shown = '';
  const updateZoom = () => {
    const text = `${Math.round(ed.camera.z * 100)}%`;
    if (text === shown) return;
    shown = text;
    pct.textContent = text;
  };
  const update = () => {
    updateZoom();
    const u = !ed.doc.canUndo();
    const r = !ed.doc.canRedo();
    if (undo.disabled !== u) undo.disabled = u;
    if (redo.disabled !== r) redo.disabled = r;
  };
  ed.on('camera', updateZoom);
  ed.on('doc', update);
  ed.on('history', update);
  ed.doc.undoManager.on('stack-item-added', update);
  ed.doc.undoManager.on('stack-item-popped', update);
  update();
  return h('div', { class: 'panel bottomleft', 'data-testid': 'bottom-left' }, undo, redo, h('div', { class: 'sep' }),
    h('button', { class: 'tool', 'data-tip': msg('ctl.zoomOut'), 'aria-label': msg('ctl.zoomOut'), 'data-testid': 'zoom-out', onclick: () => ed.zoomBy(-1) }, '−'),
    pct,
    h('button', { class: 'tool', 'data-tip': msg('ctl.zoomIn'), 'aria-label': msg('ctl.zoomIn'), 'data-testid': 'zoom-in', onclick: () => ed.zoomBy(1) }, '+'),
    h('button', { class: 'tool', 'data-tip': msg('ctl.fit'), 'aria-label': msg('ctl.fit'), 'data-testid': 'zoom-fit', onclick: () => ed.zoomToFit() }, '⤢'),
  );
}

function minimapPanel(ed: Editor): HTMLElement {
  const panel = h('div', { class: 'panel bottomright', 'data-testid': 'minimap-panel', title: msg('ctl.minimap') });
  const inner = h('div', { class: 'mini' });
  panel.append(inner);
  new Minimap(ed, inner);
  return panel;
}

// ------------------------------------------------------------------ toolbar

const GEO_ICON_SIZE = 18;
function geoIcon(kind: GeoKind): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('viewBox', `-2 -2 ${GEO_ICON_SIZE + 4} ${GEO_ICON_SIZE + 4}`);
  const pts = geoOutline(kind, GEO_ICON_SIZE, kind.startsWith('arrow-') || kind === 'oval' || kind === 'rhombus' || kind === 'trapezoid' ? GEO_ICON_SIZE * 0.75 : GEO_ICON_SIZE);
  let d = polyPath(pts, true);
  if (kind === 'check-box') d += 'M4 9.5L7.5 13L14 5';
  if (kind === 'x-box') d += 'M4 4L14 14M14 4L4 14';
  svg.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>`;
  return svg;
}

function toolbar(ed: Editor): HTMLElement {
  type Item = { id: ToolId; icon: string; key?: string; tip: MessageKey; geo?: GeoKind } | 'sep';
  const items: Item[] = [
    { id: 'select', icon: '⬉', key: 'V', tip: 'tool.select' },
    { id: 'hand', icon: '✋', key: 'H', tip: 'tool.hand' },
    { id: 'interact', icon: '👆', key: 'I', tip: 'tool.interact' },
    'sep',
    { id: 'draw', icon: '✎', key: 'D', tip: 'tool.draw' },
    { id: 'highlight', icon: '🖍', key: '⇧D', tip: 'tool.highlight' },
    { id: 'eraser', icon: '⌫', key: 'E', tip: 'tool.eraser' },
    'sep',
    { id: 'arrow', icon: '↗', key: 'A', tip: 'tool.arrow' },
    { id: 'line', icon: '╱', key: 'L', tip: 'tool.line' },
    { id: 'text', icon: 'T', key: 'T', tip: 'tool.text' },
    { id: 'note', icon: '🗒', key: 'N', tip: 'tool.note' },
    'sep',
    { id: 'geo', icon: '▭', key: 'R', tip: 'tool.rectangle', geo: 'rectangle' },
    { id: 'geo', icon: '◯', key: 'O', tip: 'tool.ellipse', geo: 'ellipse' },
  ];
  const bar = h('div', { class: 'panel toolbar', role: 'toolbar', 'data-testid': 'toolbar' });
  const buttons: { b: HTMLButtonElement; item: Exclude<Item, 'sep'> }[] = [];
  const add = (item: Item) => {
    if (item === 'sep') {
      bar.append(h('div', { class: 'sep' }));
      return;
    }
    const b = h('button', {
      class: 'tool', 'data-tip': msg(item.tip), 'aria-label': msg(item.tip),
      'data-testid': `tool-${item.geo ?? item.id}`,
      onclick: () => (item.geo ? ed.setGeo(item.geo) : ed.setTool(item.id)),
    }, item.icon, item.key ? h('span', { class: 'k' }, item.key) : null);
    buttons.push({ b, item });
    bar.append(b);
  };
  items.forEach(add);
  // more shapes
  const more = h('button', { class: 'tool', id: 'more-shapes', 'data-tip': msg('tool.more'), 'aria-label': msg('tool.more'), 'data-testid': 'tool-more' }, '◇▾');
  const pop = h('div', { class: 'popover up geo-grid', 'data-owner': 'more-shapes', 'data-testid': 'geo-menu' });
  for (const k of GEO_KINDS) {
    if (k === 'rectangle' || k === 'ellipse') continue;
    pop.append(h('button', { class: 'tool', title: msg(`geo.${k}` as MessageKey), 'aria-label': msg(`geo.${k}` as MessageKey), 'data-testid': `geo-${k}`, onclick: () => { ed.setGeo(k); pop.classList.remove('open'); } }, geoIcon(k)));
  }
  more.addEventListener('click', () => pop.classList.toggle('open'));
  bar.append(h('span', { class: 'anchor' }, more, pop));
  add({ id: 'frame', icon: '⬚', key: 'F', tip: 'tool.frame' });
  bar.append(h('div', { class: 'sep' }));
  add({ id: 'image', icon: '🖼', tip: 'tool.image' });
  add({ id: 'laser', icon: '✦', key: 'K', tip: 'tool.laser' });

  const sync = () => {
    for (const { b, item } of buttons) {
      const on = item.geo ? ed.tool === 'geo' && ed.geoKind === item.geo : ed.tool === item.id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const moreOn = ed.tool === 'geo' && ed.geoKind !== 'rectangle' && ed.geoKind !== 'ellipse';
    more.classList.toggle('on', moreOn);
    if (moreOn) {
      clear(more);
      more.append(geoIcon(ed.geoKind), '▾');
    } else if (more.textContent !== '◇▾') {
      clear(more);
      more.append('◇▾');
    }
  };
  ed.on('tool', sync);
  sync();
  return scrollableToolbar(ed, bar);
}

/**
 * Wrap the toolbar so it scrolls horizontally whenever it is wider than the screen (phones,
 * narrow desktops), with a visible affordance: a fade + chevron button on each side that
 * still has hidden tools. The chevrons page the bar; the selected tool is kept in view.
 */
function scrollableToolbar(ed: Editor, bar: HTMLElement): HTMLElement {
  const prev = h('button', { class: 'tb-nav prev', 'aria-label': msg('ctl.toolsPrev'), title: msg('ctl.toolsPrev'), 'data-testid': 'toolbar-prev', hidden: true }, '‹');
  const next = h('button', { class: 'tb-nav next', 'aria-label': msg('ctl.toolsNext'), title: msg('ctl.toolsNext'), 'data-testid': 'toolbar-next', hidden: true }, '›');
  const wrap = h('div', { class: 'toolbar-wrap', 'data-testid': 'toolbar-wrap' }, bar, prev, next);
  const NAV = 34; // chevron width: a tool under a visible chevron is not reachable yet
  const update = () => {
    const max = bar.scrollWidth - bar.clientWidth;
    const over = max > 1;
    wrap.classList.toggle('overflow', over);
    prev.hidden = !over || bar.scrollLeft <= 1;
    next.hidden = !over || bar.scrollLeft >= max - 1;
  };
  const page = (dir: -1 | 1) => bar.scrollBy({ left: dir * Math.max(80, bar.clientWidth - 2 * NAV - 40), behavior: 'smooth' });
  prev.addEventListener('click', () => page(-1));
  next.addEventListener('click', () => page(1));
  bar.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(bar);
  requestAnimationFrame(update);
  // Keyboard shortcuts can select a tool that is scrolled out of view: bring it in.
  ed.on('tool', () => {
    if (bar.scrollWidth - bar.clientWidth <= 1) return;
    const on = bar.querySelector<HTMLElement>('.tool.on');
    if (!on) return;
    const br = bar.getBoundingClientRect();
    const r = on.getBoundingClientRect();
    if (r.left < br.left + NAV) bar.scrollLeft -= br.left + NAV - r.left;
    else if (r.right > br.right - NAV) bar.scrollLeft += r.right - (br.right - NAV);
  });
  return wrap;
}

// ------------------------------------------------------------------ banner: presenting / following / notices

function banner(ed: Editor): HTMLElement {
  const el = h('div', { class: 'banner', 'data-testid': 'banner' });
  const update = () => {
    clear(el);
    let text = '';
    if (ed.notice) text = t(`app.notice.${ed.notice.kind}` as MessageKey);
    else if (ed.status === 'closed') text = t('app.notice.closed', { code: ed.conn?.closeCode ?? 0 });
    else if (!ed.presenting) {
      const pres = ed.presenter();
      const manual = ed.followingUserId && !ed.followingPresenter ? ed.followingUserId : null;
      if (manual) {
        const live = ed.conn ? peers(ed.conn.awareness).find((p) => p.state.user?.id === manual)?.state.user : undefined;
        const who = live?.name ? live : displayUser((x) => ed.doc.user(x), manual);
        show('following', t('app.following', { name: shortName(who.name, who.anonymous) }), t('app.follow.stop'), () => ed.stopFollowing());
        return;
      }
      if (pres) {
        // someone presents: everyone else follows, this person's other tabs too; a follower may stop and follow again
        const what = pres.self ? t('app.presenting.self') : t('app.presenting', { name: shortName(pres.name, pres.anonymous) });
        if (ed.followingPresenter) show('presenting', what, t('app.follow.stop'), () => ed.stopFollowing());
        else show('presenting', what, t('app.follow.again'), () => ed.followPresenter());
        return;
      }
    }
    el.dataset.kind = text ? 'notice' : '';
    el.textContent = text;
    el.classList.toggle('show', !!text);
  };
  const show = (kind: string, text: string, action: string, fn: () => void) => {
    el.dataset.kind = kind;
    el.append(h('span', { 'data-testid': 'banner-text' }, text), ' ',
      h('button', { class: 'btn small', 'data-testid': 'banner-action', onclick: fn }, action));
    el.classList.add('show');
  };
  ed.on('follow', update);
  ed.on('present', update);
  ed.on('notice', update);
  ed.on('status', update);
  ed.on('presence', update);
  ed.on('lang', update);
  update();
  return el;
}
