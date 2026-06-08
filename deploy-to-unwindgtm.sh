#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# deploy-to-unwindgtm.sh
# Copies a finished agent from this repo into the unwindgtm website repo,
# fixing all path differences automatically.
#
# Usage:
#   ./deploy-to-unwindgtm.sh <agent-filename> [path/to/unwindgtm/repo]
#
# Examples:
#   ./deploy-to-unwindgtm.sh my-new-agent.html
#   ./deploy-to-unwindgtm.sh my-new-agent.html ~/Documents/GitHub/unwindgtm_
# ─────────────────────────────────────────────────────────────────────────────

set -e

AGENT_FILE="$1"
UNWIND_REPO="${2:-$HOME/Documents/Claude/Projects/Unwind GTM Website}"

# ── Validation ────────────────────────────────────────────────────────────────
if [ -z "$AGENT_FILE" ]; then
  echo "❌  Usage: ./deploy-to-unwindgtm.sh <agent-filename.html> [path/to/unwindgtm/repo]"
  exit 1
fi

SRC="agents/$AGENT_FILE"
if [ ! -f "$SRC" ]; then
  echo "❌  File not found: $SRC"
  echo "    Make sure the agent is in the agents/ folder."
  exit 1
fi

DEST_DIR="$UNWIND_REPO/pages/tools"
if [ ! -d "$DEST_DIR" ]; then
  echo "❌  Unwind GTM repo not found at: $UNWIND_REPO"
  echo "    Pass the correct path as the second argument."
  exit 1
fi

DEST="$DEST_DIR/$AGENT_FILE"

# ── Path translation ──────────────────────────────────────────────────────────
# standalone repo          →  unwindgtm website
# ../assets/css/main.css   →  ../../assets/css/main.css
# ../assets/css/agent-tool.css  →  agent-tool.css  (same folder on site)
# ../assets/js/nav.js      →  ../../assets/js/nav-tools.js
# ../assets/js/agent-utils.js →  ../../assets/js/agent-utils.js
# ../index.html (back link) →  ../ai-innovation.html
# ← All Agents             →  ← All Tools

sed \
  -e 's|href="../assets/css/main.css"|href="../../assets/css/main.css"|g' \
  -e 's|href="../assets/css/agent-tool.css"|href="agent-tool.css"|g' \
  -e 's|src="../assets/js/nav\.js"|src="../../assets/js/nav-tools.js"|g' \
  -e 's|src="../assets/js/agent-utils\.js"|src="../../assets/js/agent-utils.js"|g' \
  -e 's|href="../index\.html" class="tool-back">← All Agents|href="../ai-innovation.html" class="tool-back">← All Tools|g' \
  "$SRC" > "$DEST"

echo "✅  Deployed: $AGENT_FILE  →  $DEST"
echo ""
echo "Next steps:"
echo "  1. Add an agent card to:  $UNWIND_REPO/pages/ai-innovation.html"
echo "  2. Update sitemap:        $UNWIND_REPO/sitemap.xml"
echo "  3. Push to GitHub:"
echo "     cd \"$UNWIND_REPO\""
echo "     git add -A && git commit -m \"Add $AGENT_FILE\" && git push"
