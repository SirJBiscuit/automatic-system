// Pterodactyl Panel - Widget Manager + Online Players Widget
// Injected into wrapper.blade.php by install-players-widget.sh
// Lives outside the React root so SPA re-renders never destroy it.
//
// Features: live player pill (n/max), expandable roster with play time +
// skin heads, join/leave activity log, last-seen tracking, quick actions
// (broadcast say / msg / kick / ban via the panel's own client API),
// and a Widget Settings modal. Settings persist in localStorage.
/* eslint-env browser */
(function () {
    'use strict';

    var API_BASE = 'PLAYERS_API_URL'; // replaced by install-players-widget.sh
    var LS_KEY = 'pw_settings_v1';
    var ROUTE_CHECK_MS = 1000;

    var DEFAULTS = {
        visible: true,
        position: 'br',     // tl | tr | bl | br
        size: 'normal',     // compact | normal
        pollSec: 15,
        autoExpand: false,
        heads: true,
        showLog: true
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
    var msgTarget = null;   // player name when in "message player" mode
    var confirmBtn = null;  // armed kick/ban button state
    var sendFlash = false;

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
        positionGear(); // also runs when renderPill early-returns (no server page)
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

    function isMobile() {
        return window.innerWidth < 640;
    }

    function fmtDur(sec) {
        if (sec == null) return '';
        sec = Math.floor(sec);
        if (sec < 60) return sec + 's';
        if (sec < 3600) return Math.floor(sec / 60) + 'm';
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        return m ? h + 'h ' + m + 'm' : h + 'h';
    }

    function fmtAgo(ts) {
        return fmtDur(Math.max(0, Date.now() / 1000 - ts)) + ' ago';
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

    // ---------- console commands via the panel's own client API ----------

    function sendCommand(cmd, cb) {
        var xsrf = (document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1];
        fetch('/api/client/servers/' + serverId + '/command', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'X-XSRF-TOKEN': xsrf ? decodeURIComponent(xsrf) : ''
            },
            body: JSON.stringify({ command: cmd })
        }).then(function (r) {
            if (cb) cb(r.ok || r.status === 204);
        }).catch(function () {
            if (cb) cb(false);
        });
    }

    // ---------- players pill ----------

    function applyPillStyle() {
        var p = POSITIONS[settings.position] || POSITIONS.br;
        var compact = settings.size === 'compact' || isMobile();
        pill.style.cssText = [
            'position:fixed', 'z-index:9999',
            'top:' + p.top, 'right:' + p.right, 'bottom:' + p.bottom, 'left:' + p.left,
            'font-size:' + (compact ? '12px' : '13px'),
            'min-width:' + (compact ? '110px' : '150px'),
            'max-width:' + (isMobile() ? '72vw' : '280px'),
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
        pill.addEventListener('click', function (e) {
            // Interactive elements (buttons/inputs/labels) handle themselves
            if (e.target.closest('button, input, label, .pw-no-toggle')) return;
            expanded = !expanded;
            renderPill();
        });
        document.body.appendChild(pill);
        return pill;
    }

    function actBtn(action, name, label, color) {
        var armed = confirmBtn && confirmBtn.action === action && confirmBtn.name === name;
        return '<button type="button" class="pw-no-toggle" data-act="' + action + '" data-name="' +
            esc(name) + '" style="font-size:9px;font-weight:700;letter-spacing:0.3px;padding:2px 6px;' +
            'border-radius:5px;border:1px solid rgba(255,255,255,0.15);cursor:pointer;' +
            'background:' + (armed ? '#dc2626' : 'rgba(255,255,255,0.06)') + ';color:' +
            (armed ? '#fff' : color) + ';">' + (armed ? 'SURE?' : label.toUpperCase()) + '</button>';
    }

    function playerRow(detail) {
        var safe = esc(detail.name);
        var time = detail.seconds != null ? fmtDur(detail.seconds) : '';
        return '<div style="display:flex;align-items:center;gap:8px;padding:4px 12px;" class="pw-no-toggle">' +
            (settings.heads
                ? '<img src="https://minotar.net/helm/' + encodeURIComponent(safe) + '/20.png" ' +
                  'width="20" height="20" alt="" style="border-radius:4px;flex-shrink:0;" ' +
                  'onerror="this.style.display=\'none\'">'
                : '') +
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + safe + '</span>' +
            '<span style="margin-left:auto;color:#9ca3af;font-size:11px;flex-shrink:0;">' + time + '</span>' +
            '<span style="display:flex;gap:3px;flex-shrink:0;">' +
            actBtn('msg', detail.name, 'msg', '#93c5fd') +
            actBtn('kick', detail.name, 'kick', '#fca5a5') +
            actBtn('ban', detail.name, 'ban', '#f87171') +
            '</span></div>';
    }

    function logRow(ev) {
        var join = ev.event === 'join';
        var label = join ? 'joined' : 'left';
        var extra = (!join && ev.session_seconds) ? ' (played ' + fmtDur(ev.session_seconds) + ')' : '';
        return '<div style="display:flex;align-items:center;gap:6px;padding:2px 12px;font-size:11px;color:#9ca3af;">' +
            '<span style="color:' + (join ? '#22c55e' : '#ef4444') + ';font-weight:700;width:10px;">' +
            (join ? '+' : '\u2212') + '</span>' +
            '<span style="color:#d1d5db;">' + esc(ev.name) + '</span>' +
            '<span>' + label + extra + '</span>' +
            '<span style="margin-left:auto;">' + fmtAgo(ev.ts) + '</span></div>';
    }

    function renderPill() {
        if (!serverId) return;
        var w = ensurePill();
        applyPillStyle();

        var d = lastData;
        var online = d && d.status === 'online';
        var pad = (settings.size === 'compact' || isMobile()) ? '6px 10px' : '9px 12px';

        var html = '<div style="display:flex;align-items:center;gap:8px;padding:' + pad + ';">' +
            '<span style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:' +
            (online ? '#22c55e;box-shadow:0 0 6px #22c55e;' : '#6b7280;') + '"></span>' +
            '<span style="font-weight:600;letter-spacing:0.5px;">PLAYERS</span>' +
            '<span style="margin-left:auto;font-weight:700;">' +
            (online ? d.online + ' / ' + d.max : '--') + '</span>' +
            '<span style="color:#9ca3af;font-size:10px;">' + (expanded ? '\u25B2' : '\u25BC') + '</span></div>';

        if (expanded && online) {
            html += '<div style="border-top:1px solid rgba(255,255,255,0.08);max-height:' +
                (isMobile() ? '140px' : '180px') + ';overflow-y:auto;padding:6px 0;" class="pw-no-toggle">';

            var details = d.player_details || [];
            if (details.length) {
                for (var i = 0; i < details.length; i++) {
                    html += playerRow(details[i]);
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

            // Recent join/leave activity
            if (settings.showLog && d.log && d.log.length) {
                html += '<div class="pw-no-toggle" style="border-top:1px solid rgba(255,255,255,0.08);' +
                    'padding:6px 0 4px;"><div style="padding:0 12px 3px;font-size:10px;font-weight:700;' +
                    'letter-spacing:1px;color:#6b7280;">RECENT</div>' +
                    '<div style="max-height:' + (isMobile() ? '80px' : '110px') + ';overflow-y:auto;">';
                var log = d.log.slice().reverse();
                for (var j = 0; j < log.length; j++) {
                    html += logRow(log[j]);
                }
                html += '</div></div>';
            }

            // Quick message bar
            html += '<div class="pw-no-toggle" style="display:flex;align-items:center;gap:5px;' +
                'border-top:1px solid rgba(255,255,255,0.08);padding:7px 10px;">' +
                (msgTarget
                    ? '<span style="font-size:10px;color:#93c5fd;flex-shrink:0;">to ' + esc(msgTarget) +
                      ' <button type="button" data-act="cleartarget" style="background:none;border:none;' +
                      'color:#9ca3af;cursor:pointer;font-size:11px;padding:0;">&times;</button></span>'
                    : '') +
                '<input id="pw-msg-input" type="text" placeholder="' +
                (msgTarget ? 'Message ' + esc(msgTarget) + '...' : 'Broadcast to server...') +
                '" style="flex:1;min-width:0;background:#1f2937;border:1px solid rgba(255,255,255,0.15);' +
                'border-radius:6px;padding:4px 8px;color:#e5e7eb;font-size:11px;">' +
                '<button type="button" data-act="sendmsg" style="flex-shrink:0;font-size:10px;font-weight:700;' +
                'padding:4px 8px;border-radius:6px;border:none;cursor:pointer;color:#fff;' +
                'background:' + (sendFlash ? '#16a34a' : '#2563eb') + ';">' +
                (sendFlash ? 'SENT' : 'SEND') + '</button></div>';
        }

        w.innerHTML = html;
        bindActions(w);
        positionGear(); // pill width may have changed - keep gear clear of it
    }

    // ---------- quick actions ----------

    function bindActions(w) {
        w.querySelectorAll('[data-act]').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.stopPropagation();
                var act = this.getAttribute('data-act');
                var name = this.getAttribute('data-name');

                if (act === 'sendmsg') {
                    var input = w.querySelector('#pw-msg-input');
                    var text = input && input.value.trim();
                    if (!text) return;
                    var cmd = msgTarget ? 'msg ' + msgTarget + ' ' + text : 'say ' + text;
                    sendCommand(cmd, function (ok) {
                        sendFlash = ok;
                        renderPill();
                        setTimeout(function () { sendFlash = false; renderPill(); }, 1500);
                    });
                    if (input) input.value = '';
                } else if (act === 'cleartarget') {
                    msgTarget = null;
                    renderPill();
                } else if (act === 'msg') {
                    msgTarget = name;
                    renderPill();
                    var inp = w.querySelector('#pw-msg-input');
                    if (inp) inp.focus();
                } else if (act === 'kick' || act === 'ban') {
                    // two-step confirm: first click arms, second executes
                    if (confirmBtn && confirmBtn.action === act && confirmBtn.name === name) {
                        sendCommand(act + ' ' + name, function () { poll(); });
                        confirmBtn = null;
                    } else {
                        confirmBtn = { action: act, name: name };
                        setTimeout(function () {
                            if (confirmBtn && confirmBtn.action === act && confirmBtn.name === name) {
                                confirmBtn = null;
                                renderPill();
                            }
                        }, 3000);
                    }
                    renderPill();
                }
            });
        });

        var input = w.querySelector('#pw-msg-input');
        if (input) {
            input.addEventListener('keydown', function (e) {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    var btn = w.querySelector('[data-act="sendmsg"]');
                    if (btn) btn.click();
                }
            });
        }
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
        msgTarget = null;
        confirmBtn = null;
    }

    // ---------- settings gear + modal ----------

    function positionGear() {
        if (!gearBtn) return;
        // When the pill shares the bottom-right corner, park the gear to its left
        if (settings.position === 'br' && settings.visible && pill && pill.isConnected) {
            var rect = pill.getBoundingClientRect();
            gearBtn.style.right = (window.innerWidth - rect.left + 8) + 'px';
        } else {
            gearBtn.style.right = '16px';
        }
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

    var TOGGLE_CSS =
        '.pw-toggle{position:relative;display:inline-block;width:44px;height:24px;flex-shrink:0;cursor:pointer;}' +
        '.pw-toggle input{display:none;}' +
        '.pw-track{position:absolute;inset:0;border-radius:999px;' +
        'background:linear-gradient(180deg,#3a4150,#2a2f3a);' +
        'box-shadow:inset 0 2px 4px rgba(0,0,0,0.6),0 1px 0 rgba(255,255,255,0.05);' +
        'border:1px solid rgba(255,255,255,0.1);transition:all .15s ease;}' +
        '.pw-knob{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;' +
        'background:linear-gradient(180deg,#f9fafb,#9ca3af);' +
        'box-shadow:0 2px 4px rgba(0,0,0,0.6),inset 0 1px 0 rgba(255,255,255,0.6);' +
        'transition:left .15s ease,transform .1s ease;}' +
        '.pw-toggle input:checked + .pw-track{background:linear-gradient(135deg,#3b82f6,#2563eb);' +
        'border-color:rgba(59,130,246,0.6);box-shadow:inset 0 1px 3px rgba(0,0,0,0.4),0 0 8px rgba(59,130,246,0.5);}' +
        '.pw-toggle input:checked + .pw-track .pw-knob{left:22px;}' +
        '.pw-toggle:active .pw-knob{transform:scale(0.85);}';

    function toggleHtml(id) {
        return '<label class="pw-toggle"><input type="checkbox" id="' + id + '">' +
            '<span class="pw-track"><span class="pw-knob"></span></span></label>';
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
            '<style>' + TOGGLE_CSS + '</style>' +
            '<div style="width:360px;max-width:92vw;max-height:85vh;overflow-y:auto;background:#111827;' +
            'border:1px solid rgba(255,255,255,0.12);' +
            'border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,0.6);color:#e5e7eb;font-size:13px;">' +

            '<div style="display:flex;align-items:center;padding:14px 18px;border-bottom:1px solid rgba(255,255,255,0.08);">' +
            '<span style="display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px;">' + GEAR_SVG +
            ' Widget Settings</span>' +
            '<button type="button" id="pw-close" style="margin-left:auto;background:none;border:none;' +
            'color:#9ca3af;font-size:18px;cursor:pointer;line-height:1;">&times;</button></div>' +

            '<div style="padding:6px 18px 14px;">' +
            '<div style="font-size:11px;font-weight:700;letter-spacing:1px;color:#9ca3af;padding:10px 0 2px;">PLAYERS WIDGET</div>' +

            settingRow('Show widget', toggleHtml('pw-visible')) +
            settingRow('Position', '<div style="display:flex;gap:4px;">' + posBtns + '</div>') +
            settingRow('Size', '<select id="pw-size" style="background:#1f2937;color:#e5e7eb;border:1px solid ' +
                'rgba(255,255,255,0.15);border-radius:6px;padding:4px 8px;">' +
                '<option value="normal">Normal</option><option value="compact">Compact</option></select>') +
            settingRow('Refresh interval', '<select id="pw-poll" style="background:#1f2937;color:#e5e7eb;' +
                'border:1px solid rgba(255,255,255,0.15);border-radius:6px;padding:4px 8px;">' +
                '<option value="5">5s</option><option value="10">10s</option><option value="15">15s</option>' +
                '<option value="30">30s</option><option value="60">60s</option></select>') +
            settingRow('Auto-expand player list', toggleHtml('pw-autoexpand')) +
            settingRow('Show skin heads', toggleHtml('pw-heads')) +
            settingRow('Show activity log', toggleHtml('pw-showlog')) +

            '<div style="padding-top:12px;color:#6b7280;font-size:11px;">Settings save instantly and are ' +
            'stored in this browser.</div>' +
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
        modal.querySelector('#pw-showlog').addEventListener('change', function () {
            settings.showLog = this.checked;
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
        modal.querySelector('#pw-showlog').checked = settings.showLog;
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

    // ---------- keyboard ----------

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') closeModal();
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
