const { ipcRenderer } = require('electron');

// ── Site-specific move extractors ──────────────────────────────────────────

/**
 * Extract one SAN move string from a .node-highlight-content span.
 *
 * chess.com renders pieces as an EMPTY <span data-figurine="N"></span>
 * followed by plain text nodes like " c3 ".
 * Naïve .textContent loses the piece letter, so we reconstruct manually.
 *
 * Examples from the actual DOM:
 *   <span class="node-highlight-content">d4 </span>                       → "d4"
 *   <span ...><span data-figurine="N"></span> c3 </span>                  → "Nc3"
 *   <span ...><span data-figurine="Q"></span> xd6 </span>                 → "Qxd6"
 *   <span ...>O-O </span>                                                  → "O-O"
 *   <span ...><span data-figurine="Q"></span> h8# </span>                 → "Qh8#"
 */
function parseMoveSpan(span) {
  let move = '';
  for (const child of span.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      if (child.dataset && child.dataset.figurine) {
        // Empty icon span — piece letter stored in data-figurine
        move += child.dataset.figurine;
      }
      // SVG annotation icons and other elements are intentionally skipped
    } else if (child.nodeType === Node.TEXT_NODE) {
      move += child.textContent;
    }
  }

  return move
    .replace(/\s+/g, '')          // collapse all whitespace (incl. non-breaking spaces)
    .replace(/[^\x20-\x7E]/g, '') // strip non-ASCII/invisible Unicode
    .replace(/[!?]{1,2}$/, '');   // strip move-quality annotations (!, ?, !?, !!)
}

/**
 * Return the queryable root of an element, piercing shadow DOM if present.
 */
function searchRoot(el) {
  return (el && el.shadowRoot) ? el.shadowRoot : el;
}

function extractChessCom() {
  // chess.com uses a <wc-move-list> custom element that MAY have a shadow root.
  // We must query inside its shadowRoot (if present) rather than from document.
  const candidates = [
    document.querySelector('wc-move-list'),
    document.querySelector('vertical-move-list'),
    document.querySelector('.move-list-component'),
    document,
  ];

  for (const host of candidates) {
    if (!host) continue;
    const root = searchRoot(host);
    const spans = root.querySelectorAll(
      '.node.main-line-ply .node-highlight-content'
    );
    if (spans.length) {
      const moves = Array.from(spans).map(parseMoveSpan).filter(Boolean);
      if (moves.length) {
        console.log('[chess-auto] extracted', moves.length, 'moves via', host.tagName || 'document', ':', moves.slice(0, 6).join(' ') + '…');
        return moves;
      }
    }
  }

  // Older chess.com: nodes exposed via data-node attribute
  const dataNodes = document.querySelectorAll('[data-node] .node-highlight-content');
  if (dataNodes.length) {
    const moves = Array.from(dataNodes).map(parseMoveSpan).filter(Boolean);
    if (moves.length) return moves;
  }

  // Last resort: read PGN from the board object if exposed
  try {
    const boardEl = document.querySelector('chess-board, wc-chess-board');
    const root2   = searchRoot(boardEl);
    const game    = boardEl?.game || root2?.game;
    if (game) {
      const pgn = game.getPGN?.() || game.pgn?.();
      if (pgn) { console.log('[chess-auto] got PGN from board object'); return [pgn]; }
    }
  } catch (_) {}

  console.warn('[chess-auto] chess.com: no move elements found');
  return null;
}

function extractLichess() {
  // Lichess move tree includes variation branches nested inside <line> or
  // <interrupt> elements. We must select ONLY direct-child <move> elements
  // of the main line container to avoid picking up sideline moves which
  // would corrupt the position sequence.

  // Strategy 1: direct children only (excludes nested variations)
  const containers = [
    document.querySelector('l4x'),
    document.querySelector('.tview2'),
    document.querySelector('.analyse__moves'),
  ];

  for (const container of containers) {
    if (!container) continue;
    // Select move/kwdb that are direct children OR whose closest ancestor
    // variation/line element is NOT inside this container.
    // Simplest reliable filter: exclude any move that has a <line> or
    // <variation> ancestor within the container.
    const allMoves = Array.from(container.querySelectorAll('move, kwdb'));
    const mainLine = allMoves.filter(m => !m.closest('line, interrupt, variation'));
    if (mainLine.length) {
      const moves = mainLine
        .map(n => n.textContent.trim().replace(/\s+/g, '').replace(/[!?]{1,2}$/, ''))
        .filter(Boolean);
      if (moves.length) {
        console.log('[chess-auto] lichess extracted', moves.length, 'moves:', moves.slice(0, 6).join(' ') + '…');
        return moves;
      }
    }
  }

  // Strategy 2: window.lichess.analysis tree (most reliable — direct from engine data)
  try {
    const data = window.lichess?.analysis;
    if (data && data.treeParts) {
      const moves = data.treeParts.slice(1).map(p => p.san).filter(Boolean);
      if (moves.length) return moves;
    }
  } catch (_) {}

  return null;
}

function extractChessKid() {
  const nodes = document.querySelectorAll('.move-list-item span.move, [data-ply]');
  if (nodes.length) return Array.from(nodes).map(n => n.textContent.trim()).filter(Boolean);
  return null;
}

// ── Detect site and pick extractor ────────────────────────────────────────

function getExtractor() {
  const host = location.hostname;
  if (host.includes('chess.com'))    return extractChessCom;
  if (host.includes('lichess.org'))  return extractLichess;
  if (host.includes('chesskid.com')) return extractChessKid;
  // Generic fallback: grab any element whose text looks like a SAN move
  return () => null;
}

// ── Main watcher ──────────────────────────────────────────────────────────

let lastMoveStr  = '';
let extract      = null;

function sendMoves() {
  if (!extract) return;
  const moves = extract();
  if (!moves || moves.length === 0) return;

  const key = moves.join(' ');
  if (key === lastMoveStr) return;
  lastMoveStr = key;

  ipcRenderer.send('dom-moves', moves);
}

function startWatching() {
  extract = getExtractor();

  // Initial read
  sendMoves();

  // Watch for DOM mutations in the whole document (move lists update dynamically)
  const observer = new MutationObserver(() => sendMoves());
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  // Also poll every 2s as a safety net for SPAs that swap roots
  setInterval(sendMoves, 2000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startWatching);
} else {
  startWatching();
}

// Expose a manual trigger the overlay can call if needed
ipcRenderer.on('dom-refresh', () => { lastMoveStr = ''; sendMoves(); });
