# Chess Assistant

A Linux desktop overlay that watches your chess game in real time and suggests the best moves using the Stockfish engine.

## Features

### Scan Mode
- Press `Ctrl+Shift+C` or click **Scan Screen** to capture your screen and detect the chess board automatically
- Supports chess.com and lichess board themes out of the box
- Paste a FEN string directly to analyze any position
- Shows best move, engine score line, and a move description (e.g. "Bishop to G7")

### Manual Mode
- Start a new game as White or Black
- **White**: engine suggests your opening move immediately
- **Black**: enter the opponent's move, engine responds with the best counter
- **Adaptive mode**: if you play a different move than suggested, the engine adjusts and continues from your actual position
- Accepts both UCI notation (`e2e4`) and SAN notation (`e4`, `Nf6`, `O-O`)
- One-click confirm button — pre-filled with the recommended move
- Piece quick-select buttons to speed up entering moves (click a piece, type the destination)
- Move history displayed in-game
- **Load from PGN**: paste a full or partial move list to resume a game mid-way and continue getting suggestions
- Opponent move suggestions — engine shows the top 5 moves your opponent is likely to play

### Auto Mode
- Opens chess.com or lichess inside a built-in browser window
- Reads moves automatically from the page DOM as you play — no manual input needed
- Engine analyzes the position after every move and updates suggestions in real time

## Requirements

- Linux (Ubuntu/Debian recommended)
- Node.js 18+
- Python 3.8+
- Stockfish
- Google Chrome or Chromium (for Auto mode)

## Installation

### 1. System dependencies

```bash
sudo apt-get update
sudo apt-get install -y nodejs npm stockfish python3-pip
```

### 2. Clone the repository

```bash
git clone <repo-url>
cd chess
```

### 3. Node dependencies

```bash
npm install
```

### 4. Python dependencies

```bash
pip3 install -r python/requirements.txt
```

The Python packages required are:

```
opencv-python-headless
numpy
chess
```

### 5. Run

```bash
npm start
```

To open with DevTools for debugging:

```bash
npm run dev
```

## Hotkeys

| Hotkey | Action |
|--------|--------|
| `Ctrl+Shift+C` | Scan screen and analyze |
| `Ctrl+Shift+X` | Toggle overlay visibility |

## Supported Chess Sites (Auto Mode)

- chess.com
- lichess.org
- chesskid.com

## Troubleshooting

**Stockfish not found**
```bash
sudo apt-get install stockfish
```
If installed in a non-standard path, add it to the `findStockfish()` function in `main.js`.

**OpenCV / Python error**
```bash
pip3 install opencv-python-headless numpy chess
```

**Board not detected in Scan mode**
- Make sure the full chess board is visible on screen with no obstructions
- The board must use a supported color theme (chess.com green, chess.com walnut, lichess blue, lichess green)
- Try clicking **Scan Screen** again — the detector caches the board position after the first successful scan

**Screen capture returns a blank image**
- Run with the included flag: `npm start` already includes `--enable-features=ScreenCaptureKitPickerScreen`
- On some Linux setups you may need to grant screen capture permission to Electron
