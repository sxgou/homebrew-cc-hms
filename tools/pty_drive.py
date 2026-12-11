#!/usr/bin/env python3
# Minimal terminal emulator driver for Claude Code TUI under a pty.
# Answers xterm capability queries so Ink can finish probing the terminal.
import os, pty, select, signal, sys, time, re, argparse

ap = argparse.ArgumentParser()
ap.add_argument("--cmd", required=True)
ap.add_argument("--type", default="")
ap.add_argument("--type-after", type=float, default=25.0)
ap.add_argument("--hold", type=float, default=50.0)
ap.add_argument("--marker", default="")
ap.add_argument("--raw", default="/tmp/pty_drive.raw")
args = ap.parse_args()

pid, fd = pty.fork()
if pid == 0:
    os.execvp("sh", ["sh", "-c", args.cmd])

import fcntl, struct, termios
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))

buf = bytearray()
answered = set()
seen_modes = set()
start = time.time()
typed = False
exited = None

MODE_STATE = {2026: 1, 2004: 1, 1016: 2}

def send(b):
    try: os.write(fd, b)
    except OSError: pass

def respond(data):
    # single-shot queries
    singles = [
        (b"\x1b[>0q", b"\x1bP>|xterm(370)\x1b\\"),
        (b"\x1b[c", b"\x1b[?62;1;2;6;9;15;18;21;22c"),
        (b"\x1b[?u", b"\x1b[?0u"),
        (b"\x1b]11;?", b"\x1b]11;rgb:0000/0000/0000\x1b\\"),
        (b"\x1b]10;?", b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"),
        (b"\x1b[16t", b"\x1b[6;20;10t"),
    ]
    for q, r in singles:
        if q in data:
            send(r)
    # DECRQM: CSI ? <mode> $ p  ->  CSI ? <mode> ; <state> $ y
    for m in re.finditer(rb"\x1b\[\?(\d+)\$p", data):
        mode = int(m.group(1))
        if mode in seen_modes: continue
        seen_modes.add(mode)
        state = MODE_STATE.get(mode, 2)
        send(("\x1b[?%d;%d$y" % (mode, state)).encode())
    # kitty graphics query: answer "unsupported" so probing stops
    if b"\x1b_G" in data and b"kitty_gfx" not in answered:
        seen = data.count(b"\x1b_G")
        if seen:
            send(b"\x1b_Gi=31;ENOTSUP\x1b\\"); answered.add(b"kitty_gfx")

last_cpu = None
while True:
    now = time.time()
    try:
        with open("/proc/%d/stat" % pid) as f:
            parts = f.read().rsplit(")", 1)[1].split()
        last_cpu = (int(parts[11]), int(parts[12]))
    except Exception:
        pass
    if now - start > args.hold:
        break
    r, _, _ = select.select([fd], [], [], 0.15)
    if fd in r:
        try: data = os.read(fd, 65536)
        except OSError: data = b""
        if not data: break
        buf += data
        respond(data)
    if not typed and args.type and now - start > args.type_after:
        if (not args.marker) or (args.marker.encode() in bytes(buf)):
            send(args.type.encode()); typed = True
    if typed:
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                exited = status; break
        except ChildProcessError:
            break

if exited is None:
    try: os.kill(pid, signal.SIGTERM)
    except ProcessLookupError: pass
    for _ in range(30):
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            break
        if wpid == pid:
            break
        time.sleep(0.1)
    else:
        try: os.kill(pid, signal.SIGKILL)
        except ProcessLookupError: pass
        try: os.waitpid(pid, 0)
        except ChildProcessError: pass

open(args.raw, "wb").write(bytes(buf))
print("=== cpu ticks:", last_cpu)
print("=== bytes:", len(buf), "typed:", typed, "exited:", exited)
