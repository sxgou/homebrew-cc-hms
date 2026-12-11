#!/bin/sh
# Run a command in the hybrid environment (HarmonyBrew's bun), stripping
# session env inherited from a parent Claude Code.
#
#   tools/envrun.sh claude-hybrid.sh --version
#   tools/envrun.sh python3 tools/pty_drive.py --cmd '...'
#
# This is the environment-only part of hybrid/claude-hybrid.sh; use it when
# you want to run something other than the bundle's cli.js under the same
# Bun setup.

unset ANTHROPIC_BASE_URL ANTHROPIC_MODEL ANTHROPIC_SMALL_FAST_MODEL \
      ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL \
      ANTHROPIC_DEFAULT_HAIKU_MODEL ANTHROPIC_CUSTOM_HEADERS \
      CLAUDE_CODE_MAX_CONTEXT_TOKENS CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST \
      CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION \
      CLAUDE_PID CLAUDE_CODE_EXECPATH CLAUDE_EFFORT CLAUDECODE

BUN=${CC_HYBRID_BUN:-$(command -v bun 2>/dev/null)}
if [ -z "$BUN" ]; then
  echo "envrun: bun not found; install HarmonyBrew's bun ('brew install bun')" >&2
  exit 1
fi
export CC_HYBRID_BUN=$BUN

RUNDIR=${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}/claude-337-$USER}
mkdir -p "$RUNDIR" && chmod 700 "$RUNDIR"
export CLAUDE_CODE_TMPDIR=$RUNDIR/tmp
mkdir -p "$CLAUDE_CODE_TMPDIR"

exec "$@"
