const { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MOVETIME_MS  = 800;

let overlayWindow  = null;

// ── Stockfish ────────────────────────────────────────────────────────────────

let sfProc        = null;
let sfReady       = false;
let sfQueue       = [];

// Multipv collection state
let multiPvLines  = {};   // multipv index → first move UCI
let multiPvActive = false;

function startStockfish() {
  const sfPath = findStockfish();
  if (!sfPath) { console.error('Stockfish not found: sudo apt install stockfish'); return; }

  sfProc = spawn(sfPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  sfProc.stdout.on('data', (data) => {
    for (const line of data.toString().split('\n').filter(Boolean)) {
      if (line.startsWith('readyok'))  { sfReady = true; drainSfQueue(); }

      if (line.startsWith('info') && line.includes('score')) {
        overlayWindow?.webContents.send('analysis-info', line);

        // Collect multipv candidate moves
        if (multiPvActive && line.includes(' pv ')) {
          const pvIdx  = line.match(/multipv (\d+)/);
          const pvMove = line.match(/ pv ([a-h][1-8][a-h][1-8]\S*)/);
          if (pvIdx && pvMove) {
            multiPvLines[parseInt(pvIdx[1])] = pvMove[1];
          }
        }
      }

      if (line.startsWith('bestmove')) {
        const move = line.split(' ')[1];

        if (multiPvActive) {
          multiPvActive = false;
          const uciMoves = Object.keys(multiPvLines)
            .sort((a, b) => a - b)
            .map(k => multiPvLines[k])
            .filter(Boolean);
          multiPvLines = {};
          sfProc.stdin.write('setoption name MultiPV value 1\n');

          // Convert to SAN for readable display, then send both
          if (game && uciMoves.length) {
            uciToSan(game.fen, uciMoves).then(res => {
              const sanMoves = res.san_moves || uciMoves;
              const suggestions = uciMoves.map((uci, i) => ({ uci, san: sanMoves[i] || uci }));
              overlayWindow?.webContents.send('opponent-suggestions', suggestions);
            });
          } else {
            overlayWindow?.webContents.send('opponent-suggestions', []);
          }
        } else {
          overlayWindow?.webContents.send('best-move', { move, line });
        }
      }
    }
  });
  sfProc.stderr.on('data', (d) => console.error('sf:', d.toString().trim()));
  sfProc.on('close', () => { sfReady = false; });
  sfProc.stdin.write('uci\nsetoption name Threads value 2\nsetoption name Hash value 128\nisready\n');
}

function findStockfish() {
  for (const p of ['/usr/games/stockfish', '/usr/bin/stockfish', '/usr/local/bin/stockfish'])
    if (fs.existsSync(p)) return p;
  return null;
}

function drainSfQueue() {
  while (sfQueue.length) sfProc.stdin.write(sfQueue.shift());
}

function analyzePosition(fen, movetime = MOVETIME_MS) {
  if (sfReady) sfProc.stdin.write('stop\n');
  const cmd = `position fen ${fen}\ngo movetime ${movetime}\n`;
  sfReady ? sfProc.stdin.write(cmd) : sfQueue.push(cmd);
}

function requestOpponentSuggestions(fen, count = 5) {
  if (!sfReady) return;
  sfProc.stdin.write('stop\n');
  multiPvLines  = {};
  multiPvActive = true;
  sfProc.stdin.write(
    `setoption name MultiPV value ${count}\n` +
    `position fen ${fen}\n` +
    `go movetime 500\n`
  );
}

// ── Python server ─────────────────────────────────────────────────────────────

let pyProc     = null;
let pyReady    = false;
let pyResolve  = null;
let cachedRect = null;

function startPython() {
  pyProc = spawn('python3', [path.join(__dirname, 'python', 'detect_board.py'), '--server'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buf = '';
  pyProc.stdout.on('data', (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line === 'READY') { pyReady = true; return; }
      if (pyResolve) {
        const r = pyResolve; pyResolve = null;
        try { r(JSON.parse(line)); } catch { r({ error: `Bad JSON: ${line}` }); }
      }
    }
  });
  pyProc.stderr.on('data', (d) => console.error('py:', d.toString().trim()));
  pyProc.on('close', (c) => { pyReady = false; setTimeout(startPython, 1000); });
}

function pyRequest(line) {
  return new Promise((resolve) => {
    if (!pyReady)    return resolve({ error: 'Python not ready' });
    if (pyResolve)   return resolve({ error: 'Python busy' });
    pyResolve = resolve;
    pyProc.stdin.write(line + '\n');
  });
}

function detectBoard(imagePath) {
  const hint = cachedRect ? JSON.stringify(cachedRect) : 'null';
  return pyRequest(`detect|${imagePath}|${hint}`);
}

function applyMove(fen, uciMove) {
  return pyRequest(`move|${fen}|${uciMove}`);
}

function uciToSan(fen, uciMoves) {
  return pyRequest(`san|${fen}|${uciMoves.join(' ')}`);
}

function parsePgn(movesStr) {
  // Replace newlines with spaces so the pipe-delimited protocol stays intact
  return pyRequest(`pgn|${movesStr.replace(/\n/g, ' ')}`);
}

// ── Screen scan ───────────────────────────────────────────────────────────────

let scanning = false;

async function captureAndDetect() {
  if (scanning) return;
  scanning = true;
  overlayWindow?.webContents.send('status', 'scanning');
  try {
    const { width, height } = screen.getPrimaryDisplay().size;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
    if (!sources.length) throw new Error('No screen source');

    const buf = sources[0].thumbnail.toPNG();
    if (buf.length < 1000) throw new Error('Empty screenshot — check display permissions');

    const tmpFile = path.join(os.tmpdir(), 'chess_screen.png');
    fs.writeFileSync(tmpFile, buf);

    const result = await detectBoard(tmpFile);
    if (result.error) { sendError(result.error); return; }

    if (result.board_rect) cachedRect = result.board_rect;
    overlayWindow?.webContents.send('status', 'analyzing');
    overlayWindow?.webContents.send('fen-detected', result.fen);
    analyzePosition(result.fen);
  } catch (err) {
    sendError(err.message);
  } finally {
    scanning = false;
  }
}

function sendError(msg) {
  overlayWindow?.webContents.send('status', 'error');
  overlayWindow?.webContents.send('detection-error', msg);
}

// ── Manual game state ─────────────────────────────────────────────────────────

let game = null;   // null = no active manual game

function newGame(playerColor, adaptive) {
  game = {
    playerColor,          // 'white' | 'black'
    adaptive,             // bool — accept any player move
    fen: STARTING_FEN,
    moves: [],            // UCI move history
    waitingFor: playerColor === 'white' ? 'player' : 'opponent',
  };
  return game;
}

// Build the Stockfish position command from the move list
function sfPositionCmd() {
  if (!game) return '';
  if (game.moves.length === 0) return 'position startpos\n';
  return `position startpos moves ${game.moves.join(' ')}\n`;
}

function requestSuggestion(movetime = MOVETIME_MS) {
  if (!game) return;
  if (sfReady) sfProc.stdin.write('stop\n');
  const cmd = sfPositionCmd() + `go movetime ${movetime}\n`;
  sfReady ? sfProc.stdin.write(cmd) : sfQueue.push(cmd);
}

// ── IPC ───────────────────────────────────────────────────────────────────────

// Scan mode
ipcMain.handle('scan', async () => { await captureAndDetect(); });
ipcMain.handle('analyze-fen', async (_, fen) => {
  overlayWindow?.webContents.send('status', 'analyzing');
  analyzePosition(fen);
});
ipcMain.handle('stop-analysis', () => { if (sfReady) sfProc.stdin.write('stop\n'); });

// Manual mode
ipcMain.handle('game-start', async (_, { playerColor, adaptive }) => {
  newGame(playerColor, adaptive);
  overlayWindow?.webContents.send('game-state', gameSnapshot());

  if (playerColor === 'white') {
    // Immediately suggest first move (opening)
    overlayWindow?.webContents.send('status', 'analyzing');
    requestSuggestion(1000);
  } else {
    // Black: wait for opponent's first move
    overlayWindow?.webContents.send('status', 'waiting');
  }
});

ipcMain.handle('game-load-pgn', async (_, { movesStr, playerColor, adaptive }) => {
  const result = await parsePgn(movesStr);
  if (result.error) return result;

  // Build game state from the parsed position
  game = {
    playerColor: playerColor || (result.turn === 'white' ? 'white' : 'black'),
    adaptive:    adaptive ?? true,
    fen:         result.fen,
    moves:       result.uci_moves,
    waitingFor:  result.turn === 'white' ? 'player' : 'opponent',
  };

  // If playerColor is explicitly set, use that to determine waitingFor
  if (playerColor) {
    game.waitingFor = result.turn === playerColor ? 'player' : 'opponent';
  }

  overlayWindow?.webContents.send('game-state', gameSnapshot());

  if (game.waitingFor === 'player') {
    overlayWindow?.webContents.send('status', 'analyzing');
    requestSuggestion(1000);
  } else {
    overlayWindow?.webContents.send('status', 'waiting');
    requestOpponentSuggestions(game.fen);
  }

  return { ok: true, move_count: result.move_count, turn: result.turn };
});

ipcMain.handle('game-stop', () => {
  game = null;
  overlayWindow?.webContents.send('game-state', null);
  overlayWindow?.webContents.send('status', 'idle');
});

// Player submits the move they actually played (may differ from suggestion in adaptive mode)
ipcMain.handle('game-player-move', async (_, { uciMove }) => {
  if (!game) return { error: 'No active game' };

  const result = await applyMove(game.fen, uciMove);
  if (result.error) return result;

  game.fen   = result.fen;
  game.moves.push(result.move_uci);
  game.waitingFor = 'opponent';

  overlayWindow?.webContents.send('game-state', gameSnapshot());
  if (result.game_over) {
    overlayWindow?.webContents.send('status', 'idle');
    overlayWindow?.webContents.send('game-over', result.result);
    game = null;
    return { ok: true };
  }

  overlayWindow?.webContents.send('status', 'waiting');
  // Show what the opponent might play
  requestOpponentSuggestions(game.fen);
  return { ok: true };
});

// Opponent's move entered by the user
ipcMain.handle('game-opponent-move', async (_, { uciMove }) => {
  if (!game) return { error: 'No active game' };

  const result = await applyMove(game.fen, uciMove);
  if (result.error) return result;

  game.fen   = result.fen;
  game.moves.push(result.move_uci);
  game.waitingFor = 'player';

  overlayWindow?.webContents.send('game-state', gameSnapshot());
  if (result.game_over) {
    overlayWindow?.webContents.send('status', 'idle');
    overlayWindow?.webContents.send('game-over', result.result);
    game = null;
    return { ok: true };
  }

  // Analyze and suggest response
  overlayWindow?.webContents.send('status', 'analyzing');
  requestSuggestion();
  return { ok: true };
});

function gameSnapshot() {
  if (!game) return null;
  return {
    playerColor: game.playerColor,
    adaptive:    game.adaptive,
    fen:         game.fen,
    moves:       game.moves,
    waitingFor:  game.waitingFor,
    moveCount:   game.moves.length,
  };
}

// ── DOM Auto mode ─────────────────────────────────────────────────────────────

let autoWindow = null;
let autoGame   = null;

async function handleMovesStr(movesStr) {
  if (!movesStr) return;

  // Strip PGN header lines ([Event "?"] etc.) — keep only the moves section
  const cleaned = movesStr
    .split('\n')
    .filter(l => !l.trimStart().startsWith('['))
    .join(' ')
    .trim();
  if (!cleaned) return;   // no moves yet, nothing to analyze

  console.log('[auto] moves:', cleaned.slice(0, 120));
  const result = await parsePgn(cleaned);
  if (result.error) {
    console.error('[auto] error:', result.error, '| raw:', movesStr.slice(0, 80));
    overlayWindow?.webContents.send('auto-error', result.error);
    return;
  }
  if (autoGame && autoGame.fen === result.fen) return;
  autoGame = { fen: result.fen, moves: result.uci_moves, turn: result.turn };
  overlayWindow?.webContents.send('auto-state', {
    fen: result.fen, moveCount: result.move_count, turn: result.turn,
  });
  overlayWindow?.webContents.send('status', 'analyzing');
  analyzePosition(result.fen);
}

ipcMain.handle('auto-open', async (_, { url }) => {
  if (autoWindow && !autoWindow.isDestroyed()) {
    autoWindow.focus();
    autoWindow.loadURL(url);
    return { ok: true };
  }

  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  autoWindow = new BrowserWindow({
    width:  Math.min(1280, width - 420),
    height: Math.min(800, height),
    x: 0, y: 0,
    title: 'Chess (Auto mode)',
    webPreferences: {
      preload:          path.join(__dirname, 'preload-auto.js'),
      contextIsolation: false,
      nodeIntegration:  false,
    },
  });

  autoWindow.loadURL(url);

  autoWindow.webContents.ipc.on('dom-moves', (_, moves) => {
    if (!moves || !moves.length) return;
    // Single element with newlines = raw PGN blob from board object fallback
    // Multiple elements = array of SAN tokens from DOM extraction
    const movesStr = (moves.length === 1 && moves[0].includes('\n'))
      ? moves[0]
      : moves.join(' ');
    handleMovesStr(movesStr);
  });

  autoWindow.on('closed', () => {
    autoWindow = null;
    autoGame   = null;
    overlayWindow?.webContents.send('auto-state', null);
    overlayWindow?.webContents.send('status', 'idle');
  });

  return { ok: true };
});

ipcMain.handle('auto-close', () => {
  if (autoWindow && !autoWindow.isDestroyed()) autoWindow.close();
});

ipcMain.handle('auto-refresh', () => {
  autoGame = null;
  autoWindow?.webContents.send('dom-refresh');
});

ipcMain.handle('quit', () => app.quit());

// ── Overlay window ────────────────────────────────────────────────────────────

function createOverlay() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  overlayWindow = new BrowserWindow({
    width: 360,
    height: 520,
    x: width - 380,
    y: 20,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  overlayWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  overlayWindow.setVisibleOnAllWorkspaces(true);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  if (process.argv.includes('--dev')) overlayWindow.webContents.openDevTools({ mode: 'detach' });
}

// ── App lifecycle ─────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  createOverlay();
  startStockfish();
  startPython();
  globalShortcut.register('CommandOrControl+Shift+C', () => captureAndDetect());
  globalShortcut.register('CommandOrControl+Shift+X', () => {
    overlayWindow.isVisible() ? overlayWindow.hide() : overlayWindow.show();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (sfProc)      { sfProc.stdin.write('quit\n');  sfProc.kill(); }
  if (pyProc)      pyProc.kill();
  if (autoWindow && !autoWindow.isDestroyed()) autoWindow.destroy();
});

app.on('window-all-closed', () => app.quit());
