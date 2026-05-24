# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Linux desktop overlay app that:
1. Captures the screen via Electron's `desktopCapturer`
2. Detects a chess board using OpenCV (Python subprocess)
3. Converts board image to FEN notation
4. Feeds FEN to a local Stockfish binary
5. Shows the best move in a transparent always-on-top overlay window

## Setup

```bash
# System dependencies
sudo apt-get install -y nodejs npm stockfish python3-pip

# Python vision dependencies
pip3 install -r python/requirements.txt

# Node dependencies
npm install

# Run
npm start
# or with DevTools open:
npm run dev
```

## Hotkeys

| Key | Action |
|-----|--------|
| `Ctrl+Shift+C` | Scan screen and analyze |
| `Ctrl+Shift+X` | Toggle overlay visibility |

## Architecture

```
main.js          Electron main process
  ├─ Spawns stockfish binary as persistent child process (UCI protocol)
  ├─ On scan: captures screen → writes PNG to /tmp/chess_screen.png
  ├─ Calls python/detect_board.py as child process, reads JSON from stdout
  └─ Sends FEN to stockfish, streams results to renderer via IPC

preload.js       Exposes window.chess API to renderer via contextBridge

renderer/        UI (transparent overlay)
  ├─ index.html  Styled overlay panel
  └─ renderer.js Handles IPC events, renders best move and engine score line

python/
  └─ detect_board.py
       1. find_chessboard(): Canny edges → largest square-ish contour → (x,y,w,h)
       2. extract_board(): crop + resize to 800×800
       3. board_to_fen(): slice into 64 cells, classify_square() each
          → heuristic shape features (circularity, aspect, fill ratio) → piece char
       → outputs JSON: {"fen": "...", "board_rect": [...]}
```

## Key design decisions

- **Python subprocess for CV**: keeps Electron bundle light; Python has mature OpenCV bindings
- **Persistent Stockfish process**: UCI `isready/readyok` handshake on startup; commands queued until ready
- **Heuristic piece detection**: uses shape features (circularity, aspect ratio, fill, relative area) — works across different piece sets but may misclassify similar shapes (bishop/queen). For better accuracy, replace `guess_piece_type()` with template matching against known piece-set images placed in `assets/pieces/`
- **FEN defaults**: detected FEN always sets `w - - 0 1` (white to move, no castling rights) since those can't be inferred from a single image. The manual FEN input in the overlay lets the user paste a full FEN if needed.

## Piece classifier (detect_board.py)

The `classify_shape()` function uses a data-driven decision tree calibrated against actual chess.com screenshots at ~139px/square. Key signals (mw=mid-third width, tw=top-third width, cov=coverage):

- **Rook**: only piece where `mw/tw < 0.90` (neck below battlements is narrower than top)
- **King**: `cov > 0.48` (largest piece)
- **Queen**: `cov > 0.40 AND tw > 0.45`
- **Knight**: `mw > 0.55 AND tw < 0.42` (wide horse body, narrow head)
- **Pawn**: `cov < 0.30` (smallest piece)
- **Bishop**: `mw/tw > 1.60` (narrow top, widens to body)

If detection degrades on a different board theme/size, re-run the calibration script debug block in the git history to get new feature values for each piece type.

## Stockfish path lookup

`main.js:findStockfish()` checks `/usr/games/stockfish`, `/usr/bin/stockfish`, `/usr/local/bin/stockfish`. Add more paths there if needed.
