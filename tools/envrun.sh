#!/bin/sh
# Run a command in the hybrid environment (Bun 1.4.0 + intercept.so from
# 2.1.245), stripping session env inherited from a parent Claude Code.
#
#   tools/envrun.sh claude-hybrid.sh --version
#   tools/envrun.sh python3 tools/pty_drive.py --cmd '...'
#
# This is the environment-only part of hybrid/claude-hybrid.sh; use it when
# you want to run something other than the bundle's cli.js under the same
# Bun/ld setup.

unset ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_SMALL_FAST_MODEL \
      ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL \
      ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_CUSTOM_HEADERS \
      CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST \
      CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION \
      CLAUDE_PID CLAUDE_CODE_EXECPATH CLAUDE_EFFORT CLAUDECODE

B=${CLAUDE_BUN_DIR:-$HOME/.local/share/claude-2.1.245}

export LD_LIBRARY_PATH=$B/lib
export LD_PRELOAD=$B/lib/intercept.so

RUNDIR=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}/claude-337-$USER}
mkdir -p "$RUNDIR" && chmod 700 "$RUNDIR"
export CLAUDE_CODE_TMPDIR=$RUNDIR/tmp
mkdir -p "$CLAUDE_CODE_TMPDIR"

exec "$@"
