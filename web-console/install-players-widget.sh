#!/bin/bash
#
# install-players-widget.sh - Inject the Online Players widget into the Pterodactyl Panel
#
# Adds a floating "PLAYERS n / max" pill on server console pages that expands to
# show player names + skin heads. Data comes from the web console's public
# /api/public/players/<server_id> endpoint (Minecraft Server List Ping).
#
# Usage:
#   sudo ./install-players-widget.sh [api-base-url]
#   sudo PLAYERS_API_URL=https://web.cloudmc.online ./install-players-widget.sh
#
# NOTE: Panel updates overwrite wrapper.blade.php - re-run this script after updating.

set -e

PANEL_DIR="${PANEL_DIR:-/var/www/pterodactyl}"
API_URL="${1:-${PLAYERS_API_URL:-https://web.cloudmc.online}}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JS_SRC="$SCRIPT_DIR/players-widget.js"
JS_DEST_DIR="$PANEL_DIR/public/themes/pterodactyl/js"
WRAPPER="$PANEL_DIR/resources/views/templates/wrapper.blade.php"

GREEN='\033[0;32m'; BLUE='\033[0;34m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'

[ "$EUID" -ne 0 ] && { echo -e "${RED}✗ Run as root (sudo)${NC}"; exit 1; }
[ -f "$JS_SRC" ] || { echo -e "${RED}✗ players-widget.js not found next to this script${NC}"; exit 1; }
[ -f "$WRAPPER" ] || { echo -e "${RED}✗ Panel wrapper not found: $WRAPPER (set PANEL_DIR)${NC}"; exit 1; }

echo -e "${BLUE}Installing Players widget...${NC}"
echo -e "  Panel dir: $PANEL_DIR"
echo -e "  API base:  $API_URL"

# Deploy widget JS into the panel's public theme dir
mkdir -p "$JS_DEST_DIR"
sed "s|PLAYERS_API_URL|$API_URL|g" "$JS_SRC" > "$JS_DEST_DIR/players-widget.js"
chmod 644 "$JS_DEST_DIR/players-widget.js"
echo -e "${GREEN}✓${NC} Copied players-widget.js to $JS_DEST_DIR"

# Backup wrapper template once (shared with panel-customizer.sh)
if [ ! -f "$WRAPPER.backup" ]; then
    cp "$WRAPPER" "$WRAPPER.backup"
    echo -e "${GREEN}✓${NC} Backed up wrapper.blade.php"
fi

# Idempotent script tag injection before </body>
if ! grep -q "players-widget.js" "$WRAPPER"; then
    sed -i '/<\/body>/i \    <script src="{{ asset('"'"'themes/pterodactyl/js/players-widget.js'"'"') }}"></script>' "$WRAPPER"
    echo -e "${GREEN}✓${NC} Injected script tag into wrapper.blade.php"
else
    echo -e "${YELLOW}ℹ${NC} Script tag already present in wrapper.blade.php"
fi

# Clear compiled views so the injection takes effect
cd "$PANEL_DIR"
php artisan view:clear
echo -e "${GREEN}✓${NC} Cleared view cache"

echo ""
echo -e "${GREEN}Done!${NC} Open the panel, go to a Minecraft server's console page,"
echo -e "and hard-refresh (Ctrl+F5). The PLAYERS pill appears bottom-right."
echo -e "${YELLOW}Reminder:${NC} re-run this after any panel update."
