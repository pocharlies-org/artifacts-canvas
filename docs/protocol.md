# artifacts-canvas — protocol (client ⇄ server ⇄ core)

Status: v1, 2026-11-10. This is the **single authoritative protocol document** for the whole
repository. The wire contract, the document schema and the attribution stamper live in the
shared workspace [`shared/`](../shared) (`@pocharlies/artifacts-canvas-shared`) and both sides
import them, so client and server cannot drift. The reference implementation of every server
duty below is the service in [`server/`](../server) (unit-tested in `server/test/`, and
end-to-end against the real server in [`client/e2e-server/`](../client/e2e-server)); the
in-memory dev room [`client/dev/yroom.ts`](../client/dev/yroom.ts) exists only for client
development and the client's own Playwright suite. When this document and the code disagree,
fix one of them in the same change.

Words: **MUST** / **MUST NOT** are requirements; everything else is advice.

## 1. Routes

All routes live on the artifacts host under the plugin prefix `/_canvas/` (core plugin
contract, design §8). The segment `_/` is reserved for the canvas itself, so an artifact key
can never collide with it. The ingress may forward the full `/_canvas/...` path or strip the
prefix; both work (the server strips `/_canvas` itself, and the ws route also accepts the
stripped `/ws/`).

| Route | Authz | What |
|---|---|---|
| `GET /_canvas/<artifact key>` | yes | The wrapper page: `client/dist/index.html` with an inline config (§2). Headers: the CSP in §1.1, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. |
| `GET /_canvas/_/assets/*`, `GET /_canvas/_/reporter.js`, `GET /_canvas/_/vendor/html-to-image.js` | no | The static bundle from `client/dist/` (build with `npm run build`; base path `/_canvas/_/`, override with `CANVAS_BASE`). `assets/*` are `max-age=31536000, immutable`, everything else `max-age=60`. They carry no artifact data, so they need no authz. |
| `GET /_canvas/_/frame/<artifact key>` | yes | The artifact HTML with the reporter injected (§3), fetched from `ARTIFACT_BASE_URL` with the visitor's cookie (and `Authorization` when present). Upstream 3xx is refused (403) — the credentials are never sent to a redirect target. Non-HTML passes through unchanged. |
| `WS /_canvas/_/ws/<artifact key>[?anon=NNNN]` | yes + re-check | The room of that artifact (§4). |
| `GET /healthz`, `/readyz` | no | Liveness, readiness (cached `store.ready()`: a one-key list of `<CANVAS_PREFIX>/`, which the prefix-scoped `plugin-canvas` user may do — a HeadBucket would be denied). Also served under `/_canvas/…` (prefix stripped). |
| `GET /metrics` on `METRICS_PORT` | no | Prometheus, on a **separate internal listener** (default `9091`; `0` disables it). The public listener answers `404` for `/metrics` and `/_canvas/metrics`. |

Every route that reveals anything about an artifact (wrapper, frame, ws) MUST first get
`allowed: true` from the core's `POST /_gate/plugin/authz` for that key and the visitor's
credentials (§7), and MUST answer exactly like the gate would for a denied artifact
otherwise (no existence leak). One exception mirrors the gate: when `LOGIN_URL` is set and
the gate answers `unauthenticated` (no session; not a bearer caller), the **wrapper** answers
`302` to `LOGIN_URL` with `{rd}` = the URL-encoded original path, so a visitor who opens a
canvas link first logs in and comes back. Frame and ws never redirect. A visitor the gate refuses
otherwise gets, on the **wrapper**, a `403` HTML page ("Access required"; in Spanish or Russian with
`?lang=es|ru` or a browser whose `Accept-Language` prefers one, `Vary: Accept-Language`) that links to the plain artifact URL (the path of `ARTIFACT_BASE_URL` plus the key),
where the core explains the refusal and offers its request-access form; the page is built from
the requested key only, so it is the same for every refused key. Frame and ws keep their plain
`403` / `4403`.

With anonymous drawing off (`ANON_ENABLED=false`, the chart's `anon.enabled: false` default) the
canvas has no anonymous visitors at all. A request that brings no credential (no `Authorization`,
and no cookie other than the canvas's own `canvas_anon`) is refused **before the core is asked**:
the core decides only on those headers (§7), so its answer could only be anonymous. The refusal
looks like the gate's `unauthenticated`: the wrapper answers `302` to `LOGIN_URL` (else `403`), the
frame `403`, the ws closes `4403`. A request with some cookie is asked as usual, and an anonymous
answer (`user.anonymous: true`, e.g. a session cookie the core no longer accepts on a `pub/` key)
is refused the same way. No visitor cookie is minted and no anonymous principal exists; signed-in
visitors are not affected, and neither are the core's own anonymous reads of `pub/` artifacts.
`ANON_ALLOWED_PREFIXES` does not express "off": it applies only while anonymous drawing is on.

### 1.1 Wrapper CSP (sent by the server)

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; connect-src 'self'; frame-src 'self';
frame-ancestors 'self'; base-uri 'none'
```

(`connect-src 'self'` covers `wss:` to the same host in current browsers.)

### 1.2 The artifact key end to end

The core's discovery links carry the bucket: `<read_base>/_canvas/<bucket>/<key>` (e.g.
`/_canvas/artifacts/pub/run/index.html`, from `ARTIFACTS_PLUGINS="canvas=/_canvas/;..."`),
while the client protocol speaks `/_canvas/<key>`. Both are accepted on every route
(wrapper, frame, ws): a leading segment equal to `S3_BUCKET` is stripped
(`paths.stripBucketSegment`). From there one canonical key drives everything:

```
core link      /_canvas/<bucket>/<key>   (or client shape /_canvas/<key>)
server route   strips /_canvas prefix + bucket segment → key
authz path     POST /_gate/plugin/authz  {"artifact": "/artifacts/<key>"}
S3 objects     <CANVAS_PREFIX>/<key>.ydoc         content   (default _plugins/canvas/<key>.ydoc)
               <CANVAS_PREFIX>/<key>.ydoc.ledger  ledger    (§8)
room name      <key>
```

Known ambiguity: an artifact key that itself starts with `<bucket>/` cannot be told apart
from a bucket-prefixed link; the bucket-prefixed reading wins (that is what the core emits).

## 2. Wrapper configuration

The client derives everything from the URL: on `/_canvas/runs/x/report.html` the artifact key
is `runs/x/report.html`, the frame is `/_canvas/_/frame/runs/x/report.html` and the socket is
`wss://<host>/_canvas/_/ws/runs/x/report.html`. The service MAY override any field with an
inline element in the wrapper HTML (JSON, HTML-escaped):

```html
<script type="application/json" id="artifacts-canvas-config">
{"artifactPath":"runs/x/report.html","title":"Nightly report","pageWidth":980,"maxImageBytes":2097152}
</script>
```

Fields: `artifactPath`, `room`, `frameUrl`, `wsUrl`, `vendorUrl`, `shareUrl`, `pageWidth`,
`title`, `lang` (`en`, `es` or `ru`: a deployment's default language, which takes the place of the
browser's languages; `?lang=` and the user's saved choice still win, design §6.5. The client accepts it
for future deployments; this server does not send it yet, it has no setting for it), `maxImageBytes`, `maxDocBytes` (the visitor's room cap:
`MAX_DOC_BYTES`, `ANON_MAX_DOC_BYTES` for an anonymous visitor; the editor says the canvas is
full before an image would pass it, fv8 U1), `artifactUrl` (the plain artifact on this host,
path only: the path of `ARTIFACT_BASE_URL` plus the key, the same link the access-required page
gives; "Ver original" opens it with `?raw=1`, which the core serves without the canvas), `dev`
(never `true` in production: it enables a local identity and the `?as=` / `?room=` /
`?artifact=` query parameters).

**Visibility** (`client/src/ui/canvas-pref.ts`, `ui/visibility.ts`). The canvas opens shown or
hidden: `?present=1` shown, in presentation mode; `?canvas=1` shown and `?canvas=0` hidden for
this visit; else the user's last choice of the toggle ("Mostrar canvas" / "Ocultar canvas"),
kept in `localStorage` per user (`artifacts-canvas:canvas:<user id>`), not per artifact; else,
on a first visit, hidden. Query parameters are never remembered. Hidden, the artifact looks
like the original page: the frame takes the whole view, the reporter stops holding the page
still (`mode`, §3) so it scrolls on its own, links and buttons work as with the interact tool,
and the annotations, toolbar and panels are hidden. A small pill, "✏️ Canvas · 3" (the
annotations in the room), opens the canvas; next to it, "👁 5 viendo · 2 anotando" (who else is
here, §6 "Viewing and annotating") and "Ver original". The connection stays, so the counts are
live, but a hidden canvas only views: its presence is its user (forced by the server) and the
status `cursor.viewing`, with no cursor, viewport, laser, presentation or following, and its
camera follows nobody. That state is set when the canvas hides; after it only y-protocols'
renewal goes out (every 15 s, §4.2).
A link to another page keeps `canvas=` when the URL had it.

## 3. Frame: the artifact, isolated

The client renders `frameUrl` in `<iframe sandbox="allow-scripts">` — never
`allow-same-origin` — so the artifact runs in an opaque origin: no cookies, no storage, no
same-origin access to the wrapper. The frame response MUST also carry
`Content-Security-Policy: sandbox allow-scripts` (defence in depth; the host stamps one token
wider on the plain artifact, `sandbox allow-scripts allow-downloads`, and the frame stays stricter
on purpose, see Links) and `Cache-Control: no-store`.

**Reporter injection.** The service MUST insert `client/dist/reporter.js` (or
`client/public/reporter.js`; same file) as an inline `<script>` right after the opening
`<head>` tag (fallback: after `<!doctype>`, else at the very start), escaping `</script` as
`<\/script`. Reference: `injectReporter()` in `client/dev/plugin.ts`, mirrored by
`injectReporter()` in `server/src/http.ts`. Non-HTML artifacts (PNG, PDF, text) are out of
scope for v1; the service may wrap them in a minimal HTML page.

**Why** (design §7 "scroll and size"): the iframe is laid out at a fixed page width
(`pageWidth`, stored in the document so every participant gets the same layout) and sized to
the artifact's full content height. It never scrolls; the canvas camera pans and zooms the
iframe and the drawings together, so world coordinates are artifact CSS pixels and
annotations stay on the element they were drawn on. Wheel and touch go to the canvas, except
with the interact tool (below), where the artifact takes the pointer. With native scroll on (opt-in),
at the zoom the page is read at the frame is instead a window as tall as the view and the document
scrolls in it ("Native scroll" below); world coordinates are the same.

**Viewport units and reveal scripts.** A frame as tall as the page breaks two things that pages
written as a "deck" of full-screen sections rely on, so the reporter, which runs before the page's
own scripts, changes them in canvas mode only:

- **Viewport units.** `vh` would be a share of the page's own height: a section of
  `min-height:100vh`, or a root font sized from `vh`, grows with the page, which grows with it,
  up to the frame's cap. In canvas mode the `vh` family (`vh`, `svh`, `lvh`, `dvh`, and `vmin`,
  `vmax`, which depend on it) resolves against a **reference screen**: as wide as the frame
  (`pageWidth`, the same for every participant) and 9/16 of that high, a 16:9 screen (551.25 px
  for 980). Every viewer, presenter and followers included, gets the same layout, whatever the
  window. `vw` already follows the frame's width and is left alone. The reporter rewrites the
  page's CSS in place, `100vh` into `calc(100 * var(--artifacts-canvas-vh, 1vh))`, and sets the
  variables on `<html>` in canvas mode; in native mode it removes them and the fallback is the
  real unit. It covers the page's `<style>` sheets (rules in `@media`, `@supports`, `@layer`,
  `@container`, nesting, `@keyframes`, `@import`), constructed and adopted sheets, rules added
  later (a new `<style>`, `insertRule`, `replace`/`replaceSync`) and inline `style` attributes as
  they are set. In a rule each declaration is rewritten on its own (`setProperty`, with its
  priority, the later ones set again in order so a logical twin such as `block-size` still wins),
  never through the block's `cssText`, so a `var()` shorthand stays; an inline `style` attribute is
  rewritten as written. Strings, `url()` and selectors are not touched. Not covered: a stylesheet loaded with `<link>` (from the opaque origin every
  such file is another origin and its rules cannot be read; a self-contained artifact has none,
  see known issues L-4), media queries on the height or orientation, and the `vb` family. The
  page's scripts read the rewritten form back (`el.style.height` is the `calc()` form). Root scroll
  snapping is off in canvas mode (the page scrolls there only as the wrapper asks: native scroll).
- **The screen height scripts read.** In canvas mode `window.innerHeight`, the root element's
  `clientHeight` (the viewport height older scripts and jQuery read) and `visualViewport.height`
  give the reference screen's height (551 for 980), as `100vh` does; in native mode the real
  ones. A script that sizes a full-screen scene to the screen (`renderer.setSize(innerWidth,
  innerHeight)`) drew a canvas as tall as the page on every frame (980 x 6615 px on a twelve-screen
  page), and one that sizes its sections to it grew the page with the frame. When a mode change
  changes the height the page sees, the page gets a `resize` (its scripts run before the wrapper
  says the mode, so a page shown as itself first reads the reference height). Scroll handlers see
  the whole page in view, as an `IntersectionObserver` does (below): a page that reveals what lies
  within `innerHeight` of the top when it scrolls never scrolls in canvas mode, so once the page
  has loaded, and each time the canvas is shown again, the reporter sends it one `scroll` during
  which these heights are the page's whole height. A reveal that waits for an animation frame
  after the scroll, or reads the height only at load, sees one screen.
- **Reveal scripts.** Pages that fade sections in as they scroll into view hide them until an
  `IntersectionObserver` reports them. In the frame, a cross-origin child of a transformed board,
  an observer with the implicit root is measured against the wrapper's viewport, so most sections
  never intersect and stay hidden on the board, in presentation mode and for followers. In canvas
  mode the reporter's stand-in reports every observed target as fully intersecting
  (`isIntersecting: true`, `intersectionRatio: 1`, its own rects) right after the task that
  observed it, once per canvas-mode period (a callback that observes its target again, an
  infinite-scroll sentinel, is not told again in a loop; `disconnect()` starts over), and never for
  a target past the frame's 100 000 px cap. In native mode the browser's observer
  reports, and every target is observed again so the page gets the real state at once. An
  observer with an explicit root (an element, or the document) measures inside the page: the
  constructor returns the browser's own observer for it.
- **The page's own navigation.** A deck moves between its screens with `scrollIntoView()` (arrow
  keys, its slide links). With native scroll (opt-in) the document scrolls, and the camera, and the
  followers, follow it (`pos`, below). Otherwise the frame cannot scroll in canvas mode, so the browser scrolls the
  frame's ancestors instead: the wrapper's stage, a scroll container. The wrapper turns that into
  a camera move once the scroll has stopped (200 ms): the stage goes back to 0 and the camera
  shows what the page scrolled to, so the presenter's viewport, and the followers with it, follow
  the deck. A tab that follows someone, or shows the page as itself, only puts the stage back.
  WebKit keeps such a scroll inside the cross-origin frame: there the deck's own arrows move
  nothing (its slide links still work, as anchors).

**Camera motion** (`ArtifactFrame.cameraMoved`, the reporter's frame hold). Every camera move
makes the artifact's frame render again: the browser tells the frame which part of it is in
view, and the move shows only once the frame has rendered. A page that animates on every frame (a
WebGL scene, labels laid out again each frame) keeps the frame's main thread busy, so a pan waited
on the page's own animation; with the canvas hidden the page scrolls by itself and does not
(measured on a deck with a WebGL backdrop: 77 fps and 37 % of frames dropped panning in canvas
mode, 120 fps scrolling hidden; 114 fps with the hold). So in canvas mode, while the camera moves
(a pan, a zoom, following a presenter, a glide to a slide, a native scroll), the wrapper says so
(`motion`, at most every 100 ms) and the reporter holds the page's `requestAnimationFrame`
callbacks and pauses its running animations (`document.getAnimations()`: CSS animations and
transitions, the Web Animations API; one the page paused or finished stays as it is); once no
`motion` has come for 250 ms the callbacks run, in one frame, in the order they were asked for, with
that frame's time, as the browser would have called them, and the animations go on from where they
were (`play()`; a CSS animation the API played no longer follows `animation-play-state`). A callback cancelled while held, or by an earlier
callback of the same flush, never runs; the flush itself is a frame whose id the page never got, so
it cannot cancel it. Videos and
timers go on. Native mode never holds, and nor does a snapshot (an export
taken while a follower's camera moves). A page that animates its own scrolling frame by frame
(each step a camera move in canvas mode) advances about every 250 ms.

**Native scroll** (`Editor.setCamera`, `camera.ts nativeScroll`, design §6.4; opt-in, `?scroll=native`
on the canvas URL, off by default). At the zoom the
page is read at (as wide as the view, or the presentation's) with the view inside the page, the
frame is a window as tall as the view (its height in artifact px, rounded up) and the wrapper moves
the document instead of the frame: `scroll-to` with the line at the top of the view, and the
reporter scrolls there at once (`behavior: 'instant'`) and answers `pos` with where the document
is and the last request it applied. Between requests it posts `pos` on every scroll (the page's own
navigation). The wrapper puts the window at that line of the page and the camera with it; a camera
change that lands elsewhere (a zoom, past the page top or end) ends it, and the frame is as tall as
the page again with the document at its top. A period starts with a `mode` message carrying
`scroller: true`, its `epoch` and the line to start at; until the window has its size (the resize
races the message) the reporter applies that line again on `resize`, and says nothing for up to
1 s, unless the page scrolls itself meanwhile (the document is neither at the line asked for nor
where the request left it): that is said at once, with the request's `seq` (the wrapper takes it
as the answer), and the reporter stops waiting. Every `pos` carries
the epoch and the wrapper drops one of another. A document that lands a request within 2 px of the
line (it snaps the scroll to pixels of its own) followed it, and the next move starts from the line
asked for. A new document in the frame (the page reloads or navigates itself) has a reporter that
starts over: the wrapper ends the period on the frame's `load` and starts one at the line on the
screen, and a request the old document never answered is dropped. The root keeps
`overflow: hidden` (no scrollbar, no user scrolling: the wheel goes to the wrapper, which asks)
and no snapping. A document that stays elsewhere three times in a row (a page that scrolls itself
back) keeps the transform for the rest of the visit. The reporter says it can do this with
`canScroll` in its `size` message; a wrapper never asks a reporter that has not said it.
Page keys outside a presentation (on the board: Page Up/Down, Home, End, and ↑ ↓ with nothing
selected; in the frame with the interact tool, the step keys the page left) scroll a little or a
screen, natively or with the camera, with or without the option.

**Presenting a deck** (`client/src/editor/slides.ts`, `Editor.stepSlide`). In presentation mode
→ ↓ Page Down Space step forward and ← ↑ Page Up ⇧Space step back, whatever the tool (laser, pen,
interact) and whatever is selected; a key typed into a text or a note stays the text's. The
wrapper asks the reporter where the page's slides are (`slides`): the tops of its scroll-snap
points (a deck snaps its screens), leaving out those inside an element that scrolls on its own
(a carousel). The camera brings the first slide below the line under the badge to the top (back:
the last one above it, so a view in the middle of a slide goes back to that slide's top; the page
top is always a stop), the same move as a same-document anchor, and the followers follow. With no
slide that way (a page without snap points, notes after the last slide) a step is most of a
screen, between the page top and the page end. With the interact tool and the focus in the frame
the key reaches the page first: when the page's own handler takes it (`preventDefault`, its own
navigation, see above) nothing more happens; when it leaves it, the reporter passes it on (`key`)
and the wrapper steps. A presentation opened from a link (`?present=1`) starts at the page top,
whatever the camera showed while the page loaded (it may have followed someone else's
presentation of the same page meanwhile), or, with a `#hash` (`?present=1#s3`), at the target of
that anchor once the reporter has said where it is (`slides` with `hash`; a hash the page lacks
leaves it at the top). *Presentar* clicked on the board keeps the reading position.

**Reading position.** While the canvas is hidden (native mode) the reporter notes the block the
user is reading: from 12 % of the view down, the first block box narrower than the view under the
centre (or a third, or two thirds) of it, outside any fixed or sticky layer, with its box on the
screen. When the canvas comes back and its layout is in place, the reporter posts where that block
is now (`reading`: x, y, width in artifact px) and where it was (left, top, width on the screen).
The wrapper takes it only within 3 s of showing the canvas, not while presenting or following, and
sets the camera so the block keeps its place and its width: zoom = old width / new width, never
wider than the view nor under 40 % of that. A page that fills its window fills the view; a page
whose column has a fixed width keeps that width. With no block, the page's width and the same share
of its height. It moves this tab's camera only.

**Laser in the hidden view** (`Editor.hiddenLaser`, `ArtifactFrame.setLaser`; design G2). With the canvas hidden the
user can turn on a laser pointer for their own screen, to point at the page while sharing it in a call: ✦ in the
quiet bar, or K (on the wrapper, outside a field, without ctrl, ⌘ or alt; or in the page, below); K or Esc turns it
off, and showing the canvas (a presentation too) turns it off. The wrapper says it to the frame (`laser`, `on`), and
again with the mode to every new reporter (its first message, every load), so a reload of the page keeps it. The
reporter acts on it only in native mode. While it is on:

- every element of the page gets the canvas laser's red-dot cursor (`html, html * { cursor: url("data:image/svg+xml,…")
  12 12, crosshair !important }`, the image of `.stage[data-tool="laser"]` in `client/src/ui/styles.css`; a unit test
  keeps the two equal). A page whose own CSP blocks `data:` images gets the crosshair;
- text cannot be selected or dragged (`user-select: none`, `-webkit-user-drag: none`, and `dragstart` is cancelled),
  so a press and a move point instead of selecting; a field still takes its text. Clicks are the page's own: links
  and buttons work;
- for a mouse (its main button) or a pen, the reporter posts `pointer` with the client point and `down: true` on the
  press and on every move while pressed (at most one per animation frame), and `down: false` on the release, a
  `pointercancel`, the window's `blur`, the pointer leaving the page and a move with no button held (a release that
  the page's own script swallowed before the reporter heard it). Touch posts nothing, so a finger scrolls the page as
  always. No pointer or wheel event is ever cancelled: the page scrolls itself (wheel, keys) as without it;
- the wrapper turns each point into stage px (the frame's and the stage's boxes; the camera is the identity while
  hidden, so they are world px) and draws the canvas laser's trail over the page (same colour, glow and 1 s fade;
  held while the press stands still), under the quiet bar and never taking the pointer, with no name tag and none of
  the others' trails. Nothing of it goes to the room: while hidden no awareness update carries a laser point or a
  cursor (`hiddenPresence` is unchanged; the wrapper does not rely on it).

In native mode the reporter also passes K on (`key`, `key: 'k'`), outside a field, without ctrl, ⌘ or alt, while
not composing, not a repeat of a held key, and only when the page's own handlers left it (the step keys' rule). The frame takes a `pointer` only
while its laser flag is on and in native mode, with finite numbers and a boolean `down`, clamped to the frame's size;
and a K only in native mode.

**Links.** The sandbox stays as it is: no `allow-same-origin`, no `allow-top-navigation`, no
`allow-popups`. The frame cannot navigate the wrapper or open a window by itself; the wrapper
does it for the user, in `client/src/artifact/links.ts`:

- With the interact tool (I) the iframe takes the pointer: the artifact's links, buttons and
  inner scrolling work, and nothing is drawn. Outside the page a drag pans. With the select
  tool, a plain click on the bare page (no shape under it, nothing selected) follows the link
  there, and the cursor is a pointer over a link (`probe`). The pen and the other drawing tools
  never reach the artifact: they draw over links.
- The reporter stops the frame's own navigation for a link click and posts the URL the frame
  resolved. A same-document anchor (`#id`, `#top`, `#`) never leaves the frame as a link: the
  reporter posts the target's position and the camera brings it under the top panels.
  `javascript:` links are left to the frame (the browser does not run them in a sandboxed frame).
- The wrapper takes only `http:` and `https:` URLs without credentials, at most 4096
  characters. Another file of this host (a relative link resolves to the frame route
  `/_canvas/_/frame/<key>`; a plain artifact URL `/<bucket>/<key>` or a canvas URL works too)
  opens that file's canvas in this tab: `/_canvas/[<bucket>/]<key>` as the current wrapper URL
  has it, keeping `lang`, with `present=1` while presenting, so annotations follow per page. The
  key is sanitised (`sanitizePath`); the server gates it like any other. The canvas's own routes
  (`/_canvas/_/…` other than the frame) open nothing. Any other http(s) URL opens in a new tab
  with `noopener,noreferrer`; so does an internal link clicked with ⌘/ctrl/shift, the middle
  button or `target="_blank"`. Everything else (`data:`, `blob:`, `file:`, `mailto:`, …) is
  blocked with a toast.
- A non-HTML file is saved, not opened. A link to a file under the artifact base (a relative link,
  or an absolute link to the plain artifact URL or to a canvas URL of the same bucket) whose last
  path segment has an extension other than `html` or `htm` (any case) is a `download`: the wrapper
  clicks an `<a download>` on the plain artifact URL `/<bucket>/<key>` in this tab, so the tab stays
  on its page, for a zip, csv, png, pdf, svg or txt alike. The URL is the artifact base and the
  sanitised, encoded key, with no query and no fragment; `target="_blank"` and the modifier clicks
  do not open a window for it, and a failed response (403, 404) leaves the page in place. A path
  ending in `/` is a page, never a file. The gesture rule of the `link` message below applies, so
  the artifact's own script can start a download only in the gesture window that rule allows (after
  a click of the viewer in the artifact), and only of an object the viewer may read. The frame itself
  never downloads: it has no `allow-downloads`.
  The core sends `Content-Security-Policy: sandbox allow-scripts allow-downloads` on every artifact
  read: a page of an artifact can start downloads and still has no same-origin access, no popups and
  no top navigation. A plugin's frame can stay stricter on purpose: downloads reach the user through
  the unsandboxed page of the plugin, never through the frame.
- The artifact's own scripts share the frame with the reporter and can post the same messages,
  so the wrapper checks more than their shape. A `link` or `anchor` message is taken only with
  a user gesture on the wrapper (`navigator.userActivation.isActive`: a click in the frame
  activates its ancestors too) **and** either within 1.5 s of the select tool's own `click`
  request, or with the interact tool while the focus is in the frame (the user clicked in it).
  A `wheel` is taken only with the interact tool while the pointer is over the frame, a `key`
  only with the interact tool while the focus is in the frame. With the canvas hidden, a `pointer` is taken only
  while the hidden view's laser is on and the pointer is over the frame (a release whatever the hover: it only ends
  a press), and a `key` K or Escape only while the focus is in the frame; a script that forges them at most draws a
  laser trail on this user's own screen, or turns this tab's laser on or off, and nothing reaches the room.
  A script posting on its own, or riding on a click made elsewhere on the canvas, gets nothing (`client/e2e/links.spec.ts`,
  `links-forge.html`). Nothing is fetched: the outcome is a navigation of this tab, a new tab or
  nothing. The wrapper CSP is unchanged.
- The gate cannot tell a click on a real link from any other gesture: after a user click or key
  press inside the artifact (the interact tool, or the canvas hidden), or a plain select-tool
  click on the page, the artifact's own script can open one external http(s) tab or navigate this
  tab to another canvas page of the same host, like any click-gated popup (one per gesture,
  `noopener,noreferrer`). It cannot do either without such a gesture.

**Background.** The board takes the artifact's own background, so the area around and beyond the
page is the page's colour, and a dark page sits on a dark board. The reporter posts the computed
`background-color` of `html`, else of `body` when `html` is transparent, else white; a colour
in another form (`oklch()`, `color()`) goes through a 1x1 canvas and is posted as `rgba()`. It
checks again when an attribute of the page changes (a theme toggle), when
`prefers-color-scheme` changes, and once a second (a transition, a late stylesheet), at most 4
times a second, and posts only a change. The wrapper takes only `rgb()`, `rgba()` and hex
colours of at most 64 characters (`client/src/ui/theme.ts`), composites a translucent one over
white, and writes the result as `rgb(r, g, b)` from the numbers: nothing the artifact wrote
reaches a style. Under a relative luminance of 0.4 the chrome goes dark (`body.theme-dark`) and
the shapes are drawn for a dark board (`client/src/model/colors.ts`), without changing what is
stored: `black`, the default ink, is drawn near-white (`#f1f3f5`, the swatch too), and a
highlighter stroke screens in a fluorescent ink at 0.7 opacity instead of multiplying at 0.38, so
it lightens the page under it. Multiply on a dark page darkens it almost to black and the stroke
looks behind the text. The export paints the highlighter layer with the same blend and the page's
own background under the snapshot.

**postMessage.** Only the following, validated on both sides (`event.source` is checked, and
the wrapper also requires the opaque origin `"null"` of the sandboxed frame; payloads are
clamped):

| Direction | Message |
|---|---|
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'size', w, h, native, canScroll}` content size, on load and on every resize; `native` is the mode it was measured in, and the wrapper drops a size of the other mode (a mode change still on its way). When the canvas is shown again the frame goes back to the last canvas-mode height, not the native page's. `canScroll: true`: this reporter does native scroll |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'title', title}` |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'scroll', x, y}` the artifact tried to scroll (canvas mode, no native scroll): the wrapper pans there |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'pos', x, y, seq, epoch}` native scroll: the document is scrolled to `y` (artifact px); `seq` is the last `scroll-to` applied, `epoch` the period's; see "Native scroll" |
| wrapper → frame | `{source:'artifacts-canvas', type:'scroll-to', y, seq, epoch}` native scroll: scroll the document to `y` artifact px, instantly; answered with `pos` |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'link', href, newTab}` a link was clicked (`href` absolute, as the frame resolved it; `''` when over 4096 characters); see "Links" |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'anchor', x, y}` a same-document anchor was followed: its target's position in artifact px |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'wheel', dx, dy, mode, zoom, shift, x, y}` a wheel over the artifact that no element of the page scrolled (interact tool) |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'key', key:'Escape'}` Escape pressed in the artifact (canvas hidden: it turns the hidden view's laser off) |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'key', key:'k'}` K pressed in the artifact outside a field, without ctrl, ⌘ or alt, and left by the page's own handlers (native mode only): the hidden view's laser on or off; see "Laser in the hidden view" |
| wrapper → frame | `{source:'artifacts-canvas', type:'laser', on}` the hidden view's laser on or off; sent when it changes and after the `mode` to every new reporter (its first message, every load); the reporter acts on it in native mode only |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'pointer', x, y, down}` the hidden view's laser (on, native mode): a mouse or a pen pressed or moved while pressed at (x, y), the frame's client px (`down: true`, moves at most once per animation frame), or released (`down: false`: up, cancel, blur, the pointer out of the page, a move with no button held); the wrapper clamps it to the frame |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'key', key, shift}` a key that steps a presentation (→ ↓ Page Down Space ← ↑ Page Up), pressed in the artifact outside a field and left by the page's own handlers (canvas mode); see "Presenting a deck" (outside a presentation, with the interact tool, it scrolls: "Native scroll") |
| wrapper → frame | `{source:'artifacts-canvas', type:'slides', id, hash}` where are the page's slides, and the target of `hash` (`''`: none)? Answered `{source:'artifacts-canvas-reporter', type:'slides', id, tops, target}`: the tops of the scroll-snap points in artifact px (at most 500; none in native mode), and `{x, y}` or `null`; the wrapper takes an answer only to an id it asked, and clamps every number to the page |
| wrapper → frame | `{source:'artifacts-canvas', type:'probe', id, x, y}` is there a link at (x, y)? Answered `{source:'artifacts-canvas-reporter', type:'probe', id, link}` |
| wrapper → frame | `{source:'artifacts-canvas', type:'click', x, y, newTab}` follow the link at (x, y), if any (the select tool's click) |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'bg', color}` the page's background colour (see "Background") |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'reading', x, y, w, left, top, nw}` after the canvas is shown again: the block read in native mode, now at (x, y), w wide (artifact px), was at (left, top), nw wide on the screen; see "Reading position" |
| wrapper → frame | `{source:'artifacts-canvas', type:'motion'}` the camera moves (canvas mode, at most every 100 ms): the page's animation frames and its animations wait until 250 ms after the last one; see "Camera motion" |
| wrapper → frame | `{source:'artifacts-canvas', type:'mode', native, scroller, epoch, y}` `native: true` while the canvas is hidden: the page scrolls on its own (and same-document anchors scroll it) instead of being held still; `scroller: true` (canvas mode): native scroll, a period `epoch` that starts at line `y`; sent on the frame's first message, on every load (each time followed by `laser`) and when native scroll starts or ends. In canvas mode the reporter listens to `wheel` (the interact tool's), in native mode it does not |
| wrapper → frame | `{source:'artifacts-canvas', type:'snapshot', id, rect:{x,y,w,h}, scale, lib}` export request; `lib` is the `vendorUrl` |
| frame → wrapper | `{source:'artifacts-canvas-reporter', type:'snapshot', id, dataUrl, partial}` a `data:image/png` of `rect`, or `null` when the page could not be captured; `partial: true` when part of it could not be read (an image or a background that did not load is left blank) |

The snapshot uses `html-to-image` (SVG `foreignObject`, no extra iframe, so it works in the
sandbox). Images the artifact loads from other origins cannot be captured from an opaque
origin and appear blank in exports. An image that cannot be read (that origin rule, a broken
image of the page, a relative image of a gated artifact: `docs/known-issues.md`) becomes a
transparent placeholder instead of failing the whole snapshot, and the reply says `partial`;
the wrapper then tells the user what the file lacks.

## 4. WebSocket room

`WS /_canvas/_/ws/<artifact key>?anon=NNNN` — one room per artifact key. The upgrade MUST carry an
`Origin` listed in `ALLOWED_ORIGINS` (default: the origin of `ARTIFACT_BASE_URL`, i.e. the public
artifacts host); a missing, `null` or foreign Origin is closed `4403` before any authz call (the
browser attaches the session cookie to cross-site upgrades). The client is the
stock `y-websocket` client (`WebsocketProvider`, BroadcastChannel disabled), so the room
speaks the standard y-websocket protocol: every message is `varUint type` + payload.

A room is **two Yjs documents** (§5, §6): the **content** document (`shapes`, `assets`, `meta`),
synced both ways over the standard SYNC messages, and the **ledger** document (`attribution`,
`users`, `history`, `writers`), which only the server writes and which travels server → client on
its own message type, LEDGER (102).

| Type | Name | Direction | Payload |
|---|---|---|---|
| 0 | SYNC | both | y-protocols/sync (step 1, step 2, update) |
| 1 | AWARENESS | both | y-protocols/awareness update |
| 2 | AUTH | server → client | y-protocols/auth (permission denied + reason) |
| 3 | QUERY_AWARENESS | client → server | — |
| **100** | **IDENTITY** | server → client | `varString` JSON `Identity` (below). MUST be the **first** message on every connection. |
| **101** | **NOTICE** | server → client | `varString` JSON `{kind, message?}`, `kind` ∈ `revoked`, `expired`, `readonly`, `rate-limited`, `too-large`, `too-costly` (a delete the server would need too long to apply at once, closed `4413`: the canvas is not full, fewer shapes at a time go through), `shutdown`, `busy` (a capacity refusal, closed `1013`: the client reconnects by itself) |
| **102** | **LEDGER** | server → client **only** | `varUint8Array` Yjs update (v1) of the room's ledger document. A client that sends a 102 is closed `4403` (`ledger is read-only`); its bytes are never applied. |

```ts
interface Identity {
  id: string;          // provider-qualified identity for logged-in users: bare lowercase UPN for Microsoft, "google:<email>" for Google; "anon:<visitor id>" (16 base64url chars) for anonymous pub/ visitors. ≤ 256 chars
  name: string;        // display name from the verified identity; "Anónimo NNNN" for anonymous. ≤ 128 chars
  anonymous: boolean;
  color?: string;      // "#rrggbb", optional; the client derives a stable colour from id otherwise
  attribution: 'server' | 'client';   // production: always 'server' (§5)
  readOnly?: boolean;  // the client disables editing
}
```

- Identity comes from the authz answer (`user: {id, name, anonymous}`), never from anything
  the client sends. **There is no client→server identity**: the server never parses an
  incoming `100`; one closes the connection (`1003`). For logged-in users `id` is the
  provider-qualified identity (`google:<email>` for a Google session, bare lowercase Entra
  UPN for Microsoft) and `name` is the display name the gate supplies; neither is ever set by
  a client.
- Anonymous pseudonyms are **assigned by the server**. Each anonymous browser holds an
  HttpOnly cookie `canvas_anon=<visitor nonce>.<NNNN>.<hmac>` signed by the server
  (`ANON_COOKIE_SECRET`, else a per-process key), set on the wrapper page or on the 101 of
  the upgrade. The nonce identifies the visitor (per-visitor caps; two tabs share one
  pseudonym). `anon=NNNN` (the number the client keeps in `localStorage`,
  `artifacts-canvas:anon`) is only a **hint** for a visitor without a cookie; a number held
  by another visitor on a live connection of the room is never given out again — the
  server picks a free one. The hint only ever chooses the **number shown**: the anonymous
  attribution id is `anon:<visitor id>`, an HMAC of the cookie's nonce, so a later visitor
  who gets a freed number shows the same label but never writes as — or is credited with —
  the earlier visitor's shapes and history. Logged-in connections ignore both. Anonymous
  connections are accepted only while `ANON_ENABLED` is on (§1: off, they are closed `4403` and
  never get a cookie) and only for keys inside `ANON_ALLOWED_PREFIXES` (default `pub/`);
  anything else is denied with reason `anon_outside_pub` (§7).
- Close codes (RFC 6455 private range; the client does not reconnect on 44xx, except `4429`,
  see below): `4403`
  forbidden (authz denied, revoked, or a forbidden write, §5), `4404` artifact gone, `4410`
  artifact expired, `4413` document/message too large (also a stored room that costs more than
  the joining principal's whole memory share, §10), `4429` rate-limited, `4503`
  restarting (client reconnects), `1013` try again later (room, principal or server capacity,
  join rate, server CPU, server memory, the core unable to answer authz; the client reconnects
  with backoff — a join is never refused with the terminal `4429`, fv5 M-6). `4401`
  (unauthenticated) is reserved and unused in v1 — the gate denies unauthenticated visitors
  as `4403`/`4404`. Send a NOTICE before closing when there is something to tell the user.
- After a `4429` the client waits and joins again (`client/src/collab/connection.ts`
  `RATE_LIMIT_BACKOFF`): 2 s, doubled on each `4429` in a row up to 30 s, plus up to 0.5 s of
  jitter; the streak ends once a connection stayed synced for 60 s. The tab stays editable while
  it waits (status `disconnected`, never read-only), and its edits go out with the step-2 answer
  of the next join. A rate limit is not a decision against the user: before this, one honest
  stroke on a 120 Hz screen left the tab read-only until a reload. Each retry is a join, so the
  join rate and the CPU budget still bound a client that keeps flooding.
- Re-check authz every `AUTHZ_RECHECK_SECONDS` (default 300; the chart ships 300) and on ACL
  change; on a deny send NOTICE `revoked`/`expired` and close 4403/4410. When the core could not
  answer (`core_error`: timeout, network error, 5xx; `malformed`) nothing was decided: the
  connection is not kept unverified (fail closed) but is closed `1013` with NOTICE `busy`, and
  the client reconnects and is checked again; a join while the core cannot answer is refused
  the same way (fv7 F6: a core blip closed every open tab with the terminal `4403` `revoked`).
- Without an IDENTITY message the production client stays read-only (it shows the document
  but never writes).

### 4.1 Sync handling (who sends what)

- **On join** the server sends, in this order: IDENTITY; LEDGER with the full ledger state;
  **SYNC step 2** with the full content state; **SYNC step 1** with the content state vector;
  then the awareness states. The two big frames are encoded **once per room version** and
  shared by every join of that version, and the content frames go out only once the ledger
  frame drained below 256 KiB (a peer that does not read never gets them queued); room
  broadcasts meanwhile wait and follow in order, and a client step 1 that arrives meanwhile is
  answered right after (fv5 H-1: every join copied the whole room into its socket's buffer). The step 1 is what makes edits made while disconnected arrive: the
  stock y-websocket client answers it with a step 2 holding everything the room lacks (shapes
  drawn while the socket was down, or while the server restarted), which the server treats as a
  plain client update. Without it, a reconnected client's next edit depended on clocks the room
  never received and was refused as `pending`. **The canvas client holds its local updates**
  from the moment a socket opens until it has answered that step 1: the answer carries every
  local change made until then, so nothing it sends can depend on clocks the room lacks (fv5
  M-2: y-websocket sends local updates as soon as the socket is open, and a keystroke typed while
  reconnecting reached the server before the answer). For any other client, a `pending` update
  no longer closes the connection: it is dropped (never applied) and answered with a fresh
  step 1, whose step-2 answer carries it (at most one request outstanding; 20 requests per
  connection, +1 every 2 s, then `4403`). A process that is shutting down joins nobody
  (close `4503`), so a reconnect always lands on the next process.
- **Client step 1** (state vector): the server answers with step 2 of the content for that
  vector **merged with the state vector the connection was sent in full at join** (every later
  change was broadcast to it): no state vector, empty or forged, gets the whole room a second
  time. The first answer of a connection is free; every later one is charged by its size to the
  connection's sync budget (`SYNC_BYTES_PER_SEC` / `SYNC_BURST_BYTES`), and a later step 1 with an
  empty state vector closes `4429`. Nothing is computed for a peer whose outgoing buffer is over
  `WS_MAX_BUFFERED_BYTES` (beyond the join burst): it is dropped (fv4 H1: 200 four-byte step 1
  messages from a socket that never read buffered 3 GB in the server).
- **Client step 2** and **client update** carry the same payload, `varUint8Array(update)`
  (y-protocols `writeSyncStep2` = `varUint8Array(encodeStateAsUpdate(doc, sv))` — there is **no**
  state vector in a step 2). Both are guarded (§5.3) and applied with the connection as
  transaction origin.
- Any other sync type closes the connection with `1003` (`unknown sync type`).
- The ledger is sent as a full state on join and then as each stamper transaction's update, to
  every connection (the sender included). It has no client → server direction.

### 4.2 Awareness (who sends what)

- **A tab sends its own awareness state and nothing else** (`client/src/collab/connection.ts`
  `sendOwnAwarenessOnly`): its changes, its renewals (y-protocols renews an unchanged state every
  15 s) and, when a remote update removes its state, the same state at a higher clock (y-protocols'
  re-announcement, so the others see it again). Its answer to QUERY_AWARENESS is its own state.
  The stock y-websocket 3.1.0 client sends every awareness update event, the ones fired by states
  it received included, so every tab sent every other tab's states back: the room's awareness
  traffic grew with the square of its size, the echoes counted against each tab's message bucket
  (§10), and a presentation of 10 tabs closed every tab `4429`.
- **The server relays each update once to every other member.** The sender does not get its own
  change back. A renewal (the same state at a newer clock) goes back to it as well: a stock client
  alone in its room hears nothing else, and y-websocket closes a socket that heard nothing for 30 s.
- **What the room relayed is not charged to the members it was sent to.** An AWARENESS message
  whose entries are all client ids the connection does not hold, at clocks the room already has
  (`isAwarenessEcho`, `shared/src/awareness.ts`: a stock client, or a tab still running an older
  canvas bundle, sending back what it received), is dropped like any foreign state and takes no
  token of the connection's message bucket, at most once per update relayed to that connection
  (the allowance is capped at its burst); `canvas_ws_awareness_echoes_total` counts them. Beyond
  that allowance such messages are charged as usual.
- **A tab sends presence only when it changed**, at most `SEND_HZ` times a second (§10): a patch
  that changes nothing is not set (y-protocols would send it with a newer clock). A follower's
  camera moves with the presenter's, and the follower publishes its own viewport once that camera
  stood still for 500 ms (`FOLLOW_SETTLE_MS`), not at the presenter's pace: a presentation adds
  the presenter's stream to the room, not one stream per member (`client/e2e-server/presence.spec.ts`).

## 5. Attribution: server-stamped, never client-written

Attribution must not be forgeable (design §4), so clients never write it — and since the third
independent verification they cannot even reach the document that holds it. In production the
server announces `attribution: 'server'` and MUST:

1. **Keep two documents per room.** The **content** document (`shapes`, `assets`, `meta`) is the
   only one client updates are applied to. The **ledger** document (`attribution`, `users`,
   `history`, `writers`) is written only by the stamper and sent read-only (LEDGER, §4). The
   server never applies a client byte to the ledger; any client message on the ledger channel
   closes the connection `4403`. (Why: with one shared document, every Yjs integration path —
   items without a parent, parked pending structs, zero-length structs — was a way to forge or
   erase attribution past the guard. With two, a guard bug can at worst let a malformed value into
   the content document; it can never name an author.)
2. **Apply each client update to the content document with the connection as transaction
   origin** (`applyGuarded(content, update, {identity})`, which wraps `Y.applyUpdate`). Both
   documents live in the room's worker thread (§12): the guard, this apply and the stamper run
   there, never on the main thread.
3. **Stamp** after every such transaction: `attachStamper(content, ledger, {userOf: origin =>
   conn identity})` from [`shared/src/stamper.ts`](../shared/src/stamper.ts)
   (`@pocharlies/artifacts-canvas-shared/stamper` — the same code the client uses in dev). It
   observes the content transaction and derives the created / updated / deleted shape ids from
   it alone (`transaction.changed`, its deletions), attributes them to the verified identity of
   the connection that sent it, and writes the ledger with origin `artifacts-canvas:stamper`:
   - `attribution[shapeId] = {createdBy, createdAt, updatedBy, updatedAt, deletedAt?}` (ms
     epoch; `createdBy`/`updatedBy` are the connection's identity `id`: the canonical
     `google:<email>` for a Google session, bare lowercase Entra UPN for Microsoft, or an
     anonymous pseudonym; `updatedAt` refreshed at most every 5 s per user; the entry is kept
     when the shape is deleted so an undo restores the original author, with `deletedAt` set;
     the server prunes it `ATTRIBUTION_RETENTION_DAYS` after the delete),
   - `users[userId] = {name, anonymous, color?}` for the user who made the change, where
     `userId` is the same identity `id` and `name` is the display name from the gate (never a
     client-supplied id or name),
   - `history.push({t, by, verb, shapeId, shapeType, geo?, highlight?, owner?})`, verbs
     `create | move | resize | rotate | edit | style | delete | order | group | lock`,
     rate-limited per (user, shape, verb) to one line per 10 s, the author's own creation
     gesture coalesced, capped at 300 entries,
   - `writers[clientId] = principal` (decimal Yjs client id → identity id), see 5.
   These ledger transactions are broadcast to every connection, including the sender.
4. **Guard the content document** before applying (`checkClientUpdate(content, update,
   {serverClient, mayWriteClient})`, same file; `forbiddenRootWrite` returns only the reason).
   Its job is schema/size safety and pending-state hygiene, not attribution. It resolves every
   NEW struct to its parent type — Yjs omits `parent` (and the map key) for an item that has a
   left/right origin, so origins are followed through the room for clocks it has and through the
   update for new ones — and every deletion through the room. Refused (close `4403`, update
   **not** applied):
   - a write or delete in any root other than `shapes`, `assets`, `meta` (an allow-list: a
     ledger-named root in the content document, a root left by a pre-split document, any
     unknown root);
   - `malformed`: a **zero-length** struct (Yjs integrates a zero-length item even at a known
     clock: over a live map entry it erases that entry and the document can no longer be
     encoded) or a **zero-length delete range** (Yjs throws re-encoding it); a delete set that
     is not canonical — ranges unsorted or overlapping, a client listed twice, bytes after it
     (fv5 M-4: Yjs applies every range as listed, but `Y.isDeleted` binary-searches them, so an
     unsorted list hid "this update also deletes its own new `type`", and one range repeated
     60 000 times was subtracted 60 000 times from the text length); a client that
     appears in more than one struct block (Yjs keeps only the last one); a same-client
     dependency on a clock at or after the struct's own;
   - `pending`: anything that would not integrate completely — a struct starting beyond the
     room's clock for its client, a hole (Skip) or non-contiguous clocks, an origin/parent that
     neither the room nor the update has (**for structs the room already has too**: Yjs
     resolves their dependencies before it skips them), a cross-client dependency cycle, a
     delete of clocks nobody wrote yet;
   - `server-client` (a struct carrying the content document's own client id),
     `foreign-client` (new clocks for a client id bound to another principal, or not yet
     bound and announced in another principal's awareness), `overlap` (a struct that only partly
     overlaps the room);
   - `shapes-schema` / `assets-schema` / `meta-schema`: §6 — for every new item at a field key,
     a deleted (`ContentDeleted`) one included (it deletes the value there: a live shape's
     `type` can never go away). The text and point caps count the **resulting** length: the
     room's, plus the new elements the update leaves alive (one it inserts and deletes again —
     an offline paste the UndoManager undid — adds nothing, fv5 M-1), minus the live room
     elements it deletes.
   The check is one pass, O(update) plus a binary search per room lookup: origin chains of any
   length are followed iteratively and memoised, and a delete range walks the room's struct
   array once. There is **no slow path**: the scratch copy of the room it used to rebuild for
   every update it could not resolve cost O(room) per message (fv4 H2: a 46-byte update took
   966 ms on a 7.7 MB room). What the single pass cannot resolve — an origin cycle, an item
   with neither parent nor origin, a room item outside every root, nesting deeper than the
   schema allows (`malformed`), a shape's `type` overwritten twice in one update
   (`shapes-schema`; clients never change a shape's type) — is refused; no honest Yjs encoder
   produces any of it. A malformed update that makes decoding throw counts as forbidden too.
   Each **principal** (a user, an anonymous visitor cookie) has a **CPU budget**
   (`CPU_MS_PER_SEC` / `CPU_BURST_MS`) shared by all its connections: the time the server spends
   on their messages (and on their joins) is charged to it, and a principal that keeps the event
   loop busy has its connections closed `4429` (fv5 M-5: 20 connections of one user each had
   their own budget). The server as a whole has one too (`CPU_TOTAL_MS_PER_SEC`, and
   `ANON_CPU_TOTAL_MS_PER_SEC` for all anonymous connections together): while it is used up,
   messages bigger than `CPU_SHED_MIN_BYTES` are refused with `1013` (the client reconnects and
   resends), small ones still pass, and so are joins that would load a room or encode it in
   full (fv6 M-A); a principal in debt has its new joins refused with `1013` until its budget
   refilled. Loading a room counts against the server-wide budgets. A join gets the room as an
   encoded snapshot plus the updates broadcast since (the snapshot is shared by every join and
   encoded again only once those updates outgrow it: 256 messages, or a quarter of its size), so
   a client that changes the room before every join no longer makes every join encode it.
   Debounced saves (which encode the whole room too) share a server-wide CPU budget
   (`SAVE_CPU_MS_PER_SEC` 50 ms/s, burst 1 s): a save that is due waits while it is used up, so
   tiny edits in many big rooms cannot keep the server busy saving; the flush on last leave and
   on shutdown never waits. A visitor cookie whose join budget is used up, or whose principal is
   in CPU debt, is refused before the core is asked. One message costs at most O(its size), and its size is
   capped (§10): about 3 s of guard on this hardware at the old 8 MiB cap (4 MiB since fv7).
   **Whatever the apply does, the room never keeps pending state**: `applyGuarded` drops any
   parked structs/deletes in a `finally` — also when `Y.applyUpdate` throws half-way (a throw
   used to skip that check and leave the room pending, refusing every later writer as
   `room-pending`) — the sender is closed `4403` and the room is marked dirty. Saves encode the
   integrated documents only, and a stored object that has pending state is cleaned on load.
5. **Bind client ids.** A Yjs client id is bound to the first principal that adds clocks to it,
   in the ledger's `writers` map, so the binding is persisted and survives a room reload or a
   server restart. Nobody else may extend it (`foreign-client`). Awareness alone never binds an
   id: a state announced for an id the ledger binds to another principal is dropped, and an
   awareness claim only blocks ids that have no clocks yet. (An id with clocks from a document
   stored before the bindings existed is bound by its first writer.)
6. **Overwrite the awareness `user` field** of every awareness update from a connection with
   that connection's identity, so live cursors and labels cannot lie either. States for
   clientIds already owned by another connection are dropped. Every state is reduced to the
   presence schema of §6 (`cleanPresenceState`: only the known fields, typed and bounded, a
   field that does not fit is dropped; `laser.pts` at most 60 points; a state over 16 KiB of
   JSON is dropped unread), and the client applies the same check to what it receives (fv4 M3:
   `{laser: {pts: null}, status: 5}` made every other viewer throw). A connection holds **one**
   state (its own client id: the first it announces; a removal frees the slot) and a room at
   most `MAX_AWARENESS_PER_ROOM` (50): more are dropped (fv5 M-7: one 2 MiB message announced
   72 000 client ids and every viewer kept and walked them all).

`attribution: 'client'` exists only for development against a plain relay (e.g.
`npx y-websocket`): the client then runs the same stamper for its own transactions, into a
ledger document local to that tab (the ledger has no outgoing channel, so it is never shared).
Never announce it in production.

## 6. Document schema (Yjs)

| Document | Root | Type | Written by | Content |
|---|---|---|---|---|
| content | `shapes` | `Y.Map<Y.Map>` | clients | one Y.Map per shape, key = shape id |
| content | `assets` | `Y.Map<string>` | clients | pasted images as data URLs, key = asset id (client caps at `maxImageBytes`, default 2 MiB, downscaled to ≤1600 px). The client writes an asset in the transaction that creates the image shape naming it, and deletes it in the transaction that deletes the last shape naming it (an undo brings both back); the server drops deleted data (Yjs garbage collection) and measures the room again at its next save |
| content | `meta` | `Y.Map` | clients | `pageWidth` (set once by the first client) |
| ledger | `attribution` | `Y.Map<Attribution>` | server | §5 |
| ledger | `users` | `Y.Map<UserInfo>` | server | §5 |
| ledger | `history` | `Y.Array<HistoryEntry>` | server | §5 |
| ledger | `writers` | `Y.Map<string>` | server | Yjs client id (decimal) → principal, §5.5 |

Enforced schema of the content document (server guard `shapes-schema`/`assets-schema`/
`meta-schema`, the same rules the client reader applies to skip a malformed entry instead of
throwing; all in [`shared/src/model.ts`](../shared/src/model.ts)): every direct child of `shapes`
is a `Y.Map` (never a number, string, `null`, array or text); a new shape carries a `type` from
the list below in its first update and a live shape never loses it (not by a delete, not by a
deleted item at the key); `x, y, w, h, rotation, index, opacity, bend, ow, oh` are finite numbers
within ±1e9; `locked, highlight, done, pen, fixedWidth` booleans; `id, groupId, name, assetId`
strings ≤ 1024; the **style enums come from shared allow-lists**: `color` ∈ `COLOR_NAMES`
(`black grey violet pink blue light-blue orange yellow red green light-green white`), `fill` ∈
`none semi solid pattern`, `dash` ∈ `solid dashed dotted draw`, `size` ∈ `s m l xl`, `font` ∈
`draw sans serif mono`, `arrowheads` ∈ `none end both dot`; `geo` one of `GEO_KINDS`;
`start`/`end` terminals `{x, y, bind?: {shapeId, nx, ny}}` with no other keys and a plain
prototype; `text` a `Y.Text` (or a string) of **at most 10 000 characters** (`MAX_TEXT_LENGTH`,
counted across inserts and deletes; the client renders at most that many of whatever a document
holds — fv4 H3); `points` a `Y.Array` (or array) of
finite numbers, **at most 300 000** (`MAX_POINTS`), counted across appends; unknown fields only
plain JSON values, never nested types. **Forbidden keys**: `__proto__`, `constructor`,
`prototype` are never a shape id, a field name, an asset id, a meta key, or a key inside a JSON
value (a decoder assigns `o[key] = v`, so such a key gives the value an attacker-chosen
prototype); map keys are 1–256 chars. `assets` values are **base64 data URLs of a raster image**,
`data:image/(png|jpeg|gif|webp);base64,…`, and nothing else (`ASSET_DATA_URL`; the client
renders nothing else either and re-encodes other pasted formats as PNG — fv4 M2: an asset
`/oauth2/sign_out` logged every viewer out); `meta` values plain JSON (no nested types). The client reader also needs both terminals on lines/arrows, uses the map key as
the shape id, reads only the known shape fields into a null-prototype object, falls back to the
default for a style value outside its allow-list, and renders each shape in its own try/catch
(one bad shape never aborts a render pass).

Shape map fields (types in [`shared/src/model.ts`](../shared/src/model.ts)): `id`, `type`
(`draw | line | arrow | text | note | geo | frame | image`), `x, y, w, h, rotation`
(radians), `index` (z order), `groupId`, `locked`, style keys `color, fill, dash, size, font,
arrowheads, opacity`, and per type: `points: Y.Array<number>` (flat `x, y, pressure`,
appended live while drawing), `highlight, ow, oh, done, pen` (draw);
`start, end: {x, y, bind?: {shapeId, nx, ny}}, bend` (line/arrow); `text: Y.Text` (text,
note, geo label), `fixedWidth` (text); `geo` (geo); `name` (frame); `assetId` (image).

The laser pointer, cursors, viewports, presenting and following live **only in awareness**,
never in the document:

```ts
interface PresenceState {
  user: {id, name, color, anonymous};          // overwritten by the server (§5.4)
  cursor?: {x, y} | null;                      // world coordinates
  status?: 'cursor.typingNote' | 'cursor.typing' | 'cursor.laser' | 'cursor.viewing' | null;  // 'cursor.laser': drawn as a laser dot; 'cursor.viewing': the canvas is hidden
  laser?: {pts: [x, y, tMs][], now: tMs} | null;  // last ~1 s of the trail
  viewport?: {x, y, w, h} | null;              // the world rectangle this person sees
  presenting?: boolean;
  following?: string | null;                   // user id
}
```

**Viewing and annotating** (`client/src/collab/presence.ts` `audienceOf`). A session
*annotates* when its canvas is shown: its presence has a viewport and its status is not
`cursor.viewing` (a hidden tab of an older bundle publishes neither, and counts as viewing). A
person is *viewing* when any of their sessions is in the room, and *annotating* when any of them
annotates; the annotating people are counted among the viewing ones. People are counted by user
id, so several tabs or devices of one person count once, and this user, in all of their
sessions, is never counted: every number is about the others. The hidden canvas's pill and the
shown canvas's top bar say "👁 5 viendo · 2 anotando" ("👁 5 viewing · 2 annotating"; "👁 5" on a
phone), and nothing when nobody else is here; the left panel lists them under "Ahora aquí",
annotators first.

Presenting and following are decided in each tab from these states
(`client/src/collab/follow.ts`). A presenting tab follows nobody. Every other tab follows a
presenting tab on its own, the presenter's own other tabs and devices included (by awareness
client id, not by person; the tab itself is never a candidate). A follower that stops following
is left alone until that presenter stops; when the presenter stops or its state goes away (it
disconnected), its followers are released. Two presenters at once: followers keep the one they
follow, newcomers take the lowest client id. The presenter's viewport and laser go out at the
awareness pace like cursors; a follower sends nothing while the presenter's laser moves, and its
own viewport only once its camera stood still for 500 ms (§4.2), so a presentation adds one stream
to the room whatever its size. While the laser is held still its last point is sent again every
300 ms (at most about 3 messages/s) so it does not fade for the others.

## 7. AuthZ: the core contract (matches core `gate/gate.py` + `docs/plugins.md` §1)

On every connect, and every `AUTHZ_RECHECK_SECONDS`, the server calls the core's internal
gate:

```
POST {GATE_AUTHZ_URL}            # e.g. http://artifacts-core:8081/_gate/plugin/authz
Content-Type: application/json
Cookie: <visitor cookie, verbatim>            # the gate accepts cookie or bearer
Authorization: <bearer token, verbatim, when present>

{"artifact": "/artifacts/<key>"}  # key percent-encoded per segment; gate does urlsplit + unquote
```

Status codes and their handling:

| Status | Gate meaning | Server action |
|---|---|---|
| `200` | decision (denials included; anonymous deny is `allowed:false`) | accept iff `allowed: true` and body well-formed |
| `400` | malformed body, path outside `/artifacts/`, or key the gate refuses | deny (`bad_path`) — logged as a validation divergence |
| `405` | non-POST | deny (`core_error`) |
| `500` | identity-backend error | deny (`core_error`) |
| network error / timeout / malformed JSON | — | deny (`core_error`) — **fail closed**, retryable: `1013` `busy` on the WebSocket (§4) |

Body: `{allowed, reason, user:{id,name,anonymous}, artifact:{key,expires,ttl}}`.

- `user.id` (1–256 chars) and `user.name` (1–128) are required for identified visitors; the
  identity the server sends in IDENTITY and writes into awareness and the ledger comes **only**
  from this answer. `user.id` is provider-qualified (`google:<email>` for a Google session,
  bare lowercase Entra UPN for Microsoft) and `user.name` is the display name; clients cannot
  set either.
- `user.anonymous: true` (the gate sends `id: null`, `name: "anonymous"`) is accepted only
  while `ANON_ENABLED` is on (else it is denied with reason `anon_disabled`, and a visitor
  without credentials is denied with it before the gate is asked, §1) and only for keys inside
  `ANON_ALLOWED_PREFIXES` (default `pub/`; a list with no prefix accepts none); anything else
  is denied with reason `anon_outside_pub`. The server composes the anonymous identity itself (§4:
  `anon:<visitor id>` bound to its signed cookie, label `Anónimo NNNN` server-assigned,
  `?anon=` only a hint for the number).
- `artifact.ttl` is an **integer number of days** (or null); valid values (0–999) are copied
  onto the canvas object as an S3 tag `ttl=<n>` (design §6.3). `artifact.expires` is an ISO
  8601 datetime (ACL `expires`, else lastModified + ttl) — a past value means expired even
  when `allowed: true`, so canvas data never outlives the artifact. It is read only on an
  `allowed: true` answer: the core tells `expired`/`object-missing` (and the expiry) only
  to a visitor who would otherwise be allowed, and the canvas never derives `410` for a
  denied one either, so a stranger always gets the plain `403`/`4403` (no existence leak).
- `reason` is informational for the decision; the server only classifies it for expiry:
  expired → `expired`; gone → `object-missing` (gate: allowed-but-HEAD-404). Both
  configurable via `EXPIRED_REASONS` / `GONE_REASONS`.

## 8. Persistence

Two S3/MinIO objects per artifact (default prefix `_plugins/canvas`), both with the artifact's
`ttl` tag:

```
<CANVAS_PREFIX>/<artifact key>.ydoc          content document
<CANVAS_PREFIX>/<artifact key>.ydoc.ledger   ledger document
```

(Not `<key>.ledger.ydoc`: that is also the content object of an artifact named `<key>.ledger`.
Content objects always end in `.ydoc`, ledgers in `.ledger`, so the families never collide.)
The room loads both on first join into its worker (§12; `Y.applyUpdate`, origin `'load'` —
never stamped, never re-broadcast; the ledger first; every connection that arrives during the
load waits for it, and a failed load leaves no room behind), saves debounced (`SAVE_DEBOUNCE_MS`)
and flushes on last leave and on shutdown; each save writes the ledger, then the content. Saves
are serialized. Every change since the last save that reached storage is also kept, in order, in
the room's write-ahead log on the main thread (the updates the documents emitted: what was
broadcast); a save truncates it once both objects are written. A save that fails is retried by
itself (`SAVE_DEBOUNCE_MS` x 2^failures, at most 30 s; a change meanwhile still saves after the
debounce). While the saves fail the log is bounded: past `WAL_MAX_DOCS` (4) x `MAX_DOC_BYTES`
the room refuses every write `1013` `busy` (nothing is applied: the clients keep their edits and
send them again once they reconnected) until a save reaches storage; what the log holds beyond
the room's own size counts in the memory budget (§11); and a room whose changes are not in
storage is not evicted when its last connection leaves (before, it was, and the edits since its
last save were lost: fv4 L2), it is once a save succeeds.
Credentials are scoped by the core to `_plugins/canvas/` (Get/Put/Delete/List on the prefix
only).

**Migration.** A content object stored before the split holds `attribution`/`users`/`history`
itself. On load, their live entries are copied into the ledger (entries the ledger already has
win) and deleted from the content document, and both objects are saved back (metric
`canvas_legacy_migrations_total`). Deleting rather than rebuilding keeps every content struct id
stable for tabs that were open across the upgrade.

## 9. Expiry and orphan sweep

When authz (connect, re-check, or HTTP gate) says expired/gone, the server refuses or drops
the room (NOTICE + `4410`/`4404`) and **deletes both canvas objects** (content and ledger). A
periodic sweep (`SWEEP_INTERVAL_SECONDS`, default 3600) lists the prefix, asks the gate once per
artifact found (from a content or a ledger object), and deletes both objects of every artifact
that is gone or expired. It asks with no credentials for the server itself, so the anonymous-drawing
switch (§1) does not apply to it: with anonymous drawing off it still asks the gate.

## 10. Enforcement summary (the server enforces; defaults)

- **Path validation** before anything else: reject traversal, control chars, encoded
  traversal, absolute paths, and the reserved namespaces `_gate/`, `_plugins/`, `_/`,
  dotfiles (`.acl.json`). Optional allowlist `ARTIFACT_PREFIXES`.
- **Two documents** (§5): client updates reach only the content document, applied with the
  connection as transaction origin; `attribution`/`users`/`history`/`writers` live in the ledger
  document, written by the stamper only. A client message on the ledger channel, or a content
  update the guard refuses, closes `4403` and is **not** applied (`checkClientUpdate`, throw
  treated as forbidden); the apply itself never leaves pending state (`applyGuarded`). Text
  holds characters only: a formatting or embed item in a shape's `text` → `4403` (fv9 D: the
  client never formats, and formatting items made Yjs copy the attribute map per character).
- **Isolation** (§12): the documents, the guard and the apply of every room run in a worker
  thread of the room's own, with a heap limit; the main thread waits for each answer with a
  watchdog (`WORKER_MESSAGE_TIMEOUT_MS` 1 000 + `WORKER_TIMEOUT_NS_PER_BYTE` 1 000 per byte of
  the message, the apply up to twice its estimate on top). A message that makes its room's
  worker miss the watchdog, run out of heap or crash closes its sender `4413` (notice
  `too-large`) with a **strike**, and so does an update the guard refuses for the work it would
  cost (cuts, merges, deletes, placement over the caps, client blocks: `4413`), except one that
  only deletes: an honest bulk delete of thousands of shapes another session wrote can be one, so
  it is refused `4413` with notice `too-costly` and no strike (the guard that refused it cost only
  its own time, charged to the sender; the editor deletes big selections `DELETE_BATCH` (1 000)
  shapes per update: 414 ms estimated at most for a room past the size cap,
  `server/test/fv9/delete-batch.ts`); `WORKER_STRIKES` (3) within `WORKER_STRIKE_WINDOW_MS` (10 min)
  refuse the principal's joins and writes for `WORKER_STRIKE_COOLDOWN_MS` (10 min) → `1013`;
  anonymous visitors also per client IP (when `CLIENT_IP_HOPS` says where it is) and all
  together after `WORKER_ANON_POOL_STRIKES` (10). The room is rebuilt in a fresh worker and
  nobody else is closed. One client message is processed at a time over all rooms
  (`WORKER_APPLY_CONCURRENCY` 1, the memory formula reserves one).
- **Messages in flight** (§12): a client message (sync step 1, step 2, update) counts from its
  receipt until its room's worker processed it, at its size and at least 2 KiB. A connection,
  and a principal over all its connections, with two messages of the largest size in flight
  (1 MiB at least: 8 MiB, anonymous
  2 MiB) is no longer read until they are processed (TCP backpressure); a message bigger than
  `CPU_SHED_MIN_BYTES` (16 KiB) that would take everything in flight past
  `WORKER_INFLIGHT_BYTES` (64 MiB) → `1013` `busy` (metric `canvas_ws_rejected_total{reason="inflight"}`);
  a smaller one (an honest edit) is taken, and its connection is not read while it has more in
  flight and the total is over the cap. A message that arrives on a connection no longer read (it
  was in the same read) → `1013` `busy`, no strike (`canvas_ws_rejected_total{reason="inflight_paused"}`).
- **Incoming** (§12): a message longer than the message cap plus 64 KiB closes `1009` before it
  is read (`maxPayload`; it was a fixed 8 MiB); a connection that sent part of a message (a frame,
  or fragments without the last one) and not its end within `WS_INCOMING_TIMEOUT_MS` (30 s) + its
  bytes at `WS_INCOMING_MIN_BYTES_PER_SEC` (32 KiB/s) → dropped (`canvas_ws_rejected_total{reason="incoming_timeout"}`),
  whatever pongs it sends.
- **Awareness hardening** (§5.4): the `user` field is overwritten with the verified
  identity; states for clientIds already owned by another connection are dropped; every state
  is reduced to the presence schema. Each update is relayed once to the other members; a member
  that sends back what the room relayed to it is not charged for it, up to what was relayed (§4.2).
- **Limits** (anonymous gets the stricter set): messages `120/s` burst 240 (anon 30/60) →
  `4429` (the client keeps under it at any display rate: it merges its content updates into at
  most 30 messages/s and sends its own awareness, never another tab's, at most 30 times/s, 12/s
  each anonymous, never once per animation frame; the batches of a big delete stay separate messages, `client/src/collab/pacer.ts`); message size 4 MiB (anon 1 MiB) → `4413`; room size 5 MiB (anon 1.25 MiB), **content
  plus ledger** → `4413` (all of them lowered at start to what the memory budget holds, see
  "Loaded rooms" below; the ledger an update will add is counted ahead, `ledgerBound` §11),
  where every **cut** an update makes in an item counts `SPLIT_COST_BYTES` (32) on top of its
  size: an insert whose origin or right origin names a clock inside an item, a struct the room
  has re-sent with such an origin (Yjs resolves it before it skips the struct), a delete range
  that starts or ends inside a live item, in the room's items or the update's own (fv5 L-2:
  deleting every other character grew a room 8x with "deletes only"; fv8 P1: inserting a point
  between every two points of two strokes, 3.97 MB, was stored at 7.5 MiB against an estimate of
  4.28; an update that only removes whole items always passes); an update with more than
  `MAX_SPLITS_PER_MESSAGE` (5 000) cuts, or more than `MAX_CLIENTS_PER_UPDATE` (256) client
  blocks, or whose cuts, placement, merges and deletes Yjs would need more than `MAX_APPLY_MS`
  (1 000 ms; 50 before fv9) for by the server's estimate → `4413` for that connection (fv8 P2:
  Yjs copies an item for every cut, and scans every item between a new item's origin and its
  right origin: the 3.97 MB update held the event loop 53-65 s, 2 000 forged items with far right
  origins 20 s; fv9 A-C: it merges structs that continue each other by concatenating their
  contents and splices the client's struct array per run merged — 20 000 one-number items ran
  the server out of heap, 100 000 pairs took 5.4 s, a delete-only update of 80 000 ranges 8.6 s;
  fv9 E: 20 000 client blocks made the guard itself quadratic; the guard counts all of it, §11);
  the apply of an update is charged to the CPU
  budgets below **before** it runs, by its estimate, and one they cannot cover → `1013` `busy`
  (an estimate under 1 ms is charged after, as any message); room connections 50 (anon rooms 10)
  → `1013`; connections per logged-in user 8 and per anonymous visitor 2, **over all rooms** →
  `1013`; joins per user 30/min burst 20, per anonymous visitor cookie 10/min burst 6, per room
  for anonymous joins **without** a visitor cookie 60/min burst 30 (a refusal sets the cookie,
  within the mint rate, so the retry of an honest browser has a bucket of its own), per client
  IP for anonymous joins 30/min burst 20 when `CLIENT_IP_HOPS` says where the IP comes from →
  `1013`; **new anonymous visitors** (visitor cookies, each a principal with budgets of its own)
  minted at most 120/min burst 60 by the wrapper page and as many by cookieless joins, and
  10/min burst 10 per client IP (fv6 M-A: one client minted 1 000 visitors with HEAD requests)
  → the page without a cookie, the join `1013`; sync answers after the first 1 MiB/s burst
  4 MiB (anon 256 KiB/s, 1 MiB) → `4429`; CPU per principal 250 ms/s burst 5 s (anon 60 ms/s,
  1 s) → `4429`, and its new joins `1013` while in debt; CPU of the whole server 600 ms/s burst
  6 s (all anonymous connections 150 ms/s, 1.5 s) → messages over 16 KiB, and joins that would
  load or encode a room, `1013`; awareness one state per connection, 50 per room → dropped.
  **Outgoing data** (fv5 H-1): a peer's buffer over 8 MiB beyond its join payload → dropped on
  the next send, or by a timer after `WS_SLOW_CONSUMER_MS` (10 s); the join payload must drain
  at `WS_JOIN_MIN_BYTES_PER_SEC` (32 KiB/s, 30 s floor); a peer that answers no WebSocket ping
  for two `WS_PING_INTERVAL_MS` (30 s) rounds and drains nothing → dropped; everything held for
  all peers together (join frames counted once per room snapshot) over
  `WS_OUTGOING_BUDGET_BYTES` (256 MiB) → peers that stopped reading (`WS_STALL_MS`, 3 s without
  draining 32 KiB/s while holding more than 256 KiB) are dropped first, then principals holding
  more than an eighth of the budget, then the biggest holders; a join is refused `1013` only
  when it does not fit once the stalled peers are gone (fv6 L-A: paused sockets held the budget
  and honest joins were refused), or when its principal already holds more than an eighth. A
  join of a principal that holds nothing may go 25% over the budget (a peer that just stopped
  reading is known as stalled only after `WS_STALL_MS`); the sweep, every second, brings the
  total back under it.
  **Loaded rooms** (fv6 H-1, fv7 F1, §11): every loaded room's estimated cost is charged to the
  principal whose join loaded it, and what each accepted update adds to the room to the principal
  that sent it, in full (never split with the others connected: readers pay nothing); what a
  principal wrote stays charged to it while the room stays loaded, also after it left, while
  its load charge moves to the principals still connected, as far as their shares hold it (fv8
  U2); each save replaces the estimates of the updates since the previous one by what the room
  measures. A join that would
  load a room past **85%** of the room memory budget (derived from the V8 heap limit,
  `ROOM_MEMORY_BUDGET_BYTES`), and an update that would grow the loaded rooms past **80%** of it,
  → `1013` (`busy`): the 5% between them is always left for loads; rooms with no connection are
  evicted first. A load or a growing update that would charge its principal past a **third** of
  the budget (`ROOM_MEMORY_PRINCIPAL_SHARE`; an anonymous visitor a quarter of that, 1/12), or
  all anonymous visitors together past a **third** (`ROOM_MEMORY_ANON_SHARE`) → `1013`; a stored
  room whose cost alone passes the joiner's whole share loads, charged that share (fv8 P1), and
  only one whose cost passes 85% of the whole budget → `4413` `too-large`. At most 4 rooms
  load at once. Joins to rooms already loaded are never refused for memory. Every penalty is per
  connection or per principal: an update that would grow the room past the sender's cap is
  refused and only that connection is closed; the room stays open for everyone else. An update
  that only removes whole items always passes, and counts what it really deleted. Attribution
  entries of shapes deleted more than `ATTRIBUTION_RETENTION_DAYS` (30) ago are pruned from the
  ledger.
- **Origin** (§4): WebSocket upgrades only from `ALLOWED_ORIGINS`, else `4403`. The HTTP routes
  are `GET`/`HEAD` only (no state-changing HTTP route exists).

## 11. Known model constraints

- Text and point caps hold for the merged result. Two tabs that grow the same text
  concurrently (each under 10 000 characters locally) can merge past the cap: the update that
  would pass it is refused (`shapes-schema`, `4403`). The editor never lets one tab exceed the
  cap (maxLength, truncated paste), so this needs two people typing thousands of characters
  into one note at the same moment.
- Yjs' undo/redo can write a list item whose origins contradict each other ("after X and
  before X", or a right origin before the left one); documents then place it differently
  depending on how their own items are merged — the room, reloaded from storage, diverged from
  the tabs (found by the fv5 honest-edit fuzzer). The canvas client rewrites the origins of
  every item of its undo/redo transactions to the place the item took before the update is
  encoded (`fixSelfOrigins`, client/src/model/doc.ts). Another Yjs client is not protected.
  Yjs' undo/redo can also throw (`TypeError ... reading 'client'` in `getItemCleanStart`) when
  it redoes an item a concurrent edit split or removed (fv6 L-B, ~1 in 30 000 random concurrent
  operations): `CanvasDoc.undo/redo` catch it, the step is lost, the documents stay consistent
  (the throwing transaction still commits what it did, with the origin rewrite).
- Memory (fv6 H-1, fv7 F1/F2, fv9): a loaded room costs `ROOM_COST_FACTOR` (44) x its encoded
  size (content + ledger) plus `ROOM_BASE_COST_BYTES` (16 MiB: its worker thread, §12, measured
  15.7 MiB in the image; 32 KiB before fv9), an estimate measured on Node 22 with the join frames encoded,
  rooms built through the real guard and stamper (`server/test/fv7/ratio.ts`): a key overwritten
  alternately by two client ids 37.7x (39.5x with a new pair of ids every 250 writes), geo shapes
  whose fields alternate ids 25.1x, one client id per shape 24.8x, geo shapes with a text label
  21.6x, create/delete 10.1x, strokes 4.2x — the worst plus 10%. Guarding and applying one
  message needs up to 51-53x its size of heap (`server/test/fv7/guardcost.ts`):
  `MESSAGE_COST_FACTOR` 60. The server keeps the estimate of the loaded rooms under a budget
  derived from the heap the process may use (`HEAP_LIMIT_MB`, else V8's `heap_size_limit`, − 192
  MiB − `WS_OUTGOING_BUDGET_BYTES` − 60 x `MAX_MESSAGE_BYTES`, at least 64 MiB;
  `ROOM_MEMORY_BUDGET_BYTES` overrides it; fv9: not `--max-old-space-size`, which overrides every
  room worker's heap limit, §12) (1 088 MiB with the chart's 1776 under its 2304Mi limit, logged at start and
  exported as `canvas_room_memory_budget_bytes`; the shares as `canvas_room_memory_share_bytes`,
  what the principals are charged for as `canvas_room_memory_charged_bytes`).
  **Accounting.** Each room's cost is charged: at load, to the principal whose join loaded it;
  then every accepted update, to the principal that sent it, by what it added to the room's
  estimate (content, and the ledger the stamper wrote for it), in full. What a principal wrote
  stays charged to it while the room is loaded, whoever keeps it loaded — a writer that leaves
  keeps paying for its growth until the room is evicted — and is never moved to the principals
  that only read. The **load** charge is different (fv8 U2): when the last connection of the
  principal paying it leaves while others keep the room open, it moves to the principals still
  connected, split evenly, each at most what its share still holds (an anonymous visitor's also
  within the anonymous share); what nobody can take stays where it was and moves at a later
  leave. Before, a user who opened a big room and left it to colleagues kept paying for it and
  could not open a second one (`1013` until the room was evicted). A principal that sits in a
  room someone else loaded therefore takes over that room's load cost when the loader leaves;
  it frees it by leaving (the room is then evicted, or handed on). Every save measures the
  room: the principals that wrote since the previous save
  share what the room really changed by since then, in proportion to the estimates of their own
  updates (an over-estimate, or a delete, is given back to them; nobody else's charge moves).
  So the charges of a room always add up to its cost, and the loaded rooms cost what the
  principals are charged together.
  **Bounds.** Loads stop at 85% of the budget (after evicting rooms nobody is connected to),
  growth at 80%, both with `1013` `busy`. A room's write-ahead log counts too where it holds more
  than the room's own size (saves failing: §8), and a room whose changes are not in storage is
  not counted as evictable. A principal may be charged at most
  `ROOM_MEMORY_PRINCIPAL_SHARE` (a third of the budget; an anonymous visitor a quarter of that),
  all anonymous visitors together `ROOM_MEMORY_ANON_SHARE` (a third; the two shares together may
  not pass 80%). For a room an anonymous visitor loads, the anonymous pool pays the room's
  **full** cost, also when the visitor itself is charged one visitor share at most (fv9 F: three
  cookieless visitors who each opened a 4.94 MiB `pub/` room were charged 72.67 MiB each, 218 MiB
  of the anonymous third, while the rooms took 651 MiB of the 872 MiB budget, and a signed-in
  user could grow nothing): a room whose cost alone passes the anonymous third never loads for an
  anonymous visitor (`4413`), one that does not fit beside what the pool holds waits (`1013`).
  One user plus every anonymous visitor are therefore charged at most two thirds of the budget
  (what a user is charged is at most a third, and the anonymous visitors' rooms cost the pool in
  full): the loaded rooms of everybody else always have the rest to load into, and growth
  never takes the last 5% loads need. Before (fv7 F1) a writer was charged its growth divided by
  the principals present, nothing re-charged it when they left, and growth could take the budget
  to 100% while loads stopped at 90%: one user who grew rooms while others sat in them held the
  whole budget and every new room was refused for everybody.
  **Caps.** A room at `MAX_DOC_BYTES` must fit one share with a 25% margin (44 x 1.25 x cap +
  16 MiB ≤ a third of the budget), an anonymous room at `ANON_MAX_DOC_BYTES` an anonymous
  visitor's share: when the memory is too small for them, the server lowers the caps to what
  fits at start, the message caps to the room caps (and to the message size the budget reserves),
  the image caps to 70% of the message caps, and logs a `memory sizing:` warning for each; it
  also warns when the budget is smaller than one full room. The defaults fit the chart's 2304 MiB
  (a share of 363 MiB holds a full 5 MiB room, 236 MiB with its worker; the anonymous visitor's
  91 MiB a full 1.25 MiB anonymous room); at 1 GiB the caps go down to ~1.4 MiB.
  A stored room whose cost alone passes the joiner's share (stored under a larger cap, or before
  fv8 counted every cut) loads, its loader charged one share at most, and the server logs a
  warning (`stored room costs more than a share`): the rest of its cost is charged to nobody, the
  size cap refuses it any growth, and deletes shrink it. Before (fv8 P1) it was refused `4413`
  to everyone, for good: one update the server itself accepted made a shared room unloadable for
  its owner. Only a room whose cost passes 85% of the whole budget (stored by a deployment with
  more memory) is refused `4413` `too-large`. A `pub/` room written by signed-in users past
  ~1.4 MiB costs more than an anonymous visitor's share: an anonymous visitor who loads it holds
  its whole share while it is loaded, and the anonymous pool the room's whole cost.
  **Known limits.** The shares are per principal: several signed-in accounts acting together
  hold a third each. Writers of the same room within one save period share its measured growth
  by their estimates, so a writer whose updates are over-estimated less than a co-writer's pays a
  little of the co-writer's part (never more than its own estimates; fv8 P4, Low: a deleter's
  credit for a big delete goes to the co-writers of that period in proportion). A principal that
  wrote a room keeps paying for its growth while others keep it loaded. The estimate is between saves an
  upper bound (every accepted update counts in full until the next save measures the room
  again). A growing update is checked with the ledger the stamper will write for it counted
  ahead: per shape it writes or deletes one attribution entry and one history line (at most 300
  lines per update), bounded by the shape ids, the writer's id and the longest user id of the
  room (`ledgerBound`, measured by `server/test/fv7/ledger.ts`: a move of 3 000 shapes by another
  user is ~45 KB of update and ~290 KB of ledger; fv6 counted the ledger as 0.3-1.6 x the content,
  so such an update was under-counted and one big image in a new room over-counted). An update
  that only deletes is never refused; what its ledger adds (the attribution and history of the
  shapes it deleted) is charged to the deleter once applied and can take it past its share, and
  the loaded rooms past the thresholds, until the next save measures the room (fv8 P3, Low: a
  delete-only update overshoots its principal's charge by ~12% at most, until that save).
  **Cuts and placement** (fv8 P1/P2). Yjs cuts an item wherever an update names a clock inside
  it (an origin, a right origin, a delete range's ends), copying the item's content (the whole
  points list of a stroke) and moving the client's structs after it; and it places every new
  item by scanning what lies between its origin and its right origin (a map value with no origin
  first walks back the history of its key). The guard counts every cut once per boundary
  (`UpdateCheck.splits`) and bounds their work (`splitWork`: a fixed part per cut, the content
  copied, the structs moved), and bounds the placement scans (`scanWork`: the room items between
  each new item's anchors, plus the update's own items anchored there unless the item only
  continues a run); both are turned into time with costs measured on x86-64
  (`SPLIT_WORK_NS`, `SCAN_WORK_NS`, `APPLY_NS_PER_BYTE` in config.ts, from
  `server/test/fv8/split-cpu-cal.ts`, `split-growth.ts`, `scan-probe.ts`: up to 4.5 ns per element
  copied, 9 us per cut, 190 ns per item scanned, 65 ns per byte integrated). An update over
  `MAX_SPLITS_PER_MESSAGE` or `MAX_APPLY_MS` is refused before anything is resolved (the 3.97 MB
  update is refused in ~175 ms of guard, most of it decoding); the largest one accepted applies
  within its estimate, at most ~1 s, in its room's worker (§12).
  **Merges and deletes** (fv9 A-C). Once an update is in, Yjs merges the structs of one client
  that continue each other (same content class, the right one's origin the left one's last id,
  the same right origin): list contents are concatenated right to left (a run of k items copies
  its tail k times), and every run merged splices the client's struct array (moving the structs
  after it). The guard simulates it: the update's own new structs (and the room's last struct
  of their client), and, per delete range, the room's structs the delete leaves next to each
  other (only ranges that delete something: a full-state step 2 repeats every delete of the
  room and merges nothing). Each merge counts `MERGE_BASE_WORK`, two units per element copied,
  one per `MERGE_MOVE_DIVISOR` structs moved (the merges right of it already removed), and
  every live struct a delete removes `DELETE_WORK` (Yjs marks it deleted, drops its content and
  tries to merge it), measured on x86 (`server/test/fv9/merge-cal.ts`): 3.3-4.8 ns per unit for
  bulk deletes, 3.1-3.2 for runs. An honest encoder never sends structs that continue each other
  (its own Yjs merged them before it encoded them); an honest delete of thousands of shapes that
  one tab created in one session really costs Yjs 0.4-0.8 s (one splice per shape) and is counted
  so: one estimated over `MAX_APPLY_MS` is refused `4413`.
  **The dependency check** (fv9 E) is a worklist: a client block whose next struct lacks a
  dependency waits on that one clock and is woken when it integrates, O(n log n) in the structs
  (it made one pass over every block per struct integrated: 20 000 x 20 000 took 27 s); an update
  of more than `MAX_CLIENTS_PER_UPDATE` blocks is refused before it. What one cut adds to the stored room was measured for every kind
  (`split-growth.ts`): 6-9 bytes with short ids, 22 with 5-byte client ids and clocks; it counts
  32 (`SPLIT_COST_BYTES`), and the guard fuzzer checks on every accepted update that the content
  grew by at most its size plus 32 per cut. The guard itself stays O(update), runs in the room's
  worker under its watchdog and is charged after the message (a 4 MiB message of new shapes costs
  it ~0.9 s on x86, before fv8 too).

- A client that relays someone else's structs (e.g. a tab reconnecting after a server CRASH that
  lost unsaved edits of other people) delivers them in its own step 2: the stamper attributes
  them to the relaying connection, and the relayed client ids get bound to it, so the original
  author's tab is refused `foreign-client` when it reconnects. After a graceful restart nothing
  is lost (the server flushes on shutdown). The ledger is never forged either way: it only ever
  records verified identities. The ways verifications found to crash or freeze the server (fv6
  Q4, loading rooms until the pod was OOM-killed; fv9 A, one 183 KB anonymous message that ran
  the heap out; fv9 D, one 0.72 MB anonymous message that held the event loop 64 s) are refused
  by the memory budget and the guard above, and any path nobody has found yet costs one room's
  worker, which is replaced (§12), never the process: checked on the full system under the
  chart's memory limit (no restart). A crash from outside (a node failure, a kill) still loses up
  to `SAVE_DEBOUNCE_MS` of edits and can relay them as above.
- An id with clocks from a stored document that predates the persisted `writers` bindings is
  bound to its first writer after the upgrade.

## 12. Room isolation (fv9)

Nine verifications found single messages for which Yjs integration (or the guard) is
super-linear: cuts, placement scans, merges of runs and pairs, merges a delete enables,
formatting cleanup, the guard's own dependency check. Each is counted and refused now (§10,
§11), but enumerating Yjs internals cannot prove there is no other. So the damage of any path is
bounded by isolation:

- **One worker thread per loaded room** (`server/src/room-worker.ts`, `RoomCore` in
  `room-core.ts`). It holds the room's two documents and runs everything that decodes or applies
  client bytes: the guard, the apply, the stamper, the encodings for joins, step-1 answers and
  saves. The main thread (`room.ts`, `ws.ts`) does HTTP and WebSocket, authorization, the budgets
  and limits, routing and broadcast; it never decodes or applies a client update. Buffers go to
  and from the worker as transferables. One worker per room (not a pool): a fault costs exactly
  the room whose messages caused it — no other room's messages wait behind it, no other room is
  rebuilt — and its heap limit follows that room. The price: 15.7 MiB and ~70-90 ms per loaded
  room (measured, `server/test/fv9/worker-cost.mjs`), counted in every room's cost (§11), so the
  budget bounds the number of loaded rooms (~57 empty ones with the chart's defaults).
- **Heap limit** (`resourceLimits`): the old generation of a room's worker is one user share (a
  room at the size cap fits it), or the stored room's cost when that is more, plus
  `MESSAGE_COST_FACTOR` x `MAX_MESSAGE_BYTES` (one message being guarded and applied); young
  generation 16 MiB. Whatever a message makes Yjs allocate past that ends the worker
  (`ERR_WORKER_OUT_OF_MEMORY`), never the process. The process must not run with
  `--max-old-space-size`: that V8 flag applies to every thread and overrides each worker's limit
  (measured: a worker limited to 47 MiB ran out of memory at 1 728 MiB under
  `--max-old-space-size=1728`); the heap the budget is derived from is `HEAP_LIMIT_MB`, and the
  server refuses to start when the flag is set (`NODE_OPTIONS` or the command line; it only
  warned before). One client message is processed at a time
  over all rooms (`WORKER_APPLY_CONCURRENCY`; a message holds its slot for its guard and apply),
  so at most one worker is past its room's size at a time: the process holds the loaded rooms
  (≤ 85% of the budget) plus one worker's headroom plus the main thread plus the messages in
  flight (chart `values.yaml`, "Memory"; the chart refuses to render a memory limit that cannot
  hold that for its `heapLimitMb`). Workers get an empty environment (`env: {}`): nothing in them
  reads it, and they do not need the process's secrets.
- **Messages in flight.** A client message waits for its room's queue and the apply slot before
  a worker processes it. On the single-threaded server it was guarded and applied in the
  handler, so the process did not read the socket meanwhile and TCP backpressure bounded what a
  client could make it hold; once messages queued, nothing did (one writer at link speed could
  make it hold hundreds of MiB of Node buffers, outside every V8 heap, and the pod was
  OOM-killed). So every sync step 1, step 2 and update counts from its receipt until it was
  processed (or dropped), at its size and at least 2 KiB (`INFLIGHT_MIN_COST`: a tiny update holds
  1.65-1.7 KiB of the main thread's heap while it waits, measured on Node 22 x86-64, so many of
  them reach the caps too): a connection, and a principal over all its connections, with
  `max(2 x MAX_MESSAGE_BYTES, 1 MiB)` in flight is no longer read (`ws.pause()`) until that falls
  under (metric `canvas_ws_paused_total{why="connection"|"principal"}`); a message bigger than
  `CPU_SHED_MIN_BYTES` that would take the total past `WORKER_INFLIGHT_BYTES` (64 MiB) is refused
  `1013` `busy` (`canvas_ws_rejected_total{reason="inflight"}`), which is what bounds many
  principals together; a smaller one is taken (an honest edit is never refused for it) and its
  connection, if it has more in flight, is not read until the total is under the cap
  (`why="server"`). What is held is `canvas_ws_inflight_bytes`. A connection that stays unread
  for two `WS_PING_INTERVAL_MS` rounds (its pongs are not read either) is dropped as idle.
  `ws` hands its receiver a whole read and emits every message in it, also after `pause()`: a
  read of up to 64 KiB holds thousands of tiny frames. So a message that arrives on a connection
  already paused is refused `1013` `busy` (no strike; the client sends it again after it
  reconnected; `canvas_ws_rejected_total{reason="inflight_paused"}`), and is never queued. Past the
  caps each connection then adds at most two messages (the one that paused it, and when the
  server is over its cap the one before), also a new connection, which starts with a full
  message bucket and nothing in flight (it used to add up to `MSG_BURST`, 240, from one read). The
  queue is at most `WORKER_INFLIGHT_BYTES` / 2 KiB + 2 per connection; connections are bounded by
  the per-user and per-room caps and, as they come and go, by the join rate per principal.
- **Frames in progress.** What a connection sent toward a message that is not complete yet (a
  frame whose payload is still arriving, or the fragments of a message without its last one) is
  held by `ws` and emits nothing: it is not in flight and not rate limited. It is bounded in size
  by `maxPayload`, the message cap plus 64 KiB (`WS_PAYLOAD_SLACK`: a message a little over the
  cap is still read and refused `4413` with the `too-large` notice; more closes `1009` unread; it
  was a fixed 8 MiB, twice the chart's cap), and in time by the incoming deadline: the server
  follows the frame headers of every read (`server/src/incoming.ts`) and drops a connection whose
  unfinished message is older than `WS_INCOMING_TIMEOUT_MS` (30 s) + its bytes at
  `WS_INCOMING_MIN_BYTES_PER_SEC` (32 KiB/s): 158 s for a 4 MiB message, and what `ws` held for it
  is released. Control frames between fragments (pongs) do not extend it, so a client that never
  sends the last fragment and answers every ping is dropped too (the idle drop only looks at
  pongs). While the server does not read a connection (paused, above) its deadline waits. What it
  does not bound: within its deadline a connection may hold up to `maxPayload`, and a client that
  reconnects may do it again; there is no process-wide budget for it (the outgoing one has one).
- **Watchdog.** Every request to a worker has a hard timeout. A client message (guard and
  apply together, one deadline): `WORKER_MESSAGE_TIMEOUT_MS` (1 000; an honest update missed 250
  under CPU contention, and a fresh worker's first message runs unoptimised code) +
  `WORKER_TIMEOUT_NS_PER_BYTE` (1 000) per byte of the message, its apply up to `WORKER_MESSAGE_TIMEOUT_MS` + twice the
  guard's estimate (an upper bound of every path Yjs is known to take); a step 1 the same plus
  `WORKER_OP_NS_PER_BYTE` per byte of the room; an operation on the whole room (load, join
  encodings, saves, a recovery's load and replay) `WORKER_OP_TIMEOUT_MS` (10 s) +
  `WORKER_OP_NS_PER_BYTE` (2 000) per byte of the room. A worker that misses it is terminated
  (V8 interrupts a busy loop).
- **Fault.** On a timeout, an out-of-heap, a crash or an error answer: the message's sender is
  closed `4413` (`too-large`) and struck (§10); the worker is terminated; the room is rebuilt in a
  fresh worker from its **saved objects** (read again from storage once the puts of a save in
  flight are done) plus its **write-ahead log** — every change the documents emitted since that
  save, content and ledger, in order, replayed with an origin the stamper ignores (the ledger is
  replayed, not stamped again) — and never the offending message (it emitted nothing the main
  thread kept: changes are taken in only with a worker's answer). The rebuilt room is the same
  document as the one it replaces: the same content and state vector, its join frames stay valid;
  the ledger's encoding is byte for byte the same, the content's can differ where Yjs merged
  structs in another order under concurrent edits (8 of 168 rebuilds in the review's PoC, each
  the same document; `server/test/fv9.test.ts` checks bytes without concurrent edits, and
  `canvas_worker_recoveries_total{outcome="differs"}` compares state vectors). Then every
  connected client is sent a sync step 1, and its resync budget (the step 1s the server may send
  it for updates that do not integrate, 20) is filled again: the rebuild asked, not the client.
  An honest tab answers with whatever the room lacks (nothing, normally; its edits that queued
  behind the fault are processed after the rebuild). Messages of the room queue meanwhile (the
  room's jobs run one at a time, in arrival order). If the rebuild fails too, every connection
  of the room is closed `1013` (they reconnect and resync) and the room is dropped; its log is
  lost with it (the clients still hold those edits; see §11 on relayed structs).
- **Budgets.** The worker time of a message is charged to its principal's and the server's CPU
  budgets (pre-charged by the estimate, §10); a watchdog fault charges the whole timeout.
- **What it does not cover.** A load is an operation on the whole room: a stored room that a
  worker cannot load within its limits (none is known) fails its joins with `1013`, and keeps
  failing them. A message holds the one apply slot for up to its timeout: other rooms' updates
  wait behind it (the main thread does not), bounded by the CPU budgets and the strikes.

