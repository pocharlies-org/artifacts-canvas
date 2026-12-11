import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { install, type FakeDom, type FakeElement } from './fake-dom';
import { ArtifactFrame, REPORTER_SOURCE, type FrameEvents, type FramePointer } from '../src/artifact/frame';
import { Editor } from '../src/editor/editor';
import type { CanvasConfig } from '../src/config';
import type { Connection } from '../src/collab/connection';
import type { Identity } from '../src/model/types';
import type { PresenceState } from '../src/collab/presence';
import { en } from '../src/i18n/en';
import { es } from '../src/i18n/es';
import { ru } from '../src/i18n/ru';

/**
 * The hidden view's laser (docs/design.md G2, docs/protocol.md §3 "Laser in the hidden view"): the
 * frame's checks of the reporter's `pointer` and K, the editor's state (✦, K, Esc, off when the
 * canvas is shown or a presentation starts, kept over a reload), its gates against messages an
 * artifact's script forges, and that nothing of it reaches the awareness. The real ArtifactFrame
 * and Editor run on a fake DOM (tests/fake-dom.ts), and so does the laser section of reporter.js
 * (its press, and the end of a press whose release the page swallowed).
 */

let dom: FakeDom;
const cleanup: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  dom = install();
});

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const fake = (el: unknown) => el as FakeElement;

/** A reporter message from `from` (the frame's window by default) with the opaque origin. */
function post(from: unknown, data: Record<string, unknown>, origin = 'null') {
  dom.window.dispatch('message', { source: from, origin, data: { source: REPORTER_SOURCE, ...data } });
}

/** What the wrapper posted to the frame, in order. */
function posted(win: { postMessage: { mock: { calls: unknown[][] } } }): Record<string, unknown>[] {
  return win.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>);
}

describe('ArtifactFrame: the laser messages of the hidden view', () => {
  function frameWith(ev: FrameEvents) {
    const parent = dom.document.createElement('div');
    const f = new ArtifactFrame(parent as unknown as HTMLElement, '/_canvas/_/frame/x.html', 980, 900, '/v.js', ev);
    cleanup.push(() => f.destroy());
    const win = fake(f.el).contentWindow!;
    return { f, win, send: (data: Record<string, unknown>) => post(win, data) };
  }

  it('a pointer is taken only while the laser is on and the page is shown as itself (native)', () => {
    const got: FramePointer[] = [];
    const { f, send } = frameWith({ laserPointer: (p) => got.push(p) });
    const p = { type: 'pointer', x: 10, y: 20, down: true };
    send(p); // canvas mode, laser off
    f.setLaser(true);
    send(p); // canvas mode, laser on
    f.setLaser(false);
    f.setNative(true, 800, 600);
    send(p); // native, laser off
    expect(got).toEqual([]);
    f.setLaser(true);
    send(p);
    expect(got).toEqual([{ x: 10, y: 20, down: true }]);
    f.setNative(false);
    send(p); // the canvas is back
    expect(got).toHaveLength(1);
  });

  it('checks the fields and the sender, and clamps the point to the frame', () => {
    const got: FramePointer[] = [];
    const { f, win, send } = frameWith({ laserPointer: (p) => got.push(p) });
    f.setNative(true, 800, 600);
    f.setLaser(true);
    for (const bad of [
      { x: NaN, y: 1, down: true }, { x: 1, y: Infinity, down: true }, { x: '5', y: 1, down: true }, { x: 1, y: null, down: true },
      { x: 1, y: 1 }, { x: 1, y: 1, down: 'true' }, { x: 1, y: 1, down: 1 },
    ]) send({ type: 'pointer', ...bad });
    expect(got).toEqual([]);
    // another window, another origin, another source tag: dropped
    post({}, { type: 'pointer', x: 1, y: 1, down: true });
    post(win, { type: 'pointer', x: 1, y: 1, down: true }, 'http://127.0.0.1:5180');
    dom.window.dispatch('message', { source: win, origin: 'null', data: { source: 'someone', type: 'pointer', x: 1, y: 1, down: true } });
    expect(got).toEqual([]);
    send({ type: 'pointer', x: -20, y: 9999, down: true });
    send({ type: 'pointer', x: 5000, y: -3, down: false });
    expect(got).toEqual([{ x: 0, y: 600, down: true }, { x: 800, y: 0, down: false }]);
    // the view (the native frame) changed size: the new one bounds the point
    f.setNative(true, 1000, 700);
    send({ type: 'pointer', x: 5000, y: 5000, down: true });
    expect(got[2]).toEqual({ x: 1000, y: 700, down: true });
  });

  it('K is passed on only in native mode; Escape as before', () => {
    let k = 0;
    let esc = 0;
    const { f, send } = frameWith({ laserKey: () => k++, escape: () => esc++ });
    send({ type: 'key', key: 'k' });
    expect(k).toBe(0);
    f.setNative(true, 800, 600);
    send({ type: 'key', key: 'k' });
    send({ type: 'key', key: 'K' }); // the reporter says 'k'
    send({ type: 'key', key: 'Escape' });
    expect([k, esc]).toEqual([1, 1]);
  });

  it('setLaser tells the reporter, and every new reporter (a load) hears the mode and then the laser', () => {
    const { f, win } = frameWith({});
    f.setNative(true, 800, 600);
    f.setLaser(true);
    expect(posted(win).at(-1)).toEqual({ source: 'artifacts-canvas', type: 'laser', on: true });
    const n = posted(win).length;
    f.setLaser(true); // unchanged: nothing goes out
    expect(posted(win)).toHaveLength(n);
    fake(f.el).dispatch('load'); // the first document
    fake(f.el).dispatch('load'); // a reload
    const after = posted(win).slice(n);
    expect(after.map((m) => m.type)).toEqual(['mode', 'laser', 'mode', 'laser']);
    expect(after[2]).toMatchObject({ native: true });
    expect(after[3]).toEqual({ source: 'artifacts-canvas', type: 'laser', on: true });
  });

  it('the first message of a reporter that speaks before its load event gets the mode and the laser too', () => {
    const { f, win, send } = frameWith({});
    f.setLaser(true);
    const n = posted(win).length;
    send({ type: 'title', title: 'x' });
    expect(posted(win).slice(n).map((m) => m.type)).toEqual(['mode', 'laser']);
  });
});

const CFG: CanvasConfig = {
  artifactPath: 'sample-report.html', room: 'r', frameUrl: '/_canvas/_/frame/sample-report.html', wsUrl: 'ws://127.0.0.1/ws', vendorUrl: '/v.js',
  shareUrl: '', pageWidth: 980, title: '', lang: 'en', dev: true, devUser: 'Ana', maxImageBytes: 1_000_000, maxDocBytes: 5_000_000, artifactUrl: null,
  nativeScroll: false,
};

function makeEditor() {
  const root = dom.document.createElement('div');
  const ydoc = new Y.Doc();
  const ledger = new Y.Doc();
  const awareness = new Awareness(ydoc);
  cleanup.push(() => awareness.destroy());
  let identity: ((id: Identity) => void) | null = null;
  const conn = {
    awareness, ledger, provider: { on: () => undefined }, flush: () => undefined,
    onStatus: () => undefined, onNotice: () => undefined, onIdentity: (cb: (id: Identity) => void) => { identity = cb; },
  };
  const ed = new Editor(CFG, root as unknown as HTMLElement, ydoc, conn as unknown as Connection, ledger);
  identity!({ id: 'dev:Ana', name: 'Ana', anonymous: false, color: '#2563eb', attribution: 'server' });
  const win = fake(ed.frame.el).contentWindow!;
  fake(ed.frame.el).dispatch('load');
  return {
    ed, awareness, win,
    /** A message of the page's reporter (or of the page's own script: the wrapper cannot tell). */
    send: (data: Record<string, unknown>) => post(win, data),
    key: (key: string, extra: Record<string, unknown> = {}) => {
      const e = { key, target: dom.document.body, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, preventDefault: vi.fn(), ...extra };
      dom.window.dispatch('keydown', e);
      return e;
    },
    trails: () => fake(ed.overlay.laserSvg).querySelector('.trails').innerHTML as string,
  };
}

describe('Editor.hiddenLaser: the state', () => {
  it('on only while the canvas is hidden; the setter tells the quiet bar (an event) and the frame', () => {
    const { ed, win } = makeEditor();
    const seen: boolean[] = [];
    ed.on('hiddenLaser', () => seen.push(ed.hiddenLaser));
    expect(ed.hiddenLaser).toBe(false);
    ed.setHiddenLaser(true); // the canvas is shown: nothing
    expect([ed.hiddenLaser, ed.frame.laser, seen]).toEqual([false, false, []]);
    ed.setCanvasVisible(false);
    expect(ed.hiddenLaser).toBe(false); // off by default when hidden too
    ed.setHiddenLaser(true);
    expect([ed.hiddenLaser, ed.frame.laser]).toEqual([true, true]);
    expect(posted(win).at(-1)).toEqual({ source: 'artifacts-canvas', type: 'laser', on: true });
    ed.setHiddenLaser(true);
    ed.setHiddenLaser(false);
    expect(seen).toEqual([true, false]);
    expect(posted(win).at(-1)).toEqual({ source: 'artifacts-canvas', type: 'laser', on: false });
  });

  it('K on the wrapper turns it on and off; not with ctrl, ⌘ or alt, not typing in a field; Esc turns it off', () => {
    const { ed, key } = makeEditor();
    ed.setCanvasVisible(false);
    const e = key('k');
    expect(ed.hiddenLaser).toBe(true);
    expect(e.preventDefault).toHaveBeenCalled();
    key('K');
    expect(ed.hiddenLaser).toBe(false);
    // held down: the repeats change nothing
    expect(key('k', { repeat: true }).preventDefault).toHaveBeenCalled();
    expect(ed.hiddenLaser).toBe(false);
    for (const mod of ['ctrlKey', 'metaKey', 'altKey', 'isComposing']) key('k', { [mod]: true });
    expect(ed.hiddenLaser).toBe(false);
    key('k', { target: dom.document.createElement('input') });
    key('k', { target: dom.document.createElement('select') }); // the language selector's type-ahead
    expect(ed.hiddenLaser).toBe(false);
    key('k');
    expect(ed.hiddenLaser).toBe(true);
    const esc = key('Escape');
    expect(ed.hiddenLaser).toBe(false);
    expect(esc.preventDefault).toHaveBeenCalled();
    // off already: Esc is left alone
    expect(key('Escape').preventDefault).not.toHaveBeenCalled();
    // the canvas shown: K is the laser tool, as always
    ed.setCanvasVisible(true);
    key('k');
    expect([ed.hiddenLaser, ed.tool]).toEqual([false, 'laser']);
  });

  it('K and Esc from the page count only with the focus in the frame (an artifact script can post them)', () => {
    const { ed, send } = makeEditor();
    ed.setCanvasVisible(false);
    send({ type: 'key', key: 'k' }); // the focus is on the wrapper: a script of the page
    expect(ed.hiddenLaser).toBe(false);
    dom.document.activeElement = fake(ed.frame.el);
    send({ type: 'key', key: 'k' });
    expect(ed.hiddenLaser).toBe(true);
    dom.document.activeElement = dom.document.body;
    send({ type: 'key', key: 'Escape' });
    expect(ed.hiddenLaser).toBe(true);
    dom.document.activeElement = fake(ed.frame.el);
    send({ type: 'key', key: 'Escape' });
    expect(ed.hiddenLaser).toBe(false);
    send({ type: 'key', key: 'k' });
    expect(ed.hiddenLaser).toBe(true);
    send({ type: 'key', key: 'k' });
    expect(ed.hiddenLaser).toBe(false);
  });

  it('showing the canvas turns it off, and so does presenting (which shows the canvas)', () => {
    const { ed, win } = makeEditor();
    ed.setCanvasVisible(false);
    ed.setHiddenLaser(true);
    ed.setCanvasVisible(true);
    expect([ed.hidden, ed.hiddenLaser, ed.frame.laser]).toEqual([false, false, false]);
    expect(posted(win).filter((m) => m.type === 'laser').at(-1)).toEqual({ source: 'artifacts-canvas', type: 'laser', on: false });
    ed.setCanvasVisible(false);
    expect(ed.hiddenLaser).toBe(false); // hidden again: still off
    ed.setHiddenLaser(true);
    ed.setPresenting(true);
    expect([ed.hidden, ed.hiddenLaser, ed.presenting, ed.tool]).toEqual([false, false, true, 'laser']);
  });

  it('a reload of the page keeps it, and the new reporter is told', () => {
    const { ed, win } = makeEditor();
    ed.setCanvasVisible(false);
    ed.setHiddenLaser(true);
    const n = posted(win).length;
    fake(ed.frame.el).dispatch('load');
    expect(ed.hiddenLaser).toBe(true);
    const sent = posted(win).slice(n);
    expect(sent.map((m) => m.type)).toEqual(['mode', 'laser']);
    expect(sent[0]).toMatchObject({ native: true });
    expect(sent[1]).toEqual({ source: 'artifacts-canvas', type: 'laser', on: true });
  });
});

describe('Editor.hiddenLaser: the trail, local only', () => {
  it('a point is taken only while the laser is on and the pointer is over the frame (an artifact script can post one)', () => {
    const { ed, send } = makeEditor();
    ed.setCanvasVisible(false);
    const down = { type: 'pointer', x: 100, y: 50, down: true };
    fake(ed.frame.el).dispatch('pointerenter');
    send(down); // the laser off (the frame drops it already)
    ed.setHiddenLaser(true);
    fake(ed.frame.el).dispatch('pointerleave');
    send(down); // on, the pointer elsewhere
    expect(ed.laser).toEqual([]);
    fake(ed.frame.el).dispatch('pointerenter');
    send(down);
    expect(ed.laser.map((q) => [q[0], q[1]])).toEqual([[100, 50]]);
  });

  it('frame px become stage px; the trail shows with no name tag, is held while pressed and fades after the release', () => {
    const { ed, send, trails } = makeEditor();
    ed.setCanvasVisible(false);
    ed.setHiddenLaser(true);
    fake(ed.frame.el).rect = { left: 10, top: 20, width: 1190, height: 780 };
    fake(ed.frame.el).dispatch('pointerenter');
    send({ type: 'pointer', x: 100, y: 50, down: true });
    send({ type: 'pointer', x: 140, y: 60, down: true });
    expect(ed.laser.map((q) => [q[0], q[1]])).toEqual([[110, 70], [150, 80]]);
    vi.advanceTimersByTime(20);
    expect(trails()).toContain('data-testid="laser-dot"');
    expect(trails()).toContain('<line');
    expect(trails()).not.toContain('<text'); // no "laser · Ana" tag
    // held still: the dot stays on
    vi.advanceTimersByTime(1500);
    expect(trails()).toContain('data-testid="laser-dot"');
    // released (the pointer left the frame first: the release still counts)
    fake(ed.frame.el).dispatch('pointerleave');
    send({ type: 'pointer', x: 140, y: 60, down: false });
    vi.advanceTimersByTime(1500);
    expect(ed.laser).toEqual([]);
    expect(trails()).toBe('');
  });

  it('turning it off clears the trail at once', () => {
    const { ed, send, trails } = makeEditor();
    ed.setCanvasVisible(false);
    ed.setHiddenLaser(true);
    fake(ed.frame.el).dispatch('pointerenter');
    send({ type: 'pointer', x: 100, y: 50, down: true });
    vi.advanceTimersByTime(20);
    expect(trails()).toContain('laser-dot');
    ed.setHiddenLaser(false);
    expect(ed.laser).toEqual([]);
    expect(trails()).toBe('');
    vi.advanceTimersByTime(1500); // the hold timer is stopped: nothing comes back
    expect(ed.laser).toEqual([]);
  });

  it('no publishPresence call carries a laser point or a cursor, and the awareness state has neither', () => {
    const { ed, send, awareness } = makeEditor();
    ed.setCanvasVisible(false);
    // every publishPresence call from here on, then the real one
    const calls: Partial<PresenceState>[] = [];
    const real = ed.publishPresence.bind(ed);
    ed.publishPresence = (patch, immediate) => {
      calls.push(patch);
      real(patch, immediate);
    };
    ed.setHiddenLaser(true);
    fake(ed.frame.el).dispatch('pointerenter');
    for (let i = 0; i < 10; i++) send({ type: 'pointer', x: 100 + i * 10, y: 50 + i, down: true });
    // a mouse over the stage, outside the frame (the hidden view publishes no cursor either)
    fake(ed.stage).dispatch('pointermove', { clientX: 300, clientY: 300, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    fake(ed.stage).dispatch('pointerleave', {});
    vi.advanceTimersByTime(800); // held: the hold re-adds the point
    send({ type: 'pointer', x: 190, y: 59, down: false });
    vi.advanceTimersByTime(2000); // faded: the animation's end
    expect(ed.laser).toEqual([]);
    expect(calls.filter((c) => 'laser' in c || 'cursor' in c)).toEqual([]);
    const st = awareness.getLocalState() as PresenceState;
    expect(st.laser ?? null).toBeNull();
    expect(st.cursor ?? null).toBeNull();
    expect(st.status).toBe('cursor.viewing');
  });
});

describe("reporter.js: the laser's press", () => {
  /**
   * The laser section of reporter.js, run on its own on the fake window (the rest of the reporter
   * needs a browser), with the laser on in native mode. Returns what it posts to the parent.
   */
  function reporterLaser() {
    const src = fs.readFileSync(path.resolve(__dirname, '../public/reporter.js'), 'utf8');
    const from = src.indexOf("  // ---- the hidden view's laser");
    const to = src.indexOf('  // ---- slides');
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const run = new Function('window', 'document', 'post', 'realRaf', 'native', `'use strict';\n${src.slice(from, to)}\nreturn function () { laserOn = true; syncLaser(); };`);
    const sent: Record<string, unknown>[] = [];
    const turnOn = run(dom.window, dom.document, (m: Record<string, unknown>) => sent.push(m), (cb: () => void) => setTimeout(cb, 16), true);
    turnOn();
    return sent;
  }
  const pointer = (type: string, x: number, y: number, buttons: number, pointerType = 'mouse') =>
    dom.window.dispatch(type, { pointerType, isPrimary: true, button: 0, buttons, clientX: x, clientY: y, relatedTarget: null });
  const pt = (x: number, y: number, down: boolean) => ({ type: 'pointer', x, y, down });

  it.each(['mouse', 'pen'])('%s: a release the page swallowed ends at the next move with no button held, which points nowhere', (kind) => {
    const sent = reporterLaser();
    pointer('pointerdown', 10, 10, 1, kind);
    pointer('pointermove', 20, 20, 1, kind);
    vi.advanceTimersByTime(16);
    // the pointerup never reaches the reporter (the page's own window listener stopped it)
    pointer('pointermove', 30, 30, 0, kind);
    vi.advanceTimersByTime(100);
    pointer('pointermove', 40, 40, 0, kind);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([pt(10, 10, true), pt(20, 20, true), pt(20, 20, false)]);
  });

  it('a pressed move still waiting for its animation frame is sent before that release', () => {
    const sent = reporterLaser();
    pointer('pointerdown', 10, 10, 1);
    pointer('pointermove', 20, 20, 1);
    pointer('pointermove', 30, 30, 0);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([pt(10, 10, true), pt(20, 20, true), pt(20, 20, false)]);
  });

  it('moves with the button held still point, and a release that arrives ends the press', () => {
    const sent = reporterLaser();
    pointer('pointerdown', 10, 10, 1);
    pointer('pointermove', 20, 20, 1);
    vi.advanceTimersByTime(16);
    pointer('pointermove', 30, 30, 1);
    vi.advanceTimersByTime(16);
    pointer('pointerup', 30, 30, 0);
    pointer('pointermove', 40, 40, 0);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([pt(10, 10, true), pt(20, 20, true), pt(30, 30, true), pt(30, 30, false)]);
  });
});

describe('the red-dot cursor and the button text', () => {
  it('reporter.js uses the very cursor image of styles.css (they cannot drift)', () => {
    const reporter = fs.readFileSync(path.resolve(__dirname, '../public/reporter.js'), 'utf8');
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const cssUrl = css.match(/\.stage\[data-tool="laser"\] \{ cursor: url\("(data:image\/svg\+xml,[^"]+)"\) 12 12, crosshair; \}/)?.[1];
    const reporterUrl = reporter.match(/var LASER_CURSOR_URL = "(data:image\/svg\+xml,[^"]+)";/)?.[1];
    expect(cssUrl).toBeTruthy();
    expect(reporterUrl).toBe(cssUrl);
    // with the same hot spot, and the crosshair where a page's own CSP blocks data: images
    expect(reporter).toContain(`cursor: url("' + LASER_CURSOR_URL + '") 12 12, crosshair !important;`);
  });

  it('the ✦ text is in every catalog and names the key', () => {
    for (const cat of [en, es, ru] as Record<string, string>[]) expect(cat['canvas.laser']).toMatch(/\(K\)/);
  });
});
