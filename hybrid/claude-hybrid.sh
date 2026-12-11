#!/bin/sh
# Claude Code v2.1.337 (hybrid) launcher for HarmonyOS / Bun 1.4.0.
#
# Runs the official 2.1.337 JS bundle on 2.1.245's patched Bun (Bun 1.4.0)
# with ant-polyfill.js providing the Bun.ant.CellSegmenter the bundle needs.
# The 2.1.245 install is used read-only; roll back by running your normal
# `claude` launcher again.
#
# Install: this file, ant-polyfill.js and hyb-entry.js are expected to live
# next to the extracted bundle, i.e. ~/.local/share/claude-2.1.337-hyb/ with
# bundle/cli.js inside it. Override CLAUDE_245_DIR / CLAUDE_337_DIR to taste.
#
# The polyfill is loaded by hyb-entry.js, not by `bun --preload`: Bun 1.4.0
# scans the cwd ancestry on the CLI-preload path, which prints a harmless
# EPERM on HarmonyOS (see README troubleshooting). A normal entry module
# loads the polyfill in the same order without that scan.

# strip session/provider env inherited from a parent Claude/Claude Code
unset ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_SMALL_FAST_MODEL \
      ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL \
      ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_CUSTOM_HEADERS \
      CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST \
      CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION \
      CLAUDE_PID CLAUDE_CODE_EXECPATH CLAUDE_EFFORT CLAUDECODE

B=${CLAUDE_245_DIR:-$HOME/.local/share/claude-2.1.245}
H=${CLAUDE_337_DIR:-$HOME/.local/share/claude-2.1.337-hyb}

export LD_LIBRARY_PATH=$B/lib
export LD_PRELOAD=$B/lib/intercept.so
export DISABLE_AUTOUPDATER=1

# private scratch dirs: 2.1.337's cross-session messaging socket refuses
# group-writable/world-owned dirs, and /tmp is not owned by the user.
RUNDIR=${XDG_RUNTIME_DIR:-/tmp/claude-337-$UID}
mkdir -p "$RUNDIR" && chmod 700 "$RUNDIR"
export CLAUDE_CODE_TMPDIR=$RUNDIR/tmp
mkdir -p "$CLAUDE_CODE_TMPDIR"

exec "$B/bin/claude.bun" \
  "$H/hyb-entry.js" \
  --messaging-socket-path "$RUNDIR/claude-msg-$$.sock" \
  "$@"
