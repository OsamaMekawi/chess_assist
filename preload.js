const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chess', {
  // Scan mode
  scan:         ()        => ipcRenderer.invoke('scan'),
  analyzeFen:   (fen)     => ipcRenderer.invoke('analyze-fen', fen),
  stopAnalysis: ()        => ipcRenderer.invoke('stop-analysis'),

  // Manual game mode
  gameStart:        (opts)  => ipcRenderer.invoke('game-start', opts),
  gameLoadPgn:      (opts)  => ipcRenderer.invoke('game-load-pgn', opts),
  gameStop:         ()      => ipcRenderer.invoke('game-stop'),
  gamePlayerMove:   (move)  => ipcRenderer.invoke('game-player-move',   { uciMove: move }),
  gameOpponentMove: (move)  => ipcRenderer.invoke('game-opponent-move', { uciMove: move }),

  // DOM auto mode
  autoOpen:    (opts) => ipcRenderer.invoke('auto-open', opts),
  autoClose:   ()     => ipcRenderer.invoke('auto-close'),
  autoRefresh: ()     => ipcRenderer.invoke('auto-refresh'),

  quit: () => ipcRenderer.invoke('quit'),

  // Events → renderer
  onStatus:          (cb) => ipcRenderer.on('status',          (_, v) => cb(v)),
  onBestMove:        (cb) => ipcRenderer.on('best-move',       (_, v) => cb(v)),
  onAnalysisInfo:    (cb) => ipcRenderer.on('analysis-info',   (_, v) => cb(v)),
  onFenDetected:     (cb) => ipcRenderer.on('fen-detected',    (_, v) => cb(v)),
  onDetectionError:  (cb) => ipcRenderer.on('detection-error', (_, v) => cb(v)),
  onGameState:          (cb) => ipcRenderer.on('game-state',          (_, v) => cb(v)),
  onGameOver:           (cb) => ipcRenderer.on('game-over',           (_, v) => cb(v)),
  onOpponentSuggestions:(cb) => ipcRenderer.on('opponent-suggestions',(_, v) => cb(v)),
  onAutoState:          (cb) => ipcRenderer.on('auto-state',          (_, v) => cb(v)),
  onAutoError:          (cb) => ipcRenderer.on('auto-error',          (_, v) => cb(v)),
});
