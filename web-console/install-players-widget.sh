#!/bin/bash
#
# install-players-widget.sh - Inject the Online Players widget into the Pterodactyl Panel
#
# Adds a floating "PLAYERS n / max" pill on server console pages that expands to
# show player names + skin heads. Data comes from the web console's public
# /api/public/players/<server_id> endpoint, reached same-origin via an nginx
# /player-api/ proxy added to the panel site (no separate hostname needed).
#
# Usage:
#   sudo ./install-players-widget.sh [api-base]   # default: /player-api (same-origin)
#
# NOTE: Panel updates overwrite wrapper.blade.php - re-run this script after updating.

set -e

PANEL_DIR="${PANEL_DIR:-/var/www/pterodactyl}"
API_URL="${1:-${PLAYERS_API_URL:-/player-api}}"
API_BACKEND="${API_BACKEND:-http://127.0.0.1:8081/api/public/}"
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

# Script tag with cache-busting version (browsers cache the JS aggressively)
WIDGET_VERSION=$(date +%Y%m%d%H%M)
if grep -q "players-widget.js" "$WRAPPER"; then
    sed -i -E "s|players-widget\.js'\) \}\}(\?v=[0-9]+)?|players-widget.js') }}?v=$WIDGET_VERSION|g" "$WRAPPER"
    echo -e "${GREEN}✓${NC} Bumped widget cache-bust version to $WIDGET_VERSION"
else
    sed -i '/<\/body>/i \    <script src="{{ asset('"'"'themes/pterodactyl/js/players-widget.js'"'"') }}?v='"$WIDGET_VERSION"'"></script>' "$WRAPPER"
    echo -e "${GREEN}✓${NC} Injected script tag into wrapper.blade.php"
fi

# Clear compiled views so the injection takes effect
cd "$PANEL_DIR"
php artisan view:clear
echo -e "${GREEN}✓${NC} Cleared view cache"

# Same-origin nginx proxy: /player-api/ -> web console's /api/public/
# This avoids CORS, DNS and tunnel issues entirely.
if [ "$API_URL" = "/player-api" ]; then
    # -R (not -r): sites-enabled entries are symlinks, -r won't follow them
    PANEL_NGINX=$(grep -Rsl "pterodactyl" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ /etc/nginx/sites-available/ 2>/dev/null | head -1)
    if [ -n "$PANEL_NGINX" ]; then
        if ! grep -q "player-api" "$PANEL_NGINX"; then
            cp "$PANEL_NGINX" "$PANEL_NGINX.bak.$(date +%Y%m%d_%H%M%S)"
            sed -i '/location \/ {/i\    location /player-api/ {\n        proxy_pass '"$API_BACKEND"';\n        proxy_http_version 1.1;\n        proxy_set_header Host $host;\n    }\n' "$PANEL_NGINX"
            if nginx -t 2>/dev/null; then
                systemctl reload nginx
                echo -e "${GREEN}✓${NC} Added /player-api/ proxy to $PANEL_NGINX and reloaded nginx"
            else
                cp "$PANEL_NGINX.bak."* "$PANEL_NGINX" 2>/dev/null || true
                echo -e "${RED}✗ nginx config test failed - reverted. Check $PANEL_NGINX${NC}"
            fi
        else
            echo -e "${YELLOW}ℹ${NC} /player-api/ proxy already present in $PANEL_NGINX"
        fi
    else
        echo -e "${YELLOW}⚠${NC} Could not find panel nginx config - widget will fetch $API_URL directly."
        echo "  If the pill shows '--', add this inside the panel's nginx server block:"
        echo "    location /player-api/ { proxy_pass $API_BACKEND; }"
    fi
fi

echo ""
echo -e "${GREEN}Done!${NC} Open the panel, go to a Minecraft server's console page,"
echo -e "and hard-refresh (Ctrl+F5). The PLAYERS pill appears bottom-right."
echo -e "${YELLOW}Reminder:${NC} re-run this after any panel update."
