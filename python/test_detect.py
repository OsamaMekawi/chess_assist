#!/usr/bin/env python3
"""Quick test: run detect_board.py on a local image and print result."""
import subprocess, sys, json

img = sys.argv[1] if len(sys.argv) > 1 else '/tmp/chess_screen.png'
result = subprocess.run(['python3', 'detect_board.py', img], capture_output=True, text=True)
print("stdout:", result.stdout)
print("stderr:", result.stderr)
try:
    data = json.loads(result.stdout)
    print("FEN:", data.get('fen'))
except Exception as e:
    print("Parse error:", e)
