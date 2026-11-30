import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.js';
import type { Logger } from './logging.js';
import type { Metrics } from './metrics.js';
import type { AuthzClient } from './authz.js';
import { artifactState } from './expiry.js';
import type { RoomManager } from './rooms.js';
import type { AuthzResult } from './types.js';
import { stripBucketSegment, validateArtifactKey } from './paths.js';
import type { CanvasObjectStore } from './store.js';
import type { AnonIssuer } from './anon.js';
import { clientIp } from './limits.js';

export interface HttpDeps {
  cfg: Config;
  authz: AuthzClient;
  manager: RoomManager;
  store: CanvasObjectStore;
  log: Logger;
  metrics: Metrics;
  fetchImpl: typeof fetch;
  anon: AnonIssuer;
}

/** The plugin prefix. The ingress may forward the full path or strip it; both work. */
export const CANVAS_PREFIX_PATH = '/_canvas';

const WRAPPER_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

/** The access-required page: static HTML, no script, nothing loaded from anywhere. */
const ACCESS_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  vary: 'Accept-Language',
};

/** The languages of the access-required page: the client's (client/src/i18n), English the default. */
export type AccessLang = 'en' | 'es' | 'ru';
const ACCESS_LANGS: readonly AccessLang[] = ['en', 'es', 'ru'];

const ACCESS_TEXT: Record<AccessLang, { title: string; body: string; link: string }> = {
  es: {
    title: 'Acceso necesario',
    body: 'No tienes acceso a este canvas. Abre el artifact: su página te dice por qué y, cuando se puede, te deja pedir acceso a quien lo publicó.',
    link: 'Abrir el artifact y pedir acceso',
  },
  en: {
    title: 'Access required',
    body: 'You do not have access to this canvas. Open the artifact: its page says why and, where it can, lets you request access from its owner.',
    link: 'Open the artifact and request access',
  },
  ru: {
    title: 'Нужен доступ',
    body: 'У вас нет доступа к этому холсту. Откройте артефакт: на его странице сказано, почему; когда это возможно, там же можно запросить доступ у автора.',
    link: 'Открыть артефакт и запросить доступ',
  },
};

function accessLangOf(tag: string | null | undefined): AccessLang | null {
  if (typeof tag !== 'string') return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return (ACCESS_LANGS as readonly string[]).includes(base) ? (base as AccessLang) : null;
}

/**
 * The weight of one Accept-Language entry's parameters (RFC 9110 §12.4.2): `q` in any case, spaces
 * allowed around `=`, clamped to 0..1; none is 1, and one that is not a number counts as 0 (skipped).
 */
function qOf(params: string[]): number {
  for (const p of params) {
    const m = /^\s*q\s*=\s*(.*?)\s*$/i.exec(p);
    if (!m) continue;
    const q = m[1] === '' ? NaN : Number(m[1]);
    return Number.isFinite(q) ? Math.min(1, Math.max(0, q)) : 0;
  }
  return 1;
}

/**
 * The language of the access-required page, as the client resolves its own (client/src/i18n
 * resolveLang) minus the saved choice, which lives in the browser's storage: `?lang=en|es|ru`, else
 * the first supported language of Accept-Language by preference (q), else English.
 */
export function accessLang(explicit: string | null, acceptLanguage: string | undefined): AccessLang {
  const fromUrl = accessLangOf(explicit);
  if (fromUrl) return fromUrl;
  const prefs = (acceptLanguage ?? '')
    .split(',')
    .map((part, i) => {
      const [tag, ...params] = part.split(';');
      return { tag: tag.trim(), q: qOf(params), i };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const p of prefs) {
    const l = accessLangOf(p.tag);
    if (l) return l;
  }
  return 'en';
}

/**
 * The page a visitor the artifact is not open to gets on the wrapper route (403), instead of a bare
 * "forbidden": it points to the plain artifact link, where the core shows its access-required page
 * with the request-access form. Every refused key gets the same page, built from the requested key
 * only: it says nothing about whether the artifact exists (docs/protocol.md §1).
 */
export function accessRequiredPage(artifactLink: string, lang: AccessLang): string {
  const t = ACCESS_TEXT[lang];
  return (
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${t.title}</title><style>` +
    'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#1d1d1f;background:#f5f6f8}' +
    'main{max-width:520px;margin:12vh auto;padding:32px;background:#fff;border:1px solid #e5e7eb;border-radius:12px}' +
    'h1{margin:0 0 12px;font-size:22px}p{line-height:1.55;margin:0 0 20px}' +
    'a{display:inline-block;padding:10px 16px;border-radius:8px;background:#1d4ed8;color:#fff;text-decoration:none;font-weight:600}' +
    `</style></head><body><main data-testid="access-required"><h1>${t.title}</h1><p>${t.body}</p>` +
    `<p><a href="${escapeHtml(artifactLink)}" data-testid="request-access">${t.link}</a></p></main></body></html>`
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const FRAME_HEADERS: Record<string, string> = {
  'content-security-policy': 'sandbox allow-scripts',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

/** Cap for artifact HTML fetched for the frame route. */
const MAX_FRAME_BYTES = 20 * 1024 * 1024;

/** Insert the reporter as an inline script (docs/protocol.md §3; same algorithm as client/dev/plugin.ts). */
export function injectReporter(html: string, reporter: string): string {
  const tag = `<script>${reporter.replace(/<\/script/gi, '<\\/script')}</script>`;
  const m = html.match(/<head[^>]*>/i);
  if (m) return html.replace(m[0], m[0] + tag);
  const d = html.match(/<!doctype[^>]*>/i);
  if (d) return html.replace(d[0], d[0] + tag);
  return tag + html;
}

/** Inject the inline wrapper config (docs/protocol.md §2). `<` escaped so it can never close the tag. */
export function injectConfig(html: string, config: Record<string, unknown>): string {
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  const tag = `<script type="application/json" id="artifacts-canvas-config">${json}</script>`;
  const m = html.match(/<head[^>]*>/i);
  if (m) return html.replace(m[0], m[0] + tag);
  const d = html.match(/<!doctype[^>]*>/i);
  if (d) return html.replace(d[0], d[0] + tag);
  return tag + html;
}

/** Resolve `rel` inside `base` without traversal (same semantics as the client dev plugin). */
export function safeJoin(base: string, rel: string): string | null {
  const clean = rel.split('/').filter((s) => s && s !== '.' && s !== '..').join('/');
  const p = path.resolve(base, clean);
  return p === base || p.startsWith(base + path.sep) ? p : null;
}

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

export class HttpApp {
  private readyzCache: { ok: boolean; at: number } | null = null;

  constructor(private readonly deps: HttpDeps) {}

  handler = (req: IncomingMessage, res: ServerResponse): void => {
    void this.route(req, res).catch((err) => {
      this.deps.log.error({ err: String(err) }, 'http handler error');
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('internal error');
      }
    });
  };

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { cfg } = this.deps;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('allow', 'GET, HEAD');
      res.end('method not allowed');
      return;
    }
    const url = new URL(req.url ?? '/', 'http://internal');
    let p = decodeURIComponent(url.pathname);
    if (p.startsWith(CANVAS_PREFIX_PATH + '/')) p = p.slice(CANVAS_PREFIX_PATH.length);
    else if (p === CANVAS_PREFIX_PATH) p = '/';

    // --- operational endpoints (no artifact data, no authz) ---
    if (p === '/healthz') {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end('{"ok":true}');
      return;
    }
    if (p === '/readyz') {
      const ok = await this.ready();
      res.statusCode = ok ? 200 : 503;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(ok ? '{"ready":true}' : '{"ready":false}');
      return;
    }
    // /metrics is NOT served here: it lives on the internal metrics listener (METRICS_PORT),
    // which no public route points at. On this listener it is an ordinary unknown path.
    if (p === '/metrics') {
      this.generic(res, 404);
      return;
    }

    const cookie = req.headers.cookie ?? '';
    const authorization = req.headers.authorization ?? '';
    const reserved = p.startsWith('/_/');

    // --- frame route (artifact HTML + reporter, artifact data: authz required) ---
    if (reserved && p.startsWith('/_/frame/')) {
      const checked = validateArtifactKey(
        stripBucketSegment(p.slice('/_/frame/'.length), cfg.s3Bucket),
        cfg.artifactPrefixes,
      );
      if (!checked.ok) {
        this.generic(res, 400);
        return;
      }
      const key = checked.key;
      const gate = await this.gate(cookie, key, authorization);
      if (!gate.ok) {
        this.generic(res, gate.status);
        return;
      }
      await this.serveFrame(req, res, key, cookie, authorization);
      return;
    }

    // --- static bundle (no artifact data: no authz) ---
    if (reserved) {
      // `/_/` is the reserved marker, not a directory: the bundle root is staticDir.
      const file = safeJoin(cfg.staticDir, p.slice('/_/'.length));
      if (!file) {
        this.generic(res, 400);
        return;
      }
      let data: Buffer;
      try {
        data = fs.readFileSync(file);
      } catch {
        this.generic(res, 404);
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.statusCode = 200;
      res.setHeader('content-type', CONTENT_TYPES[ext] ?? 'application/octet-stream');
      res.setHeader('x-content-type-options', 'nosniff');
      // Vite hashes asset filenames; everything else stays revalidatable.
      res.setHeader(
        'cache-control',
        p.startsWith('/_/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
      );
      res.end(req.method === 'HEAD' ? undefined : data);
      return;
    }

    // --- wrapper page (artifact data only via later authz'd routes, but it names the
    // artifact, so the gate must allow it: docs/protocol.md §1) ---
    if (p === '/' || p === '') {
      this.generic(res, 404);
      return;
    }
    // Wrapper page: accept the core link shape `/_canvas/<bucket>/<key>` and the client
    // shape `/_canvas/<key>`; the canonical key (without bucket) is what authz and the
    // injected config use.
    const checked = validateArtifactKey(stripBucketSegment(p.replace(/^\//, ''), cfg.s3Bucket), cfg.artifactPrefixes);
    if (!checked.ok) {
      this.generic(res, 400);
      return;
    }
    const key = checked.key;
    const gate = await this.gate(cookie, key, authorization);
    if (!gate.ok) {
      if (gate.login && cfg.loginUrl) {
        // No session at all on an artifact that needs one: send the visitor through the
        // core's login and back here (the gate does the same for artifact reads). Says
        // nothing about the artifact: every unauthenticated non-pub key answers this way.
        res.statusCode = 302;
        res.setHeader('location', cfg.loginUrl.replace('{rd}', encodeURIComponent(req.url ?? '/')));
        res.setHeader('cache-control', 'no-store');
        res.end();
        return;
      }
      if (gate.status === 403) {
        this.accessRequired(req, res, key, accessLang(url.searchParams.get('lang'), req.headers['accept-language']));
        return;
      }
      this.generic(res, gate.status);
      return;
    }
    let html: string;
    try {
      html = fs.readFileSync(path.join(cfg.staticDir, 'index.html'), 'utf8');
    } catch {
      this.deps.log.error('client bundle missing: build client/dist');
      res.statusCode = 503;
      res.end('canvas client bundle not installed');
      return;
    }
    if (cfg.injectConfig) {
      // an anonymous visitor has no identity from the gate (authz.ts): it gets the anonymous caps
      // (fv8 U1: it was told the signed-in image cap, and would have been told the room cap)
      const anon = !gate.res.identity || gate.res.identity.anonymous;
      html = injectConfig(html, {
        artifactPath: key,
        dev: false,
        maxImageBytes: anon ? cfg.anonMaxImageBytes : cfg.maxImageBytes,
        // fv8 U1: the editor says the canvas is full before the server would refuse it
        maxDocBytes: anon ? cfg.anonMaxDocBytes : cfg.maxDocBytes,
        // "Ver original": the plain artifact on this host (the link the access-required page gives too)
        artifactUrl: this.plainArtifactPath(key),
      });
    }
    res.statusCode = 200;
    for (const [k, v] of Object.entries(WRAPPER_HEADERS)) res.setHeader(k, v);
    const anonymous = !gate.res.identity || gate.res.identity.anonymous;
    if (anonymous && !this.deps.anon.parse(cookie)) {
      // Anonymous visitor without a pseudonym yet: the server assigns one (anon.ts), within the
      // mint rate (fv6 M-A). Over it, the page is served without a cookie: the WebSocket join
      // mints one later or is refused with 1013, and the client retries.
      if (this.deps.anon.mint(clientIp(req, cfg.clientIpHops), 'http')) {
        const v = this.deps.anon.visitor('', url.searchParams.get('anon'));
        res.setHeader('set-cookie', this.deps.anon.setCookie(v.nonce, v.num, forwardedHttps(req)));
        this.deps.metrics.anonMinted.inc({ outcome: 'minted' });
      } else this.deps.metrics.anonMinted.inc({ outcome: 'refused' });
    }
    res.end(req.method === 'HEAD' ? undefined : html);
  }

  /**
   * Gate a route that reveals an artifact. Answers exactly like the gate would, with no
   * existence leak: deny → 403, gone → 404 (canvas object deleted), expired → 410 (canvas
   * object deleted).
   */
  private async gate(
    cookie: string,
    key: string,
    authorization = '',
  ): Promise<{ ok: true; res: AuthzResult } | { ok: false; status: number; login?: boolean }> {
    const { cfg, authz, manager } = this.deps;
    const res = await authz.authorize(cookie, key, authorization);
    const state = artifactState(res, cfg);
    if (state === 'gone') {
      void manager.expireRoom(key, 'gone');
      return { ok: false, status: 404 };
    }
    if (state === 'expired') {
      void manager.expireRoom(key, 'expired');
      return { ok: false, status: 410 };
    }
    // `unauthenticated` is the gate's answer for a visitor with no session (docs/plugins.md §1);
    // `anon_disabled` (authz.ts) the canvas's own for an anonymous visitor while anonymous drawing
    // is off: logging in is the way in for both.
    if (!res.allowed) return { ok: false, status: 403, login: (res.reason === 'unauthenticated' || res.reason === 'anon_disabled') && !isBearer(authorization) };
    return { ok: true, res };
  }

  /**
   * 403 on the wrapper: the access-required page (accessRequiredPage). The link is the plain
   * artifact URL on this host: the path of ARTIFACT_BASE_URL (the core's edge, "exactly like a
   * browser read", by default https://<publicHost>/<bucket>) plus the key.
   */
  private accessRequired(req: IncomingMessage, res: ServerResponse, key: string, lang: AccessLang): void {
    const link = this.plainArtifactPath(key);
    res.statusCode = 403;
    for (const [k, v] of Object.entries(ACCESS_HEADERS)) res.setHeader(k, v);
    res.end(req.method === 'HEAD' ? undefined : accessRequiredPage(link, lang));
  }

  /** The plain artifact URL on this host, path only: the path of ARTIFACT_BASE_URL plus the key. */
  private plainArtifactPath(key: string): string {
    const base = new URL(this.deps.cfg.artifactBaseUrl).pathname.replace(/\/+$/, '');
    return `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  private generic(res: ServerResponse, status: number): void {
    res.statusCode = status;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.end(status === 404 ? 'not found' : status === 410 ? 'gone' : status === 403 ? 'forbidden' : 'bad request');
  }

  private async ready(): Promise<boolean> {
    const { cfg } = this.deps;
    const now = Date.now();
    if (this.readyzCache && now - this.readyzCache.at < cfg.readyzCacheMs) return this.readyzCache.ok;
    let ok = false;
    try {
      ok = await this.deps.store.ready();
    } catch {
      ok = false;
    }
    this.readyzCache = { ok, at: now };
    return ok;
  }

  private async serveFrame(
    req: IncomingMessage,
    res: ServerResponse,
    key: string,
    cookie: string,
    authorization = '',
  ): Promise<void> {
    const { cfg, fetchImpl, log } = this.deps;
    const target = `${cfg.artifactBaseUrl}/${key.split('/').map(encodeURIComponent).join('/')}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), cfg.frameFetchTimeoutMs);
    let upstream: Response;
    try {
      upstream = await fetchImpl(target, {
        // The core's gate accepts the visitor cookie or a forwarded bearer token.
        headers: { ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}) },
        redirect: 'manual',
        signal: ac.signal,
      });
    } catch (err) {
      log.warn({ err: String(err), key }, 'frame fetch failed');
      this.generic(res, upstream_status_for_fetch_error(err));
      return;
    } finally {
      clearTimeout(timer);
    }
    if (upstream.status === 404) {
      void this.deps.manager.expireRoom(key, 'gone');
      this.generic(res, 404);
      return;
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      // The core must serve artifacts directly; following redirects could leak the
      // visitor cookie to another origin.
      this.generic(res, 403);
      return;
    }
    if (!upstream.ok) {
      this.generic(res, upstream.status === 403 ? 403 : 502);
      return;
    }
    const ctype = upstream.headers.get('content-type') ?? '';
    for (const [k, v] of Object.entries(FRAME_HEADERS)) res.setHeader(k, v);
    if (!ctype.includes('text/html')) {
      // Non-HTML artifacts are out of scope for v1 (docs/protocol.md §3); pass the bytes
      // through into the sandboxed frame unchanged.
      res.statusCode = 200;
      res.setHeader('content-type', ctype || 'application/octet-stream');
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('content-length', len);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const body = new Uint8Array(await upstream.arrayBuffer());
      res.end(body);
      return;
    }
    let html = await upstream.text();
    if (Buffer.byteLength(html) > MAX_FRAME_BYTES) {
      this.generic(res, 413);
      return;
    }
    let reporter: string;
    try {
      reporter = fs.readFileSync(path.join(cfg.staticDir, 'reporter.js'), 'utf8');
    } catch {
      log.error('reporter.js missing from client bundle');
      this.generic(res, 503);
      return;
    }
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.method === 'HEAD' ? undefined : injectReporter(html, reporter));
  }
}

function forwardedHttps(req: IncomingMessage): boolean {
  const xf = req.headers['x-forwarded-proto'];
  return (Array.isArray(xf) ? xf[0] : xf ?? '').split(',')[0].trim().toLowerCase() === 'https';
}

/** Internal listener: Prometheus metrics only (METRICS_PORT, never routed publicly). */
export function metricsHandler(metrics: Metrics) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const p = new URL(req.url ?? '/', 'http://internal').pathname;
    if ((req.method === 'GET' || req.method === 'HEAD') && p === '/metrics') {
      void metrics.registry.metrics().then(
        (body) => {
          res.statusCode = 200;
          res.setHeader('content-type', metrics.registry.contentType);
          res.end(req.method === 'HEAD' ? undefined : body);
        },
        () => {
          res.statusCode = 500;
          res.end();
        },
      );
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  };
}

/** Scripted callers (bearer token) must get the 403, never a login redirect. */
function isBearer(authorization: string): boolean {
  return /^bearer\s/i.test(authorization);
}

function upstream_status_for_fetch_error(err: unknown): number {
  const msg = String(err);
  if (msg.includes('abort') || msg.includes('timeout')) return 504;
  if (msg.includes('404')) return 404;
  return 502;
}
