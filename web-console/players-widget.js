// Pterodactyl Panel - Widget Manager + Online Players Widget
// Injected into wrapper.blade.php by install-players-widget.sh
// Lives outside the React root so SPA re-renders never destroy it.
//
// Adds a floating "Widgets" settings button (bottom-right) that opens a
// settings modal styled like the panel. Widget settings persist in localStorage.
/* eslint-env browser */
(function () {
    'use strict';

    var API_BASE = 'PLAYERS_API_URL'; // replaced by install-players-widget.sh
    var LS_KEY = 'pw_settings_v1';
    var ROUTE_CHECK_MS = 1000;

    var DEFAULTS = {
        visible: true,      // show the players pill on server pages
        position: 'br',     // tl | tr | bl | br
        size: 'normal',     // compact | normal
        pollSec: 15,        // refresh interval
        autoExpand: false,  // open the name list automatically
        heads: true         // show skin head avatars in the list
    };

    var POSITIONS = {
        tl: { top: '16px', right: 'auto', bottom: 'auto', left: '16px' },
        tr: { top: '16px', right: '16px', bottom: 'auto', left: 'auto' },
        bl: { top: 'auto', right: 'auto', bottom: '16px', left: '16px' },
        br: { top: 'auto', right: '16px', bottom: '16px', left: 'auto' }
    };

    var settings = loadSettings();
    var serverId = null;
    var pollTimer = null;
    var pill = null;
    var expanded = false;
    var lastData = null;
    var gearBtn = null;
    var modal = null;

    // ---------- settings ----------

    function loadSettings() {
        try {
            return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(LS_KEY) || '{}'));
        } catch {
            return Object.assign({}, DEFAULTS);
        }
    }

    function saveSettings() {
        localStorage.setItem(LS_KEY, JSON.stringify(settings));
    }

    function applySettings() {
        saveSettings();
        renderPill();
        positionGear();
        restartPoll();
    }

    // ---------- helpers ----------

    function currentServerId() {
        var m = window.location.pathname.match(/^\/server\/([0-9a-f]{8,36})/i);
        return m ? m[1] : null;
    }

    function esc(s) {
        return String(s).replace(/[<>&"']/g, '');
    }

    var GEAR_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">' +
        '<path d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.5.5 0 0 0 .12-.64' +
        'l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.5.5 0 0 0-.5-.42' +
        'h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22' +
        'l-1.92 3.32c-.14.24-.1.45.12.64l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58' +
        'a.5.5 0 0 0-.12.64l1.92 3.32c.13.23.37.33.61.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54' +
        'c.03.26.25.42.5.42h3.84c.25 0 .47-.16.5-.42l.36-2.54c.59-.24 1.13-.57 1.62-.94l2.39.96' +
        'c.24.11.48 0 .61-.22l1.92-3.32c.14-.24.1-.45-.12-.64l-2.03-1.58zM12 15.6a3.6 3.6 0 1 1 0-7.2 ' +
        '3.6 3.6 0 0 1 0 7.2z"/></svg>';

    // ---------- players pill ----------

    function applyPillStyle() {
        var p = POSITIONS[settings.position] || POSITIONS.br;
        var compact = settings.size === 'compact';
        pill.style.cssText = [
            'position:fixed', 'z-index:9999',
            'top:' + p.top, 'right:' + p.right, 'bottom:' + p.bottom, 'left:' + p.left,
            'font-size:' + (compact ? '12px' : '13px'),
            'min-width:' + (compact ? '120px' : '150px'), 'max-width:260px',
            'color:#e5e7eb', 'background:rgba(17,24,39,0.95)',
            'border:1px solid rgba(255,255,255,0.1)', 'border-radius:10px',
            'box-shadow:0 4px 12px rgba(0,0,0,0.4)', 'overflow:hidden',
            'cursor:pointer', 'user-select:none',
            'display:' + (settings.visible ? 'block' : 'none')
        ].join(';');
    }

    function ensurePill() {
        if (pill && pill.isConnected) return pill;
        pill = document.createElement('div');
        pill.id = 'players-widget';
        pill.addEventListener('click', function () {
            expanded = !expanded;
            renderPill();
        });
        document.body.appendChild(pill);
        return pill;
    }

    function renderPill() {
        if (!serverId) return;
        var w = ensurePill();
        applyPillStyle();

        var d = lastData;
        var online = d && d.status === 'online';
        var pad = settings.size === 'compact' ? '6px 10px' : '9px 12px';

        var html = '<div style="display:flex;align-items:center;gap:8px;padding:' + pad + ';">' +
            '<span style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:' +
            (online ? '#22c55e;box-shadow:0 0 6px #22c55e;' : '#6b7280;') + '"></span>' +
            '<span style="font-weight:600;letter-spacing:0.5px;">PLAYERS</span>' +
            '<span style="margin-left:auto;font-weight:700;">' +
            (online ? d.online + ' / ' + d.max : '--') + '</span>' +
            '<span style="color:#9ca3af;font-size:10px;">' + (expanded ? '\u25B2' : '\u25BC') + '</span></div>';

        if (expanded && online) {
            html += '<div style="border-top:1px solid rgba(255,255,255,0.08);max-height:180px;overflow-y:auto;padding:6px 0;">';
            if (d.players && d.players.length) {
                for (var i = 0; i < d.players.length; i++) {
                    var safe = esc(d.players[i]);
                    html += '<div style="display:flex;align-items:center;gap:8px;padding:4px 12px;">' +
                        (settings.heads
                            ? '<img src="https://minotar.net/helm/' + encodeURIComponent(safe) + '/20.png" ' +
                              'width="20" height="20" alt="" style="border-radius:4px;" ' +
                              'onerror="this.style.display=\'none\'">'
                            : '') +
                        '<span>' + safe + '</span></div>';
                }
                if (d.names_limited) {
                    html += '<div style="padding:4px 12px;color:#9ca3af;font-size:11px;">+ more (names hidden by server)</div>';
                }
            } else {
                html += '<div style="padding:6px 12px;color:#9ca3af;">' +
                    (d.online > 0 ? d.online + ' online (names hidden by server)' : 'No players online') +
                    '</div>';
            }
            html += '</div>';
        }

        w.innerHTML = html;
    }

    // ---------- polling ----------

    function poll() {
        if (!serverId) return;
        fetch(API_BASE + '/api/public/players/' + serverId)
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { if (d) { lastData = d; renderPill(); } })
            .catch(function () { /* keep last known state */ });
    }

    function restartPoll() {
        if (pollTimer) clearInterval(pollTimer);
        if (serverId) pollTimer = setInterval(poll, settings.pollSec * 1000);
    }

    function stop() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (pill) { pill.remove(); pill = null; }
        lastData = null;
    }

    // ---------- settings gear + modal ----------

    function positionGear() {
        // Gear always sits bottom-right, shifted left when the pill shares the corner
        var offset = (settings.position === 'br' && settings.visible) ? '84px' : '16px';
        gearBtn.style.right = offset;
    }

    function ensureGear() {
        if (gearBtn && gearBtn.isConnected) return;
        gearBtn = document.createElement('button');
        gearBtn.type = 'button';
        gearBtn.title = 'Widget settings';
        gearBtn.style.cssText = [
            'position:fixed', 'bottom:16px', 'right:16px', 'z-index:9999',
            'display:flex', 'align-items:center', 'gap:6px',
            'padding:7px 12px', 'font-size:12px', 'font-weight:600',
            'color:#e5e7eb', 'background:rgba(17,24,39,0.95)',
            'border:1px solid rgba(255,255,255,0.1)', 'border-radius:10px',
            'box-shadow:0 4px 12px rgba(0,0,0,0.4)', 'cursor:pointer'
        ].join(';');
        gearBtn.innerHTML = GEAR_SVG + '<span>Widgets</span>';
        gearBtn.addEventListener('click', openModal);
        document.body.appendChild(gearBtn);
        positionGear();
    }

    function settingRow(label, controlHtml) {
        return '<div style="display:flex;align-items:center;justify-content:space-between;' +
            'gap:12px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.06);">' +
            '<span style="color:#d1d5db;">' + label + '</span>' + controlHtml + '</div>';
    }

    function buildModal() {
        modal = document.createElement('div');
        modal.id = 'pw-settings-modal';
        modal.style.cssText = [
            'position:fixed', 'inset:0', 'z-index:10000', 'display:none',
            'align-items:center', 'justify-content:center',
            'background:rgba(0,0,0,0.6)'
        ].join(';');

        var posBtns = ['tl', 'tr', 'bl', 'br'].map(function (p) {
            return '<button type="button" data-pos="' + p + '" class="pw-pos-btn" style="' +
                'width:34px;height:30px;border-radius:6px;border:1px solid rgba(255,255,255,0.15);' +
                'background:rgba(255,255,255,0.05);color:#e5e7eb;cursor:pointer;font-size:11px;">' +
                p.toUpperCase() + '</button>';
        }).join('');

        modal.innerHTML =
            '<div style="width:360px;max-width:90vw;background:#111827;border:1px solid rgba(255,255,255,0.12);' +
            'border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,0.6);color:#e5e7eb;font-size:13px;">' +

            '<div style="display:flex;align-items:center;padding:14px 18px;border-bottom:1px solid rgba(255,255,255,0.08);">' +
            '<span style="display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px;">' + GEAR_SVG +
            ' Widget Settings</span>' +
            '<button type="button" id="pw-close" style="margin-left:auto;background:none;border:none;' +
            'color:#9ca3af;font-size:18px;cursor:pointer;line-height:1;">&times;</button></div>' +

            '<div style="padding:6px 18px 14px;">' +
            '<div style="font-size:11px;font-weight:700;letter-spacing:1px;color:#9ca3af;padding:10px 0 2px;">PLAYERS WIDGET</div>' +

            settingRow('Show widget', '<input type="checkbox" id="pw-visible" style="width:16px;height:16px;">') +
            settingRow('Position', '<div style="display:flex;gap:4px;">' + posBtns + '</div>') +
            settingRow('Size', '<select id="pw-size" style="background:#1f2937;color:#e5e7eb;border:1px solid ' +
                'rgba(255,255,255,0.15);border-radius:6px;padding:4px 8px;">' +
                '<option value="normal">Normal</option><option value="compact">Compact</option></select>') +
            settingRow('Refresh interval', '<select id="pw-poll" style="background:#1f2937;color:#e5e7eb;' +
                'border:1px solid rgba(255,255,255,0.15);border-radius:6px;padding:4px 8px;">' +
                '<option value="5">5s</option><option value="10">10s</option><option value="15">15s</option>' +
                '<option value="30">30s</option><option value="60">60s</option></select>') +
            settingRow('Auto-expand player list', '<input type="checkbox" id="pw-autoexpand" style="width:16px;height:16px;">') +
            settingRow('Show skin heads', '<input type="checkbox" id="pw-heads" style="width:16px;height:16px;">') +

            '<div style="padding-top:12px;color:#6b7280;font-size:11px;">Settings save instantly and are ' +
            'stored in this browser. Press Alt+P anywhere to toggle the players widget.</div>' +
            '</div></div>';

        document.body.appendChild(modal);

        modal.addEventListener('click', function (e) {
            if (e.target === modal) closeModal();
        });
        modal.querySelector('#pw-close').addEventListener('click', closeModal);

        modal.querySelector('#pw-visible').addEventListener('change', function () {
            settings.visible = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-size').addEventListener('change', function () {
            settings.size = this.value;
            applySettings();
        });
        modal.querySelector('#pw-poll').addEventListener('change', function () {
            settings.pollSec = parseInt(this.value, 10);
            applySettings();
        });
        modal.querySelector('#pw-autoexpand').addEventListener('change', function () {
            settings.autoExpand = this.checked;
            expanded = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-heads').addEventListener('change', function () {
            settings.heads = this.checked;
            applySettings();
        });
        modal.querySelectorAll('.pw-pos-btn').forEach(function (btn) {
            btn.addEventListener('click', function () {
                settings.position = this.getAttribute('data-pos');
                syncModal();
                applySettings();
            });
        });
    }

    function syncModal() {
        modal.querySelector('#pw-visible').checked = settings.visible;
        modal.querySelector('#pw-size').value = settings.size;
        modal.querySelector('#pw-poll').value = String(settings.pollSec);
        modal.querySelector('#pw-autoexpand').checked = settings.autoExpand;
        modal.querySelector('#pw-heads').checked = settings.heads;
        modal.querySelectorAll('.pw-pos-btn').forEach(function (btn) {
            var active = btn.getAttribute('data-pos') === settings.position;
            btn.style.background = active ? '#2563eb' : 'rgba(255,255,255,0.05)';
            btn.style.borderColor = active ? '#2563eb' : 'rgba(255,255,255,0.15)';
        });
    }

    function openModal() {
        if (!modal) buildModal();
        syncModal();
        modal.style.display = 'flex';
    }

    function closeModal() {
        if (modal) modal.style.display = 'none';
    }

    // ---------- keyboard shortcut ----------

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') closeModal();
        if (e.altKey && (e.key === 'p' || e.key === 'P')) {
            settings.visible = !settings.visible;
            applySettings();
        }
    });

    // ---------- SPA navigation watcher ----------

    ensureGear();

    setInterval(function () {
        var id = currentServerId();
        if (id === serverId) return;
        stop();
        serverId = id;
        if (serverId) {
            expanded = settings.autoExpand;
            renderPill();
            poll();
            restartPoll();
        }
    }, ROUTE_CHECK_MS);
})();
