#!/usr/bin/env python3
"""
Chess board detector — persistent server mode + one-shot CLI.

Server mode (--server): reads "image_path|hint_json\\n" lines from stdin,
writes one JSON result line per request to stdout.

CLI mode: python3 detect_board.py <image_path>
"""

import sys, json, os
import numpy as np
import chess

try:
    import cv2
except ImportError:
    print(json.dumps({"error": "OpenCV not installed. Run: pip3 install opencv-python-headless"}))
    sys.exit(1)

# ── Palette / color constants ─────────────────────────────────────────────────

PALETTES = [
    {"light": np.array([208, 236, 235], np.float32), "dark": np.array([82,  149, 115], np.float32), "name": "chess.com-green"},
    {"light": np.array([209, 190, 168], np.float32), "dark": np.array([81,   60,  47], np.float32), "name": "chess.com-walnut"},
    {"light": np.array([205, 211, 240], np.float32), "dark": np.array([115, 149, 181], np.float32), "name": "lichess-blue"},
    {"light": np.array([189, 209, 164], np.float32), "dark": np.array([102, 140,  71], np.float32), "name": "lichess-green"},
]
COLOR_TOL = 30.0

HIGHLIGHT_COLORS = np.array([
    [66,  202, 185],
    [128, 245, 245],
    [75,  210, 190],
], np.float32)
HIGHLIGHT_TOL = 45.0

CELL_BORDER = 3


# ── Board detection ────────────────────────────────────────────────────────────

def detect_palette(img):
    """Vectorized palette detection — samples every 8th pixel."""
    samples = img[::8, ::8].reshape(-1, 3).astype(np.float32)
    best_pal, best_score = None, 0
    for pal in PALETTES:
        sl = np.linalg.norm(samples - pal["light"], axis=1) < COLOR_TOL
        sd = np.linalg.norm(samples - pal["dark"],  axis=1) < COLOR_TOL
        score = int(sl.sum() + sd.sum())
        if score > best_score:
            best_score, best_pal = score, pal
    return best_pal, best_score


def find_board_bounds_fast(img, pal):
    """
    Vectorized board boundary detection.
    Instead of looping per pixel, compute per-row and per-column board-color hit counts
    using numpy broadcasting.
    """
    h, w = img.shape[:2]

    # Subsample for speed — every 4th pixel
    sub_rows = img[:, ::4, :].astype(np.float32)   # shape (h, w//4, 3)
    sub_cols = img[::4, :, :].astype(np.float32)   # shape (h//4, w, 3)

    def board_hits_rows(sub):
        dl = np.linalg.norm(sub - pal["light"], axis=2) < COLOR_TOL
        dd = np.linalg.norm(sub - pal["dark"],  axis=2) < COLOR_TOL
        return (dl | dd).sum(axis=1)   # hits per row

    def board_hits_cols(sub):
        dl = np.linalg.norm(sub - pal["light"], axis=2) < COLOR_TOL
        dd = np.linalg.norm(sub - pal["dark"],  axis=2) < COLOR_TOL
        return (dl | dd).sum(axis=0)   # hits per col

    row_hits = board_hits_rows(sub_rows)
    col_hits = board_hits_cols(sub_cols)

    row_thr = (w // 4) // 8
    col_thr = (h // 4) // 8

    board_rows = np.where(row_hits > row_thr)[0]
    board_cols = np.where(col_hits > col_thr)[0]

    if not len(board_rows) or not len(board_cols):
        return None

    return int(board_cols.min()), int(board_rows.min()), int(board_cols.max()), int(board_rows.max())


def verify_board_rect(img, pal, rect):
    """
    Quick check that a cached board rect still contains board colors.
    Returns True if valid.
    """
    x1, y1, w, h = rect
    sample = img[y1:y1+h:16, x1:x1+w:16].astype(np.float32).reshape(-1, 3)
    dl = (np.linalg.norm(sample - pal["light"], axis=1) < COLOR_TOL).sum()
    dd = (np.linalg.norm(sample - pal["dark"],  axis=1) < COLOR_TOL).sum()
    total = len(sample)
    return (dl + dd) / total > 0.3


# ── Piece mask + classification ───────────────────────────────────────────────

def isolate_piece_mask(cell, bg_color):
    cell_f = cell.astype(np.float32)
    bg_f   = bg_color.astype(np.float32)

    is_bg = np.linalg.norm(cell_f - bg_f, axis=2) < COLOR_TOL

    # Vectorized highlight check
    for hl in HIGHLIGHT_COLORS:
        is_bg |= np.linalg.norm(cell_f - hl, axis=2) < HIGHLIGHT_TOL

    mask = (~is_bg).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k)
    return mask


def classify_cell(cell, mask):
    h, w = cell.shape[:2]
    cov = float(mask.mean())
    if cov < 0.10:
        return None

    # ── Piece color ───────────────────────────────────────────────────────────
    gray = cv2.cvtColor(cell, cv2.COLOR_BGR2GRAY)
    px = gray[mask > 0]
    is_white = float((px > 150).mean()) > 0.35 or (
        float((px > 150).mean()) <= 0.35 and float((px < 90).mean()) <= 0.15
        and float(px.mean()) > 128
    )

    # ── Piece type ────────────────────────────────────────────────────────────
    piece_type = classify_shape(mask, h, w, cov)
    return piece_type.upper() if is_white else piece_type.lower()


def classify_shape(mask, h, w, cov):
    """
    Data-driven decision tree calibrated on chess.com green theme ~139px/sq.

    mw/tw < 0.90  → rook   (only piece narrower in middle than top)
    cov > 0.48    → king   (largest)
    cov>0.40 tw>0.45 → queen
    mw>0.55 tw<0.42  → knight
    cov < 0.30    → pawn   (smallest)
    ratio > 1.60  → bishop (narrow top, wider body)
    """
    ys, xs = np.where(mask > 0)
    if not len(ys):
        return 'p'

    top, bottom = int(ys.min()), int(ys.max())
    span = bottom - top
    if span < 5:
        return 'p'

    # Row-width profile — vectorized
    rows = np.arange(top, bottom + 1)
    widths = np.zeros(len(rows), dtype=np.float32)
    for i, y in enumerate(rows):
        cols = np.where(mask[y] > 0)[0]
        widths[i] = (cols[-1] - cols[0] + 1) / w if len(cols) > 1 else 0

    n = len(widths)
    tw = float(widths[:n//3].mean())        if n >= 3 else 0
    mw = float(widths[n//3:2*n//3].mean()) if n >= 3 else 0

    ratio = mw / tw if tw > 0.05 else 1.0

    if ratio < 0.90:              return 'r'
    if cov > 0.48:                return 'k'
    if cov > 0.40 and tw > 0.45: return 'q'
    if mw > 0.55 and tw < 0.42:  return 'n'
    if cov < 0.30:                return 'p'
    if ratio > 1.60 and cov<0.42:return 'b'
    if cov < 0.38:                return 'p'
    return 'r'


# ── FEN builder ───────────────────────────────────────────────────────────────

def board_to_fen(img, x1, y1, x2, y2, pal):
    board_w = x2 - x1
    board_h = y2 - y1
    rows = []

    for rank_idx in range(8):
        empty = 0
        rank_str = ''
        for file_idx in range(8):
            sw, sh = board_w / 8, board_h / 8
            cx = int(round(x1 + file_idx * sw))
            cy = int(round(y1 + rank_idx * sh))
            ex = int(round(cx + sw))
            ey = int(round(cy + sh))
            cell = img[cy + CELL_BORDER:ey - CELL_BORDER,
                       cx + CELL_BORDER:ex - CELL_BORDER]

            bg = pal["light"] if (file_idx + rank_idx) % 2 == 0 else pal["dark"]
            mask = isolate_piece_mask(cell, bg)
            result = classify_cell(cell, mask)

            if result is None:
                empty += 1
            else:
                if empty:
                    rank_str += str(empty)
                    empty = 0
                rank_str += result

        if empty:
            rank_str += str(empty)
        rows.append(rank_str)

    return '/'.join(rows) + ' w - - 0 1'


# ── Core detect function ──────────────────────────────────────────────────────

def detect(img_path, hint_rect=None):
    img = cv2.imread(img_path)
    if img is None:
        return {"error": f"Cannot read image: {img_path}"}

    pal, score = detect_palette(img)
    if score < 10:
        return {"error": "No chess board detected. Make sure the board is fully visible."}

    # Try cached rect first
    x1, y1, x2, y2 = None, None, None, None
    if hint_rect:
        hx, hy, hw, hh = hint_rect
        if verify_board_rect(img, pal, hint_rect):
            x1, y1 = hx, hy
            x2, y2 = hx + hw, hy + hh

    if x1 is None:
        bounds = find_board_bounds_fast(img, pal)
        if bounds is None:
            return {"error": "Could not locate board boundaries."}
        x1, y1, x2, y2 = bounds

    fen = board_to_fen(img, x1, y1, x2, y2, pal)
    return {
        "fen": fen,
        "board_rect": [x1, y1, x2 - x1, y2 - y1],
        "palette": pal["name"],
    }


# ── Game / move helpers ───────────────────────────────────────────────────────

def cmd_move(fen, uci_move):
    """Apply a UCI move to a FEN, return new state."""
    try:
        board = chess.Board(fen)
    except Exception as e:
        return {"error": f"Invalid FEN: {e}"}

    move = None
    # Try UCI first (case-insensitive), then SAN (so users can type "d4", "Bg7", or "d2d4")
    try:
        m = chess.Move.from_uci(uci_move.lower())
        if m in board.legal_moves:
            move = m
    except Exception:
        pass

    if move is None:
        try:
            move = board.parse_san(uci_move)
        except Exception:
            legal = [m.uci() for m in board.legal_moves]
            return {"error": f"Invalid move '{uci_move}' — try UCI (d2d4) or SAN (d4)", "legal_moves": legal[:20]}

    board.push(move)
    result = {
        "fen": board.fen(),
        "move_uci": move.uci(),
        "game_over": board.is_game_over(),
    }
    if board.is_game_over():
        outcome = board.outcome()
        result["result"] = outcome.result() if outcome else "*"
    return result


def cmd_pgn(moves_str):
    """
    Parse a space/newline-separated list of SAN moves (optionally with move numbers)
    and return the resulting FEN + UCI move list.
    """
    board = chess.Board()
    uci_moves = []

    tokens = moves_str.replace('\n', ' ').split()
    for token in tokens:
        token = token.strip()
        # Skip move numbers (1. 1... 12.) and result tokens
        if not token or token[-1] == '.' or token in ('1-0', '0-1', '1/2-1/2', '*'):
            continue
        # Strip trailing annotation symbols
        token = token.rstrip('!?+#')
        if not token:
            continue
        try:
            move = board.parse_san(token)
            uci_moves.append(move.uci())
            board.push(move)
        except Exception as e:
            return {
                "error": f"Invalid move '{token}' (move {len(uci_moves)+1}): {e}",
                "processed_moves": uci_moves,
                "processed_count": len(uci_moves),
            }

    return {
        "fen": board.fen(),
        "uci_moves": uci_moves,
        "move_count": len(uci_moves),
        "turn": "white" if board.turn == chess.WHITE else "black",
    }


def cmd_uci_to_san(fen, uci_moves_str):
    """Convert space-separated UCI moves to SAN for display."""
    try:
        board = chess.Board(fen)
    except Exception as e:
        return {"error": str(e)}
    result = []
    for uci in uci_moves_str.split():
        try:
            move = chess.Move.from_uci(uci)
            result.append(board.san(move))
        except Exception:
            result.append(uci)
    return {"san_moves": result}


def cmd_legal_moves(fen):
    """Return all legal moves for the position."""
    try:
        board = chess.Board(fen)
        return {"legal_moves": [m.uci() for m in board.legal_moves]}
    except Exception as e:
        return {"error": str(e)}


# ── Server mode ───────────────────────────────────────────────────────────────

def run_server():
    sys.stdout.write('READY\n')
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        # Command dispatch: first field is the command type
        parts = line.split('|')
        cmd = parts[0]

        try:
            if cmd == 'detect':
                # detect|<image_path>|<hint_json>
                img_path = parts[1] if len(parts) > 1 else ''
                hint = None
                if len(parts) > 2 and parts[2] != 'null':
                    try:
                        hint = json.loads(parts[2])
                    except Exception:
                        pass
                result = detect(img_path, hint)

            elif cmd == 'move':
                # move|<fen>|<uci_move>
                fen = parts[1] if len(parts) > 1 else ''
                uci = parts[2] if len(parts) > 2 else ''
                result = cmd_move(fen, uci)

            elif cmd == 'legal':
                # legal|<fen>
                fen = parts[1] if len(parts) > 1 else ''
                result = cmd_legal_moves(fen)

            elif cmd == 'san':
                # san|<fen>|<uci_moves space separated>
                fen      = parts[1] if len(parts) > 1 else ''
                uci_list = parts[2] if len(parts) > 2 else ''
                result   = cmd_uci_to_san(fen, uci_list)

            elif cmd == 'pgn':
                # pgn|<moves string (spaces or newlines, SAN or with move numbers)>
                moves_str = '|'.join(parts[1:]) if len(parts) > 1 else ''
                result = cmd_pgn(moves_str)

            else:
                # Legacy fallback: treat as detect with old format "image_path|hint"
                img_path = parts[0]
                hint = None
                if len(parts) > 1 and parts[1] != 'null':
                    try:
                        hint = json.loads(parts[1])
                    except Exception:
                        pass
                result = detect(img_path, hint)

        except Exception as e:
            result = {"error": str(e)}

        sys.stdout.write(json.dumps(result) + '\n')
        sys.stdout.flush()


# ── CLI mode ──────────────────────────────────────────────────────────────────

def main():
    if '--server' in sys.argv:
        run_server()
        return

    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: detect_board.py <image_path>"}))
        sys.exit(1)

    result = detect(sys.argv[1])
    print(json.dumps(result))
    if 'error' in result:
        sys.exit(1)


if __name__ == '__main__':
    main()
