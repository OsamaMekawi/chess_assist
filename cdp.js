/**
 * Chrome DevTools Protocol helper.
 * Connects to an existing Chrome/Chromium instance running with
 *   --remote-debugging-port=9222
 * and injects a move-extraction script into the active chess tab.
 */

const http      = require('http');
const WebSocket = require('ws');

const CDP_HOST = '127.0.0.1';
const CDP_PORT = 9222;

// ── HTTP helper ───────────────────────────────────────────────────────────────

function cdpGet(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: CDP_HOST, port: CDP_PORT, path }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('CDP JSON parse error: ' + data.slice(0, 200))); }
      });
    }).on('error', e => reject(new Error(
      `Chrome not reachable on port ${CDP_PORT}.\n` +
      `Close all Chrome windows, then run:\n` +
      `  google-chrome --remote-debugging-port=9222\n` +
      `(or: chromium-browser --remote-debugging-port=9222)`
    )));
  });
}

// ── Find a chess tab ──────────────────────────────────────────────────────────

const CHESS_HOSTS = ['chess.com', 'lichess.org', 'chesskid.com'];

async function findChessTab() {
  const tabs = await cdpGet('/json');
  const tab  = tabs.find(t =>
    t.type === 'page' &&
    t.webSocketDebuggerUrl &&
    CHESS_HOSTS.some(h => (t.url || '').includes(h))
  );
  if (!tab) {
    const urls = tabs.filter(t => t.type === 'page').map(t => t.url).join(', ');
    throw new Error(
      `No chess tab found. Open chess.com or lichess.org in Chrome.\n` +
      `Visible pages: ${urls || '(none)'}`
    );
  }
  return tab;
}

// ── CDP WebSocket session ─────────────────────────────────────────────────────

class CdpSession {
  constructor(wsUrl) {
    this.ws      = null;
    this.wsUrl   = wsUrl;
    this.msgId   = 0;
    this.pending = new Map();   // id → {resolve, reject}
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.on('open',    () => resolve());
      this.ws.on('error',   e  => reject(e));
      this.ws.on('message', raw => {
        const msg = JSON.parse(raw);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
        }
      });
      this.ws.on('close', () => {
        for (const { reject } of this.pending.values())
          reject(new Error('CDP WebSocket closed'));
        this.pending.clear();
      });
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.msgId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() { this.ws?.close(); }
}

// ── Move extraction script (injected into the page) ───────────────────────────
// This is the same logic as preload-auto.js but self-contained for eval().

const EXTRACT_SCRIPT = `
(function() {
  function searchRoot(el) {
    return (el && el.shadowRoot) ? el.shadowRoot : el;
  }

  function parseMoveSpan(span) {
    let move = '';
    for (const child of span.childNodes) {
      if (child.nodeType === 1 && child.dataset && child.dataset.figurine) {
        move += child.dataset.figurine;
      } else if (child.nodeType === 3) {
        move += child.textContent;
      }
    }
    return move
      .replace(/\\s+/g, '')
      .replace(/[^\\x20-\\x7E]/g, '')
      .replace(/[!?]{1,2}$/, '');
  }

  // chess.com
  const hosts = [
    document.querySelector('wc-move-list'),
    document.querySelector('vertical-move-list'),
    document.querySelector('.move-list-component'),
    document,
  ];
  for (const host of hosts) {
    if (!host) continue;
    const root  = searchRoot(host);
    const spans = root.querySelectorAll('.node.main-line-ply .node-highlight-content');
    if (spans.length) {
      const moves = Array.from(spans).map(parseMoveSpan).filter(Boolean);
      if (moves.length) return moves.join(' ');
    }
  }

  // lichess
  const lichessNodes = document.querySelectorAll('.tview2 move, .tview2 kwdb, l4x move');
  if (lichessNodes.length) {
    return Array.from(lichessNodes)
      .map(n => n.textContent.trim().replace(/[+#!?\\s]+$/, '').replace(/\\s+/g, ''))
      .filter(Boolean)
      .join(' ');
  }

  return '';
})()
`;

// ── Public API ────────────────────────────────────────────────────────────────

class ChessBrowserWatcher {
  constructor(onMoves, onError) {
    this.onMoves   = onMoves;   // cb(movesStr: string)
    this.onError   = onError;   // cb(msg: string)
    this.session   = null;
    this.timer     = null;
    this.lastMoves = '';
  }

  async connect() {
    const tab     = await findChessTab();
    this.session  = new CdpSession(tab.webSocketDebuggerUrl);
    await this.session.connect();

    // Bring the tab to front so it stays active
    await this.session.send('Target.activateTarget', { targetId: tab.id }).catch(() => {});

    this._poll();
    this.timer = setInterval(() => this._poll(), 1500);
    return tab.url;
  }

  async _poll() {
    if (!this.session) return;
    try {
      const result = await this.session.send('Runtime.evaluate', {
        expression:   EXTRACT_SCRIPT,
        returnByValue: true,
        awaitPromise:  false,
      });
      const movesStr = (result?.result?.value || '').trim();
      if (movesStr && movesStr !== this.lastMoves) {
        this.lastMoves = movesStr;
        this.onMoves(movesStr);
      }
    } catch (e) {
      // Tab may have navigated — try to reconnect next tick
      console.warn('[cdp] poll error:', e.message);
    }
  }

  stop() {
    clearInterval(this.timer);
    this.session?.close();
    this.session  = null;
    this.timer    = null;
    this.lastMoves = '';
  }
}

module.exports = { ChessBrowserWatcher };
