// ── Tab switching ─────────────────────────────────────────────────────────────

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`panel-${tab.dataset.tab}`).classList.add('active');
  });
});

// ── Status ────────────────────────────────────────────────────────────────────

const dot        = document.getElementById('dot');
const statusText = document.getElementById('statusText');

const STATUS_LABELS = {
  idle:      'Ready',
  scanning:  'Scanning…',
  analyzing: 'Analyzing…',
  waiting:   'Waiting for move',
  ready:     'Done',
  error:     'Error',
};

function setStatus(s) {
  dot.className = `dot ${s}`;
  statusText.textContent = STATUS_LABELS[s] ?? s;

  const busy = s === 'scanning' || s === 'analyzing';
  document.getElementById('scanBtn').disabled = busy;
}

// ── Score line parser ─────────────────────────────────────────────────────────

function parseScore(line) {
  const cp   = line.match(/score cp (-?\d+)/);
  const mate = line.match(/score mate (-?\d+)/);
  const pv   = line.match(/ pv (.+)/);
  const pvStr = pv ? pv[1].split(' ').slice(0, 6).join(' ') : '';
  if (mate) return `Mate in ${Math.abs(+mate[1])} · ${pvStr}`;
  if (cp)   return `${+cp[1] > 0 ? '+' : ''}${(+cp[1]/100).toFixed(2)} · ${pvStr}`;
  return pvStr;
}

function renderMove(move, container) {
  if (!move || move === '(none)') {
    container.innerHTML = `<span class="move-hint">No legal moves</span>`;
    return;
  }
  const from  = move.slice(0, 2);
  const to    = move.slice(2, 4);
  const promo = move.length === 5 ? `=${move[4].toUpperCase()}` : '';
  container.innerHTML = `
    <span class="best-move">${from}→${to}${promo}</span>
    <span class="move-hint">${move}</span>
  `;
}

// ── SCAN MODE ─────────────────────────────────────────────────────────────────

const scanBtn    = document.getElementById('scanBtn');
const moveDisplay= document.getElementById('moveDisplay');
const scoreLine  = document.getElementById('scoreLine');
const fenInput   = document.getElementById('fenInput');
const analyzeBtn = document.getElementById('analyzeBtn');
const stopBtn    = document.getElementById('stopBtn');

scanBtn.addEventListener('click',    () => window.chess.scan());
analyzeBtn.addEventListener('click', () => {
  const fen = fenInput.value.trim();
  if (fen) window.chess.analyzeFen(fen);
});
stopBtn.addEventListener('click', () => {
  window.chess.stopAnalysis();
  setStatus('idle');
});

window.chess.onFenDetected(fen => {
  fenInput.value = fen;
  currentFen = fen;
  document.getElementById('scanMoveDesc').textContent = '';
});

// ── MANUAL MODE ───────────────────────────────────────────────────────────────

let selectedColor = 'white';
let gameActive    = false;
let lastSuggested = null;   // last move the engine recommended
let currentFen    = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ── FEN helpers ───────────────────────────────────────────────────────────────

const PIECE_NAMES = {
  P:'Pawn', N:'Knight', B:'Bishop', R:'Rook', Q:'Queen', K:'King',
  p:'Pawn', n:'Knight', b:'Bishop', r:'Rook', q:'Queen', k:'King',
};

function pieceAt(fen, square) {
  const file = square.charCodeAt(0) - 97;   // 'a'→0 … 'h'→7
  const rank = 8 - parseInt(square[1]);      // '8'→0 … '1'→7
  const rows = fen.split(' ')[0].split('/');
  const row  = rows[rank] || '';
  let col = 0;
  for (const ch of row) {
    if (ch >= '1' && ch <= '8') { col += +ch; }
    else { if (col === file) return ch; col++; }
  }
  return '';
}

function moveDescription(fen, uci) {
  if (!uci || uci.length < 4) return '';
  const piece = pieceAt(fen, uci.slice(0, 2));
  const name  = PIECE_NAMES[piece] || 'Piece';
  const dest  = uci.slice(2, 4).toUpperCase();
  const promo = uci[4] ? ` (promote to ${PIECE_NAMES[uci[4].toUpperCase()] || uci[4]})` : '';
  return `${name} to ${dest}${promo}`;
}

// Color picker
document.querySelectorAll('.color-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.color-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedColor = btn.dataset.color;
  });
});

// Start game
document.getElementById('startGameBtn').addEventListener('click', async () => {
  const adaptive = document.getElementById('adaptiveToggle').checked;
  await window.chess.gameStart({ playerColor: selectedColor, adaptive });
});

// Stop game
document.getElementById('stopGameBtn').addEventListener('click', async () => {
  await window.chess.gameStop();
});

// Load from PGN move list
document.getElementById('loadPgnBtn').addEventListener('click', async () => {
  const movesStr = document.getElementById('pgnInput').value.trim();
  const errEl    = document.getElementById('pgnError');
  errEl.textContent = '';

  if (!movesStr) { errEl.textContent = '✗ Paste some moves first'; return; }

  const adaptive = document.getElementById('adaptiveToggle').checked;
  const color    = selectedColor;

  const btn = document.getElementById('loadPgnBtn');
  btn.disabled = true;
  btn.textContent = 'Loading…';

  const result = await window.chess.gameLoadPgn({ movesStr, playerColor: color, adaptive });

  btn.disabled = false;
  btn.textContent = '↗ Load & Continue';

  if (result && result.error) {
    errEl.textContent = `✗ ${result.error}`;
  }
  // On success, onGameState fires automatically and switches to game view
});

// "I played recommended" — one-click confirm with the suggested move
document.getElementById('playRecommendedBtn').addEventListener('click', async () => {
  if (!lastSuggested) return;
  await doPlayerMove(lastSuggested);
});

// Submit a custom move
document.getElementById('submitPlayerMove').addEventListener('click', submitPlayerMove);
document.getElementById('playerMoveInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') submitPlayerMove();
});

async function submitPlayerMove() {
  const input = document.getElementById('playerMoveInput');
  const move  = input.value.trim().replace(/\s+/g, '');
  if (!move) return;
  await doPlayerMove(move);
}

async function doPlayerMove(move) {
  const input = document.getElementById('playerMoveInput');
  const hint  = document.getElementById('playerMoveHint');
  hint.textContent = '';

  console.log('[chess] submitting player move:', move);
  const result = await window.chess.gamePlayerMove(move);
  console.log('[chess] move result:', result);

  if (result && result.error) {
    hint.textContent = `✗ ${result.error}`;
    input.value = move;
    input.focus();
    input.select();
  } else {
    input.value = '';
    document.getElementById('manualMoveDesc').textContent = '';
    clearPieceSelection();
  }
}

// Submit opponent move
document.getElementById('submitOpponentMove').addEventListener('click', submitOpponentMove);
document.getElementById('opponentMoveInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') submitOpponentMove();
});

async function submitOpponentMove() {
  const input = document.getElementById('opponentMoveInput');
  const err   = document.getElementById('opponentMoveError');
  const move  = input.value.trim().replace(/\s+/g, '');
  if (!move) return;

  err.textContent = '';
  console.log('[chess] opponent move:', move);
  const result = await window.chess.gameOpponentMove(move);
  console.log('[chess] opponent move result:', result);

  if (result && result.error) {
    err.textContent = `✗ ${result.error}`;
    input.value = move;
    input.focus();
    input.select();
  } else {
    input.value = '';
    err.textContent = '';
    clearPieceSelection();
  }
}

// ── Piece picker ──────────────────────────────────────────────────────────────

let activePiecePrefix = null;

function clearPieceSelection() {
  activePiecePrefix = null;
  document.querySelectorAll('.piece-btn').forEach(b => b.classList.remove('active'));
}

document.querySelectorAll('.piece-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const prefix = btn.dataset.prefix;

    // Toggle off if same piece clicked again
    if (activePiecePrefix === prefix) {
      clearPieceSelection();
      return;
    }

    activePiecePrefix = prefix;
    document.querySelectorAll('.piece-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');

    // Figure out which input is currently visible and fill the prefix
    const playerSection   = document.getElementById('playerMoveSection');
    const opponentSection = document.getElementById('opponentMoveSection');
    let input;
    if (!playerSection.classList.contains('hidden')) {
      input = document.getElementById('playerMoveInput');
    } else if (!opponentSection.classList.contains('hidden')) {
      input = document.getElementById('opponentMoveInput');
    }
    if (!input) return;

    // Set prefix in the input and focus at end
    input.value = prefix;
    input.focus();
    input.setSelectionRange(prefix.length, prefix.length);
  });
});

// ── Game state updates ────────────────────────────────────────────────────────

window.chess.onGameState(state => {
  if (!state) {
    showSetup();
    return;
  }

  currentFen = state.fen;
  showGameActive();

  const yourTurn = state.waitingFor === 'player';
  const badge    = document.getElementById('turnBadge');
  badge.textContent = yourTurn ? 'Your turn' : "Opponent's turn";
  badge.className   = `turn-badge ${yourTurn ? 'your-turn' : 'their-turn'}`;

  // Show/hide input sections
  document.getElementById('playerMoveSection').classList.toggle('hidden', !yourTurn);
  document.getElementById('opponentMoveSection').classList.toggle('hidden', yourTurn);

  if (yourTurn) {
    // Hide opponent suggestions when it becomes player's turn
    document.getElementById('opponentSuggestions').style.display = 'none';
    document.getElementById('opponentSuggestionPills').innerHTML = '';
    // Disable recommended btn until engine responds with a suggestion
    document.getElementById('playRecommendedBtn').disabled = !lastSuggested;
    document.getElementById('playerMoveInput').focus();
  } else {
    lastSuggested = null;
    document.getElementById('playRecommendedBtn').disabled = true;
    document.getElementById('playerMoveInput').value = '';
    document.getElementById('opponentMoveError').textContent = '';
    clearPieceSelection();
    document.getElementById('opponentMoveInput').focus();
  }

  // Move history
  const hist = document.getElementById('moveHistory');
  if (state.moves.length === 0) {
    hist.textContent = '—';
  } else {
    const pairs = [];
    for (let i = 0; i < state.moves.length; i += 2) {
      const num = Math.floor(i / 2) + 1;
      const w   = state.moves[i];
      const b   = state.moves[i + 1] ?? '…';
      pairs.push(`${num}.${w} ${b}`);
    }
    hist.textContent = pairs.join('  ');
  }
});

window.chess.onGameOver(result => {
  showSetup();
  const map = { '1-0': 'White wins!', '0-1': 'Black wins!', '1/2-1/2': 'Draw' };
  document.getElementById('manualMoveDisplay').innerHTML =
    `<span class="move-hint" style="color:#aaa; font-size:14px">${map[result] ?? result}</span>`;
});

// ── Best move (shared between scan and manual) ────────────────────────────────

window.chess.onBestMove(({ move }) => {
  lastSuggested = move;

  renderMove(move, moveDisplay);
  renderMove(move, document.getElementById('manualMoveDisplay'));
  setStatus('ready');

  // Move description label e.g. "Bishop to g7"
  const desc = moveDescription(currentFen, move);
  document.getElementById('scanMoveDesc').textContent   = desc;
  document.getElementById('manualMoveDesc').textContent = desc;

  // Auto panel
  renderMove(move, document.getElementById('autoMoveDisplay'));
  document.getElementById('autoMoveDesc').textContent = desc;

  if (gameActive && !document.getElementById('playerMoveSection').classList.contains('hidden')) {
    document.getElementById('playerMoveInput').value = move;
    document.getElementById('playRecommendedBtn').disabled = false;
    clearPieceSelection();

    const adaptive = document.getElementById('adaptiveToggle').checked;
    document.getElementById('playerMoveHint').textContent = adaptive
      ? 'Change the move below if you played something different'
      : '';
  }
});

window.chess.onAnalysisInfo(line => {
  if (!line.includes(' pv ')) return;
  const text = parseScore(line);
  scoreLine.textContent = text;
  document.getElementById('manualScoreLine').textContent = text;
  document.getElementById('autoScoreLine').textContent   = text;
});

window.chess.onOpponentSuggestions(suggestions => {
  const container = document.getElementById('opponentSuggestions');
  const pills     = document.getElementById('opponentSuggestionPills');
  pills.innerHTML = '';

  if (!suggestions || suggestions.length === 0) {
    container.style.display = 'none';
    return;
  }

  suggestions.forEach(({ uci, san }) => {
    const label = san && san !== uci ? san : uci;
    const btn = document.createElement('button');
    btn.className = 'sugg-pill';
    btn.textContent = label;
    btn.title = uci;
    btn.addEventListener('click', () => {
      const input = document.getElementById('opponentMoveInput');
      input.value = san || uci;
      input.focus();
      clearPieceSelection();
    });
    pills.appendChild(btn);
  });

  container.style.display = '';
});

window.chess.onStatus(setStatus);
window.chess.onDetectionError(msg => {
  moveDisplay.innerHTML = `<span class="move-hint" style="color:#e05050">${msg}</span>`;
  setStatus('error');
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function showSetup() {
  gameActive = false;
  lastSuggested = null;
  document.getElementById('gameSetup').style.display  = '';
  document.getElementById('gameActive').style.display = 'none';
}

function showGameActive() {
  gameActive = true;
  document.getElementById('gameSetup').style.display  = 'none';
  document.getElementById('gameActive').style.display = '';
}

// ── AUTO MODE ─────────────────────────────────────────────────────────────────

document.getElementById('autoOpenBtn').addEventListener('click', () => {
  const url = document.getElementById('autoUrlInput').value.trim();
  if (!url) return;
  document.getElementById('autoStatus').textContent = 'Opening chess site…';
  document.getElementById('autoError').textContent  = '';
  window.chess.autoOpen({ url });
});

document.getElementById('autoCloseBtn').addEventListener('click', () => {
  window.chess.autoClose();
  document.getElementById('autoGameInfo').style.display = 'none';
  document.getElementById('autoStatus').textContent = 'Open a chess site to begin';
});

document.getElementById('autoRefreshBtn').addEventListener('click', () => {
  window.chess.autoRefresh();
  document.getElementById('autoStatus').textContent = 'Re-reading moves…';
});

document.querySelectorAll('[data-url]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.getElementById('autoUrlInput').value = btn.dataset.url;
  });
});

window.chess.onAutoState(state => {
  document.getElementById('autoError').textContent = '';

  if (!state) {
    document.getElementById('autoGameInfo').style.display = 'none';
    document.getElementById('autoStatus').textContent = 'Open a chess site to begin';
    return;
  }

  document.getElementById('autoGameInfo').style.display = '';
  document.getElementById('autoStatus').textContent = 'Watching — moves update automatically';

  const turnBadge = document.getElementById('autoTurnBadge');
  turnBadge.textContent = state.turn === 'white' ? 'White to move' : 'Black to move';
  turnBadge.className   = `turn-badge ${state.turn === 'white' ? 'your-turn' : 'their-turn'}`;

  document.getElementById('autoMoveCount').textContent =
    state.moveCount ? `${state.moveCount} move${state.moveCount !== 1 ? 's' : ''} detected` : '';

  currentFen = state.fen;
  document.getElementById('autoMoveDisplay').innerHTML = `<span class="move-hint">Analyzing…</span>`;
  document.getElementById('autoMoveDesc').textContent  = '';
  document.getElementById('autoScoreLine').textContent = '—';
});

window.chess.onAutoError(msg => {
  document.getElementById('autoError').textContent  = `✗ ${msg}`;
  document.getElementById('autoStatus').textContent = 'Error reading moves';
});


// ── Close button ─────────────────────────────────────────────────────────────

document.getElementById('closeBtn').addEventListener('click', () => window.chess.quit());
