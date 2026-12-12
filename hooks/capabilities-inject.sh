#!/usr/bin/env bash
# stuntman SessionStart hook — print CAPABILITIES.md so the agent sees what already
# exists before it claims something is missing. Acts only where the project has
# the file. Capped at 12 KB. Fails open: any error prints nothing.
input="$(cat 2>/dev/null)"
proj="$(printf '%s' "$input" | python3 -c "
import json, sys
try: d = json.load(sys.stdin)
except Exception: d = {}
print(d.get('cwd', '') or '')
" 2>/dev/null)"
[ -z "$proj" ] && proj="${CLAUDE_PROJECT_DIR:-$PWD}"
cd "$proj" 2>/dev/null || exit 0
[ -f CAPABILITIES.md ] || exit 0
echo "=== CAPABILITIES.md — what already exists (read before saying anything is missing) ==="
head -c 12288 CAPABILITIES.md 2>/dev/null
echo
exit 0
