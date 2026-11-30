import type { Editor } from '../editor/editor';
import { shapeBounds } from '../geometry/shapes';
import { type Box, boxesOverlap } from '../geometry/vec';
import { highlightBlend } from '../model/colors';
import { layerOf } from '../model/doc';
import { defsMarkup, shapeElement } from '../render/shapeSvg';
import { toCss } from '../ui/theme';
import { HAND_FAMILY, exportFontCss } from '../render/fonts';
import { buildPdf, type PdfPage } from './pdf';

export type ExportScope = 'view' | 'full';
export type ExportFormat = 'png' | 'pdf';
/**
 * What an export holds of the artifact page: all of it, part of it (an image or a background of
 * the page could not be read: left blank), none of it (the page could not be captured at all:
 * only the annotations are drawn), or nothing to capture (the region is outside the page).
 */
export type ArtifactCapture = 'full' | 'partial' | 'missing' | 'outside';

const MAX_SIDE = 16000;
const BG = '#e9ebef';

/**
 * Markup of the annotations inside `rect` (world units), in paint order; `layer` keeps only the
 * shapes of one layer (model/doc.ts layerOf: frames, highlighter strokes, everything else).
 */
export function annotationsBody(ed: Editor, rect: Box, layer?: number): string {
  const env = ed.renderer.env;
  const safe = <T>(f: () => T, fallback: T): T => {
    try {
      return f();
    } catch {
      return fallback; // one bad shape never breaks the export
    }
  };
  const shapes = ed.annotationsVisible
    ? ed.visibleShapes().filter((s) => (layer === undefined || layerOf(s) === layer) && safe(() => boxesOverlap(shapeBounds(s, env), rect), false))
    : [];
  return shapes.map((s) => safe(() => shapeElement(s, env), '')).join('');
}

/**
 * Standalone SVG of `body` for the world rectangle `rect`, sized rect * scale. `fontCss` holds
 * the embedded @font-face rules: an SVG drawn through an <img> cannot load external fonts.
 */
export function wrapSvg(body: string, rect: Box, scale: number, fontCss = '', dark = false): string {
  const style = fontCss ? `<style>${fontCss}</style>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(rect.w * scale)}" height="${Math.round(rect.h * scale)}" viewBox="${rect.x} ${rect.y} ${rect.w} ${rect.h}"><defs>${style}${defsMarkup(dark)}</defs>${body}</svg>`;
}

/** SVG of the annotations inside `rect` (one layer of them with `layer`), with the bundled hand font embedded when it is used. */
export async function annotationsSvg(ed: Editor, rect: Box, scale: number, layer?: number): Promise<string> {
  const body = annotationsBody(ed, rect, layer);
  const fontCss = body.includes(HAND_FAMILY) ? await exportFontCss() : '';
  return wrapSvg(body, rect, scale, fontCss, !!ed.renderer.env.dark);
}

/**
 * How each layer goes onto the export canvas. An SVG drawn as an image is blended on its own, so
 * a highlighter's mix-blend-mode never reaches the artifact under it: the highlighter layer is
 * drawn as its own image with the same blend as on the screen (multiply on a light board, screen
 * on a dark one), between the frames and the other shapes, as the screen paints them.
 */
export function exportLayers(dark: boolean): { layer: number; op: GlobalCompositeOperation }[] {
  return [
    { layer: 0, op: 'source-over' },
    { layer: 1, op: highlightBlend(dark) },
    { layer: 2, op: 'source-over' },
  ];
}

/** Render artifact + annotations of a world rectangle into a canvas, and say how much of the artifact it holds. */
export async function renderRegion(ed: Editor, rect: Box, scale: number): Promise<{ canvas: HTMLCanvasElement; artifact: ArtifactCapture }> {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(rect.w * scale));
  c.height = Math.max(1, Math.round(rect.h * scale));
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, c.width, c.height);
  // the artifact page
  const page = ed.pageBox();
  const inter = intersect(rect, page);
  let artifact: ArtifactCapture = 'outside';
  if (inter) {
    // the page's own background (the board, ui/theme.ts) under the snapshot: a background set on
    // <html> is not in the snapshot, and a dark page must stay dark for the annotations over it
    ctx.fillStyle = toCss(ed.board);
    ctx.fillRect((inter.x - rect.x) * scale, (inter.y - rect.y) * scale, inter.w * scale, inter.h * scale);
    const snap = await ed.frame.snapshot(inter, scale);
    if (snap) ctx.drawImage(snap.img, (inter.x - rect.x) * scale, (inter.y - rect.y) * scale, inter.w * scale, inter.h * scale);
    artifact = !snap ? 'missing' : snap.partial ? 'partial' : 'full';
  }
  // annotations, layer by layer
  const dark = !!ed.renderer.env.dark;
  for (const { layer, op } of exportLayers(dark)) {
    const body = annotationsBody(ed, rect, layer);
    if (!body) continue;
    const fontCss = body.includes(HAND_FAMILY) ? await exportFontCss() : '';
    const svg = wrapSvg(body, rect, scale, fontCss, dark);
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      const img = await loadImage(url);
      ctx.globalCompositeOperation = op;
      ctx.drawImage(img, 0, 0, c.width, c.height);
    } finally {
      ctx.globalCompositeOperation = 'source-over';
      URL.revokeObjectURL(url);
    }
  }
  return { canvas: c, artifact };
}

export function exportRect(ed: Editor, scope: ExportScope): Box {
  if (scope === 'view') return ed.visibleWorld();
  const b = ed.contentBox();
  const pad = 24;
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

/** Output pixels per screen (CSS) pixel of a "current view" export: the device ratio, 1..2. */
export function viewPixelRatio(): number {
  return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
}

/**
 * Output pixels per WORLD unit. The view export must look like the screen, where one world
 * unit spans `zoom` CSS px, so it is zoom x pixel ratio (the output is then exactly the
 * viewport size x pixel ratio). The full export is at a fixed 1.5 px per artifact px.
 */
export function exportScale(rect: Box, scope: ExportScope, zoom = 1): number {
  const want = scope === 'view' ? zoom * viewPixelRatio() : 1.5;
  return Math.max(0.01, Math.min(want, MAX_SIDE / rect.w, MAX_SIDE / rect.h));
}

export async function exportCanvas(ed: Editor, format: ExportFormat, scope: ExportScope): Promise<{ blob: Blob; filename: string; artifact: ArtifactCapture }> {
  ed.renderer.flush();
  const rect = exportRect(ed, scope);
  const scale = exportScale(rect, scope, ed.camera.z);
  const { canvas, artifact } = await renderRegion(ed, rect, scale);
  const base = fileBase(ed);
  if (format === 'png') {
    const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/png'));
    return { blob, filename: `${base}.png`, artifact };
  }
  const pages = await pdfPages(canvas);
  const pdf = buildPdf(pages, ed.frame.title || ed.cfg.title || ed.cfg.artifactPath);
  return { blob: new Blob([pdf as BlobPart], { type: 'application/pdf' }), filename: `${base}.pdf`, artifact };
}

/** Split a tall canvas into pages no taller than ~1.42x the width (A4-like). */
async function pdfPages(canvas: HTMLCanvasElement): Promise<PdfPage[]> {
  const maxH = Math.max(200, Math.round(canvas.width * 1.42));
  const pages: PdfPage[] = [];
  for (let y = 0; y < canvas.height; y += maxH) {
    const h = Math.min(maxH, canvas.height - y);
    const p = document.createElement('canvas');
    p.width = canvas.width;
    p.height = h;
    const ctx = p.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, p.width, h);
    ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, p.width, h);
    const blob = await new Promise<Blob>((res, rej) => p.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', 0.9));
    pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: p.width, height: h });
  }
  return pages;
}

/** "report-annotated": the artifact's name in ASCII and a fixed English suffix, never translated (the same file name in every UI language). */
function fileBase(ed: Editor): string {
  const name = (ed.cfg.artifactPath.split('/').pop() || 'artifact').replace(/\.[a-z0-9]+$/i, '');
  return `${name.replace(/[^\w.-]+/g, '_') || 'artifact'}-annotated`;
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function intersect(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('image'));
    i.src = url;
  });
}
