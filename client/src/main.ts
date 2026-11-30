import * as Y from 'yjs';
import './ui/styles.css';
import { resolveConfig } from './config';
import { browserLanguages, readSavedLang, setLang } from './i18n';
import { Connection, anonPseudonym } from './collab/connection';
import { Editor } from './editor/editor';
import { buildChrome } from './ui/chrome';
import { presentFromUrl } from './ui/present';
import { buildVisibility } from './ui/visibility';
import { syncLangAcrossTabs } from './ui/lang';
import { personColor } from './model/colors';
import { loadHandFont } from './render/fonts';
import type { Identity } from './model/types';

const storage = safeStorage();
const cfg = resolveConfig(location, document, import.meta.env.DEV, { saved: readSavedLang(storage), languages: browserLanguages() });
setLang(cfg.lang);
// a language picked in another tab of this browser switches this one too (also on a back/forward restore)
syncLangAcrossTabs(storage);

// the room's two documents: content (this tab writes it) and ledger (server-stamped, read-only)
const ydoc = new Y.Doc();
const ledger = new Y.Doc();
const anon = anonPseudonym(storage);
const params: Record<string, string> = { anon };
if (cfg.dev && cfg.devUser) params.devUser = cfg.devUser;

// Development without a stamping server (e.g. a plain y-websocket relay): a local identity.
const devIdentity: Identity | null = cfg.dev
  ? cfg.devUser
    ? { id: `dev:${cfg.devUser}`, name: cfg.devUser, anonymous: false, color: personColor(`dev:${cfg.devUser}`, false), attribution: 'client' }
    : { id: `anon:${anon}`, name: `Anónimo ${anon}`, anonymous: true, attribution: 'client' }
  : null;

const conn = new Connection(ydoc, { wsUrl: cfg.wsUrl, room: cfg.room, params, devIdentity }, ledger);
const app = document.getElementById('app')!;
const editor = new Editor(cfg, app, ydoc, conn, ledger);
// shown or hidden: ?present=1 / ?canvas=1|0, else the user's last choice, else hidden (ui/canvas-pref.ts)
const visibility = buildVisibility(editor, app, storage, new URLSearchParams(location.search));
buildChrome(editor, app, visibility);
// ?present=1: straight into presentation mode once the page has loaded
if (visibility.initial.present) presentFromUrl(editor);
// the bundled hand font: lay text out again once it replaces the fallback
void loadHandFont(() => editor.renderer.invalidateAll());

// Handle for tests and debugging; it has the same powers as the page itself.
(window as unknown as { __canvas: unknown }).__canvas = { editor, ydoc, ledger, conn, Y };

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
