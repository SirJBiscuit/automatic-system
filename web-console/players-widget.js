// Pterodactyl Panel - Widget Manager + Online Players Widget (v2)
// Injected into wrapper.blade.php by install-players-widget.sh
// Lives outside the React root so SPA re-renders never destroy it.
//
// Features: live player pill (n/max), expandable roster with play time,
// join/leave activity log with sounds, command list (server + per-player)
// run through the panel's own client API, confirm dialog for destructive
// commands, resizable, and a Widget Settings modal. Settings persist in
// localStorage.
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
        pollSec: 5,
        autoExpand: false,
        heads: true,
        showLog: true,
        notifySound: false,
        showChat: true,
        showServers: true,
        showSpark: true,
        showHistory: true,
        showCmds: true,
        showSchedRow: true,
        optVisible: true,
        optPosition: 'bl',
        milestones: true,
        resAlert: true,
        watchAlerts: true,
        soundTheme: 'chime',
        soundVol: 1,
        autoCompact: false,
        showTimeline: true,
        showIdle: true,
        autoTps: false,
        tab: 'players',      // players | activity | cmds | admin
        collapse: {},        // {sectionKey: true} collapsed sections
        width: 260
    };

    var POSITIONS = {
        tl: { top: '16px', right: 'auto', bottom: 'auto', left: '16px' },
        tr: { top: '16px', right: '16px', bottom: 'auto', left: 'auto' },
        bl: { top: 'auto', right: 'auto', bottom: '16px', left: '16px' },
        br: { top: 'auto', right: '16px', bottom: '16px', left: 'auto' }
    };

    // Server commands shown in the Quick command dropdown.
    // {text} is filled from the input bar.
    var SERVER_CMDS = [
        { label: 'Broadcast message (say)', cmd: 'say {text}', needs: 'text' },
        { label: 'List players', cmd: 'list' },
        { label: 'Save world', cmd: 'save-all' },
        { label: 'Set time: day', cmd: 'time set day' },
        { label: 'Set time: night', cmd: 'time set night' },
        { label: 'Clear weather', cmd: 'weather clear' },
        { label: 'Difficulty: peaceful', cmd: 'difficulty peaceful' },
        { label: 'Difficulty: normal', cmd: 'difficulty normal' },
        { label: 'Difficulty: hard', cmd: 'difficulty hard' },
        { label: 'Reload whitelist', cmd: 'whitelist reload' }
    ];

    // Player commands in the per-player "cmds" menu. {player} = row player,
    // {text} / {target} come from the input bar. confirm:true shows a dialog.
    var PLAYER_CMDS = [
        { label: 'Message', cmd: 'msg {player} {text}', needs: 'text' },
        { label: 'Copy name', action: 'copy' },
        { label: 'Gamemode: creative', cmd: 'gamemode creative {player}' },
        { label: 'Gamemode: survival', cmd: 'gamemode survival {player}' },
        { label: 'Gamemode: adventure', cmd: 'gamemode adventure {player}' },
        { label: 'Gamemode: spectator', cmd: 'gamemode spectator {player}' },
        { label: 'Teleport to player', cmd: 'tp {target} {player}', needs: 'target' },
        { label: 'Give op', cmd: 'op {player}', confirm: true },
        { label: 'Remove op', cmd: 'deop {player}', confirm: true },
        { label: 'Kick', cmd: 'kick {player}', confirm: true },
        { label: 'Ban', cmd: 'ban {player}', confirm: true },
        { label: 'Kill', cmd: 'kill {player}', confirm: true },
        { label: 'Clear inventory', cmd: 'clear {player}', confirm: true }
    ];

    var settings = loadSettings();
    var serverId = null;
    var pollTimer = null;
    var pill = null;
    var expanded = false;
    var lastData = null;
    var lastNames = [];
    var gearBtn = null;
    var modal = null;
    var openMenu = null;        // player name whose cmd menu is open
    var inputMode = null;       // {label, cmd, needs} when a command needs args
    var confirmState = null;    // {cmd, label} awaiting confirmation
    var sendFlash = null;       // 'ok' | 'fail' | null
    var chatLog = [];           // recent in-game chat lines
    var countHist = [];         // player-count samples for the sparkline
    var serverList = null;      // all servers on the panel
    var serverCounts = {};      // id -> last /players response
    var serversFetched = 0;
    var countsFetched = 0;
    var openCard = null;        // player name whose card is open
    var schedEditing = false;   // restart schedule editor open
    var quickOpen = false;      // quick-command grid open
    var playersSort = 'recent'; // recent | top
    var playersFilter = '';     // search text in the player history
    var unreadChat = 0;         // chat lines not yet viewed (activity tab badge)
    var tabFade = false;        // animate content on next render after tab switch
    var baseTitle = null;       // page title before we prepend the player count

    // ---------- optimization widget state ----------
    var optPill = null;
    var optExpanded = false;
    var optData = null;         // last resources response attributes
    var optTimer = null;
    var optConfirm = null;      // {label, run} inline confirm for destructive actions
    var optFlash = null;        // 'ok' | 'fail' | null
    var tpsResult = null;       // {text, ts} last captured TPS line
    var tpsPending = false;     // waiting for a tps output line
    var tpsHist = null;         // [{ts,v}] persisted TPS samples (lazy-loaded)
    var tpsAutoCount = 0;       // poll counter for auto-TPS (every 6th poll = ~60s)

    function tpsHistGet() {
        if (tpsHist === null) {
            try { tpsHist = JSON.parse(localStorage.getItem('pw_tps_' + serverId) || '[]') || []; }
            catch { tpsHist = []; }
        }
        return tpsHist;
    }

    function tpsHistPush(v) {
        tpsHistGet().push({ ts: Date.now(), v: v });
        if (tpsHist.length > 48) tpsHist = tpsHist.slice(-48);
        try { localStorage.setItem('pw_tps_' + serverId, JSON.stringify(tpsHist)); } catch { /* full */ }
    }
    var resStreak = 0;          // consecutive polls over the alert threshold
    var lastResAlert = 0;       // last resource alert timestamp (5min cooldown)
    var heatSel = null;         // pinned heatmap cell {r,c} (null = auto-show hottest)
    var heatMonth = null;       // 'YYYY-MM' for a single month, null = all-time aggregate
    var heatGridNow = null;     // grids backing the currently-rendered map (month-aware)
    var heatGridPly = null;
    var lastRenderedTab = null; // tab shown in last renderPill (scroll resets on switch)
    var autoHidden = false;     // auto-compact while the panel tab is unfocused
    var pillHover = false;      // mouse over pill (overrides autoHidden)
    var lastActMap = {};        // name -> last activity ts (join or chat), per render

    // ---- player tags (per-server, localStorage) ----
    var PLAYER_TAGS = {
        vip:   { label: 'VIP',   color: '#22c55e' },
        staff: { label: 'STAFF', color: '#3b82f6' },
        watch: { label: 'WATCH', color: '#f59e0b' },
        toxic: { label: 'TOXIC', color: '#ef4444' }
    };

    function getTags() {
        try { return JSON.parse(localStorage.getItem('pw_tags_' + serverId) || '{}') || {}; }
        catch { return {}; }
    }

    function setTag(name, tag) {
        var t = getTags();
        if (tag && PLAYER_TAGS[tag]) t[name] = tag; else delete t[name];
        try { localStorage.setItem('pw_tags_' + serverId, JSON.stringify(t)); } catch { /* full */ }
    }

    function tagBadge(name) {
        var t = PLAYER_TAGS[(getTags() || {})[name]];
        return t ? miniBadge(t.label, t.color, 'Tag: ' + t.label) : '';
    }

    function nameColor(n) {
        var h = 0;
        for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
        return 'hsl(' + (h % 360) + ',70%,55%)';
    }

    // ---- sound themes ----
    var SOUND_THEMES = {
        chime:  { j: [660, 880],        l: [440, 330],   type: 'sine' },
        arcade: { j: [523, 784, 1047],  l: [784, 523],   type: 'square' },
        soft:   { j: [523, 659],        l: [392, 330],   type: 'sine' },
        bell:   { j: [880, 1109],       l: [659, 494],   type: 'triangle' }
    };
    var cmdHistory = [];
    var histIdx = -1;
    var audioCtx = null;
    var consoleWs = null;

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
        if (sec >= 86400) {
            var d = Math.floor(sec / 86400);
            var rh = Math.floor((sec % 86400) / 3600);
            return rh ? d + 'd ' + rh + 'h' : d + 'd';
        }
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        return m ? h + 'h ' + m + 'm' : h + 'h';
    }

    function fmtAgo(ts) {
        return fmtDur(Math.max(0, Date.now() / 1000 - ts)) + ' ago';
    }

    function fmtClock(ts) {
        return new Date(ts * 1000).toLocaleTimeString();
    }

    function fmtDate(ts) {
        return new Date(ts * 1000).toLocaleString();
    }

    function agoColor(ts) {
        var sec = Math.max(0, Date.now() / 1000 - ts);
        if (sec < 3600) return '#22c55e';
        if (sec < 86400) return '#3b82f6';
        if (sec < 604800) return '#f59e0b';
        return '#6b7280';
    }

    function durColor(sec) {
        if (sec >= 14400) return '#a855f7';
        if (sec >= 7200) return '#22c55e';
        if (sec >= 1800) return '#3b82f6';
        return '#6b7280';
    }

    function miniBadge(text, color, title) {
        return '<span ' + (title ? 'title="' + esc(title) + '" ' : '') +
            'style="display:inline-block;background:' + color + '26;color:' + color +
            ';border-radius:3px;padding:0 4px;font-size:8px;font-weight:700;letter-spacing:0.3px;' +
            'flex-shrink:0;">' + esc(text) + '</span>';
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

    // ---------- sounds ----------

    function unlockAudio() {
        try {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
        } catch { /* audio unavailable */ }
    }
    document.addEventListener('pointerdown', unlockAudio);
    document.addEventListener('keydown', unlockAudio);

    function updCompact() {
        var c = !!(settings.autoCompact && (document.hidden || !document.hasFocus()));
        if (c !== autoHidden) { autoHidden = c; renderPill(); }
    }
    document.addEventListener('visibilitychange', updCompact);
    window.addEventListener('blur', updCompact);
    window.addEventListener('focus', updCompact);

    function tone(freq, dur, delay, type) {
        try {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            var osc = audioCtx.createOscillator();
            var gain = audioCtx.createGain();
            var th = SOUND_THEMES[settings.soundTheme] || SOUND_THEMES.chime;
            osc.type = type || th.type;
            osc.frequency.value = freq;
            var t = audioCtx.currentTime + (delay || 0);
            var vol = 0.12 * (settings.soundVol != null ? settings.soundVol : 1);
            gain.gain.setValueAtTime(vol, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
            osc.connect(gain).connect(audioCtx.destination);
            osc.start(t);
            osc.stop(t + dur);
        } catch { /* audio unavailable */ }
    }

    function soundJoin() {
        var j = (SOUND_THEMES[settings.soundTheme] || SOUND_THEMES.chime).j;
        j.forEach(function (f, i) { tone(f, 0.18, i * 0.12); });
    }
    function soundLeave() {
        var l = (SOUND_THEMES[settings.soundTheme] || SOUND_THEMES.chime).l;
        l.forEach(function (f, i) { tone(f, 0.18, i * 0.12); });
    }
    function soundWatch() { tone(880, 0.1); tone(1100, 0.1, 0.08); tone(1320, 0.18, 0.16); }

    function flashPill(color) {
        if (!pill) return;
        pill.style.boxShadow = '0 0 14px ' + (color || 'rgba(34,197,94,0.7)');
        setTimeout(function () { if (pill) pill.style.boxShadow = '0 4px 12px rgba(0,0,0,0.4)'; }, 1200);
    }

    // Instant join/leave detection via the panel's Wings console websocket —
    // the same stream the console page uses. Fires the moment the server
    // logs "X joined/left the game" instead of waiting for the next poll.
    function connectConsoleWs() {
        if (consoleWs) { try { consoleWs.close(); } catch { /* ignore */ } consoleWs = null; }
        fetch('/api/client/servers/' + serverId + '/websocket', {
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json' }
        }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
            if (!d || !d.data || !d.data.socket) return;
            var ws;
            try { ws = new WebSocket(d.data.socket); } catch { return; }
            consoleWs = ws;
            ws.onopen = function () {
                console.debug('[players-widget] console ws open, authenticating');
                ws.send(JSON.stringify({ event: 'auth', args: [d.data.token] }));
            };
            ws.onmessage = function (ev) {
                try {
                    var msg = JSON.parse(ev.data);
                    if (msg.event === 'auth success') {
                        console.debug('[players-widget] console ws authed');
                    } else if (msg.event === 'console output' && msg.args && msg.args[0]) {
                        var line = msg.args[0];
                        var join = /joined the game|logged in with entity id/i.test(line);
                        var leave = !join && /left the game|lost connection|disconnected/i.test(line);
                        if (join || leave) {
                            console.debug('[players-widget] ' + (join ? 'join' : 'leave') + ' detected: ' + line);
                            if (settings.notifySound) {
                                if (join) soundJoin(); else soundLeave();
                            }
                            flashPill();
                            poll();
                        } else {
                            // TPS result capture (triggered by the optimize widget)
                            if (tpsPending && /\bTPS\b|ticks per second/i.test(line)) {
                                tpsPending = false;
                                tpsResult = { text: line.replace(/\[[^\]]*\]\s*/g, '').trim(), ts: Date.now() };
                                var tm = tpsResult.text.match(/(\d+(?:\.\d+)?)/);
                                if (tm) tpsHistPush(parseFloat(tm[1]));
                                renderOpt();
                            }
                            // in-game chat: "<Name> message" (vanilla + most chat plugins)
                            var chat = line.match(/<([\w.-]+)>\s*(.+)/);
                            if (chat && settings.showChat) {
                                chatLog.push({ name: chat[1], text: chat[2], ts: Date.now() / 1000 });
                                if (chatLog.length > 30) chatLog.shift();
                                if (expanded && settings.tab === 'activity') renderPill();
                                else { unreadChat++; if (expanded) renderPill(); }
                            }
                        }
                    } else if (msg.event === 'token expiring' || msg.event === 'token expired') {
                        connectConsoleWs(); // refresh credentials
                    }
                } catch { /* malformed frame */ }
            };
            ws.onclose = function () {
                if (consoleWs === ws) {
                    consoleWs = null;
                    console.debug('[players-widget] console ws closed, reconnecting in 10s');
                    setTimeout(function () { if (serverId) connectConsoleWs(); }, 10000);
                }
            };
            ws.onerror = function () {
                console.debug('[players-widget] console ws error (falling back to polling)');
            };
        }).catch(function () { /* websocket unavailable - polling still works */ });
    }

    // ---------- console commands via the panel's own client API ----------

    function sendCommand(cmd, cb, sid) {
        var xsrf = (document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1];
        fetch('/api/client/servers/' + (sid || serverId) + '/command', {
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

    function runCommand(entry, argText) {
        // Build the final command from template + args
        var cmd = entry.cmd;
        if (entry.needs === 'text' || entry.needs === 'target') {
            if (!argText) {
                // switch the input bar into "provide arg" mode
                inputMode = { label: entry.label, cmd: entry.cmd, needs: entry.needs };
                renderPill();
                var inp = pill && pill.querySelector('#pw-msg-input');
                if (inp) inp.focus();
                return;
            }
            cmd = cmd.replace('{text}', argText).replace('{target}', argText);
        }
        if (entry.player) cmd = cmd.replace('{player}', entry.player);

        if (entry.confirm) {
            confirmState = { cmd: cmd, label: entry.label + (entry.player ? ' ' + entry.player : '') };
            renderPill();
            return;
        }
        execCmd(cmd);
    }

    function execCmd(cmd) {
        cmdHistory.push(cmd);
        if (cmdHistory.length > 20) cmdHistory.shift();
        histIdx = -1;
        sendCommand(cmd, function (ok) {
            sendFlash = ok ? 'ok' : 'fail';
            renderPill();
            setTimeout(function () { sendFlash = null; renderPill(); }, 1500);
            if (ok) poll();
        });
    }

    function sendPower(signal, cb, sid) {
        var xsrf = (document.cookie.match(/XSRF-TOKEN=([^;]+)/) || [])[1];
        fetch('/api/client/servers/' + (sid || serverId) + '/power', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'X-XSRF-TOKEN': xsrf ? decodeURIComponent(xsrf) : ''
            },
            body: JSON.stringify({ signal: signal })
        }).then(function (r) {
            if (cb) cb(r.ok || r.status === 204);
        }).catch(function () {
            if (cb) cb(false);
        });
    }

    // ---------- scheduled restart (client-side, fires while panel is open) ----------

    function schedKey() { return 'pw_restart_' + serverId; }

    var SCHED_DEFAULTS = {
        enabled: false,
        mode: 'daily',        // daily | interval
        time: '04:00',
        every: 6,             // hours, for interval mode
        warns: [5, 1],        // broadcast N minutes before
        skipOnline: false,    // skip restart while players are online
        anchor: 0,            // interval-mode anchor (ms)
        lastFired: 0,         // ms timestamp of the restart we last fired
        firedWarns: {},       // {restartTs: [mins already broadcast]}
        tz: 'America/New_York' // timezone for daily mode (default EST)
    };

    var SCHED_TZ = [
        ['America/New_York', 'EST'],
        ['America/Chicago', 'CST'],
        ['America/Denver', 'MST'],
        ['America/Los_Angeles', 'PST'],
        ['UTC', 'UTC'],
        ['Europe/London', 'GMT'],
        ['Europe/Berlin', 'CET'],
        ['Australia/Sydney', 'AEST']
    ];

    // Minutes+seconds since midnight in the schedule's timezone
    function tzNow(tz) {
        try {
            var parts = new Intl.DateTimeFormat('en-US', {
                timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
            }).formatToParts(new Date());
            var p = {};
            parts.forEach(function (x) { p[x.type] = x.value; });
            var h = parseInt(p.hour, 10) % 24;
            return h * 3600 + parseInt(p.minute, 10) * 60 + parseInt(p.second, 10);
        } catch {
            var d = new Date();
            return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
        }
    }

    function loadSched() {
        try {
            return Object.assign({}, SCHED_DEFAULTS, JSON.parse(localStorage.getItem(schedKey()) || '{}'));
        } catch {
            return Object.assign({}, SCHED_DEFAULTS);
        }
    }

    function saveSched(s) {
        localStorage.setItem(schedKey(), JSON.stringify(s));
    }

    // Next scheduled restart as a ms timestamp (always in the future)
    function nextRestartTs(s) {
        var now = Date.now();
        if (s.mode === 'interval') {
            var everyMs = Math.max(1, s.every) * 3600000;
            var anchor = s.anchor || now;
            var k = Math.max(1, Math.ceil((now - anchor) / everyMs));
            return anchor + k * everyMs;
        }
        // daily: next occurrence of HH:MM in the configured timezone
        var parts = (s.time || '04:00').split(':');
        var target = parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60;
        var delta = target - tzNow(s.tz);
        if (delta <= -60) delta += 86400; // already passed today - schedule tomorrow
        // snap to the minute boundary - the returned timestamp is used as a
        // stable dedupe key for warnings/fires and must not drift between calls
        return Math.round((now + Math.max(delta, 0) * 1000) / 60000) * 60000;
    }

    function checkSchedule() {
        var s = loadSched();
        if (!s.enabled) return;
        var now = Date.now();
        var next = nextRestartTs(s);

        // warning broadcasts
        var pending = s.firedWarns[String(next)] || [];
        for (var i = 0; i < s.warns.length; i++) {
            var m = s.warns[i];
            if (now >= next - m * 60000 && pending.indexOf(m) === -1) {
                pending.push(m);
                s.firedWarns = {};
                s.firedWarns[String(next)] = pending;
                saveSched(s);
                execCmd('say Server restarting in ' + m + ' minute' + (m === 1 ? '' : 's') + '!');
            }
        }

        if (now < next || s.lastFired === next) return;
        if (now - s.lastFired < 60000) return; // hard guard: never fire twice in a minute
        s.lastFired = next;
        if (s.mode === 'interval') s.anchor = next; // next cycle counts from this restart
        saveSched(s);
        if (s.skipOnline && lastData && lastData.status === 'online' && lastData.online > 0) {
            execCmd('say Scheduled restart skipped - players are online');
            return;
        }
        sendPower('restart', function (ok) {
            if (!ok) execCmd('say Scheduled restart failed - check panel');
        });
    }

    // ---------- per-player notes (localStorage) ----------

    function getNote(name) {
        try {
            var notes = JSON.parse(localStorage.getItem('pw_notes') || '{}');
            return notes[serverId + ':' + name] || '';
        } catch {
            return '';
        }
    }

    function setNote(name, text) {
        var notes;
        try { notes = JSON.parse(localStorage.getItem('pw_notes') || '{}'); } catch { notes = {}; }
        notes[serverId + ':' + name] = text;
        localStorage.setItem('pw_notes', JSON.stringify(notes));
    }

    // ---------- multi-server overview ----------

    function fetchServers() {
        if (serversFetched && Date.now() - serversFetched < 60000) return;
        serversFetched = Date.now();
        fetch('/api/client', { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (!d || !d.data) return;
                serverList = d.data.map(function (s) {
                    var lim = s.attributes.limits || {};
                    return { id: s.attributes.identifier, name: s.attributes.name, memMb: lim.memory };
                });
                refreshServerCounts();
            })
            .catch(function () { /* panel API unavailable */ });
    }

    function refreshServerCounts() {
        if (!serverList || Date.now() - countsFetched < 30000) return;
        countsFetched = Date.now();
        serverList.forEach(function (srv) {
            if (srv.id === serverId) return; // current server polled separately
            fetch(API_BASE + '/players/' + srv.id)
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (d) {
                    if (d) { serverCounts[srv.id] = d; if (expanded) renderPill(); }
                })
                .catch(function () { /* skip */ });
        });
    }

    // ---------- sparkline ----------

    function recordCount(online) {
        var last = countHist[countHist.length - 1];
        if (last && Date.now() - last.t < 4000) return;
        countHist.push({ t: Date.now(), v: online });
        if (countHist.length > 120) countHist.shift();
        try { localStorage.setItem('pw_hist_' + serverId, JSON.stringify(countHist.slice(-120))); } catch { /* full */ }
    }

    function loadCountHist() {
        try {
            countHist = JSON.parse(localStorage.getItem('pw_hist_' + serverId) || '[]');
        } catch {
            countHist = [];
        }
    }

    function sparklineSvg() {
        if (countHist.length < 2) return '';
        var max = Math.max.apply(null, countHist.map(function (p) { return p.v; }).concat([1]));
        var n = countHist.length;
        var pts = countHist.map(function (p, i) {
            return (i / (n - 1) * 100).toFixed(1) + ',' + (24 - (p.v / max) * 20).toFixed(1);
        }).join(' ');
        return '<svg viewBox="0 0 100 26" preserveAspectRatio="none" ' +
            'style="width:100%;height:26px;display:block;" title="Player count, last ' + n + ' samples">' +
            '<polyline points="0,26 ' + pts + ' 100,26" fill="rgba(59,130,246,0.15)" stroke="none"/>' +
            '<polyline points="' + pts + '" fill="none" stroke="#3b82f6" stroke-width="1.5"/></svg>';
    }

    // ---------- players pill ----------

    function applyPillStyle() {
        var p = POSITIONS[settings.position] || POSITIONS.br;
        var compact = settings.size === 'compact' || isMobile();
        pill.style.cssText = [
            'position:fixed', 'z-index:9999',
            'top:' + p.top, 'right:' + p.right, 'bottom:' + p.bottom, 'left:' + p.left,
            'font-size:' + (compact ? '12px' : '13px'),
            'width:' + (isMobile() ? 'min(72vw, ' + settings.width + 'px)' : settings.width + 'px'),
            'min-width:' + (compact ? '120px' : '180px'), 'max-width:92vw',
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
            if (e.target.closest('button, input, select, label, .pw-no-toggle')) return;
            expanded = !expanded;
            if (expanded) poll();
            renderPill();
        });
        pill.addEventListener('mouseenter', function () {
            if (!pillHover && autoHidden) { pillHover = true; renderPill(); }
            pillHover = true;
        });
        pill.addEventListener('mouseleave', function () {
            pillHover = false;
            if (autoHidden) renderPill();
        });
        pill.addEventListener('mouseover', function (e) {
            var cell = e.target.closest('[data-act="heatcell"]');
            var det = pill.querySelector('#pw-hmdetail');
            if (!cell || !det || !heatGridNow) return;
            var r = +cell.getAttribute('data-r'), c = +cell.getAttribute('data-c');
            var days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
            var secs = heatGridNow[r][c] || 0;
            var ply = heatGridPly ? heatGridPly[r][c] : null;
            det.innerHTML = '<span style="color:#e5e7eb;font-weight:600;">' + days[r] + ' ' + c +
                ':00–' + (c + 1) + ':00</span> \u00B7 <span style="color:#93c5fd;">' + fmtDur(secs) +
                '</span> played' + (ply && ply.length ? ' \u00B7 <span style="color:#a78bfa;">' + ply.length +
                '</span> ' + (ply.length === 1 ? 'player' : 'players') : '');
            var nm = pill.querySelector('#pw-hmnames');
            if (nm) nm.textContent = ply && ply.length ?
                ply.slice(0, 8).join(', ') + (ply.length > 8 ? ' +' + (ply.length - 8) + ' more' : '') : '';
        });
        document.body.appendChild(pill);
        initResize();
        return pill;
    }

    function initResize() {
        // Drag handle injected in renderPill's header
        pill.addEventListener('pointerdown', function (e) {
            if (!e.target.closest('.pw-resize')) return;
            e.preventDefault();
            e.stopPropagation();
            var startX = e.clientX;
            var startW = pill.offsetWidth;
            var rightSide = settings.position === 'br' || settings.position === 'tr';
            function move(ev) {
                var dx = ev.clientX - startX;
                settings.width = Math.max(180, Math.min(460, rightSide ? startW - dx : startW + dx));
                pill.style.width = settings.width + 'px';
                positionGear();
            }
            function up() {
                document.removeEventListener('pointermove', move);
                document.removeEventListener('pointerup', up);
                saveSettings();
            }
            document.addEventListener('pointermove', move);
            document.addEventListener('pointerup', up);
        });
    }

    function playerRow(detail) {
        var safe = esc(detail.name);
        var time = detail.seconds != null ? fmtDur(detail.seconds) : '';
        var menuOpen = openMenu === detail.name;
        var cardOpen = openCard === detail.name;
        var isWatch = getTags()[detail.name] === 'watch';
        var idleSec = settings.showIdle && lastActMap[detail.name]
            ? Math.max(0, Date.now() / 1000 - lastActMap[detail.name]) : 0;

        var html = '<div style="display:flex;align-items:center;gap:7px;padding:4px 10px;" class="pw-no-toggle">' +
            (settings.heads
                ? '<img src="https://minotar.net/helm/' + encodeURIComponent(safe) + '/20.png" ' +
                  'width="20" height="20" alt="" style="border-radius:4px;flex-shrink:0;" ' +
                  'onerror="this.style.display=\'none\'">'
                : '') +
            '<span data-act="card" data-name="' + safe + '" title="Player card (shift+click = quick msg)" ' +
            'style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;' +
            (cardOpen ? 'color:#93c5fd;' : '') + '">' + safe + '</span>' + tagBadge(detail.name) +
            '<span style="margin-left:auto;display:flex;gap:4px;align-items:center;flex-shrink:0;">' +
            (idleSec > 600 ? miniBadge('IDLE ' + fmtDur(idleSec), '#6b7280',
                'No join/chat activity for ' + fmtDur(idleSec)) : '') +
            (time ? miniBadge('SES ' + time, durColor(detail.seconds),
                'Session time - online for ' + time) : '') + '</span>' +
            '<button type="button" data-act="watch" data-name="' + safe + '" title="' +
            (isWatch ? 'Unwatch - stop join alerts' : 'Watch - alert me when they join') + '" style="' +
            'flex-shrink:0;background:none;border:none;cursor:pointer;font-size:12px;padding:0 2px;' +
            'color:' + (isWatch ? '#f59e0b' : '#4b5563') + ';">' + (isWatch ? '★' : '☆') + '</button>' +
            '<button type="button" data-act="menu" data-name="' + safe + '" title="Commands" style="' +
            'flex-shrink:0;font-size:9px;font-weight:700;padding:2px 6px;border-radius:5px;' +
            'border:1px solid rgba(255,255,255,0.15);cursor:pointer;color:#93c5fd;' +
            'background:' + (menuOpen ? '#1d4ed8' : 'rgba(255,255,255,0.06)') + ';">CMDS</button></div>';

        if (menuOpen) {
            html += '<div style="margin:0 10px 4px 10px;background:#0b1220;border:1px solid ' +
                'rgba(255,255,255,0.1);border-radius:6px;overflow:hidden;">';
            for (var i = 0; i < PLAYER_CMDS.length; i++) {
                var c = PLAYER_CMDS[i];
                html += '<button type="button" data-act="pcmd" data-idx="' + i + '" data-name="' + safe +
                    '" style="display:block;width:100%;text-align:left;padding:5px 9px;font-size:11px;' +
                    'background:none;border:none;border-bottom:1px solid rgba(255,255,255,0.05);' +
                    'color:' + (c.confirm ? '#fca5a5' : '#d1d5db') + ';cursor:pointer;">' +
                    esc(c.label) + '</button>';
            }
            html += '</div>';
        }

        if (cardOpen) html += playerCard(detail.name);
        return html;
    }

    function playerCard(name) {
        var safe = esc(name);
        var d = lastData || {};
        var st = (d.stats && d.stats[name]) || {};
        var joined = (d.player_details || []).filter(function (p) { return p.name === name; })[0];
        var stat = function (label, val) {
            return '<div style="display:flex;justify-content:space-between;font-size:10px;padding:2px 0;">' +
                '<span style="color:#6b7280;">' + label + '</span><span style="color:#d1d5db;">' + val + '</span></div>';
        };
        return '<div class="pw-no-toggle" style="margin:2px 10px 6px;padding:8px 10px;background:#0b1220;' +
            'border:1px solid rgba(255,255,255,0.1);border-radius:8px;">' +
            '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">' +
            '<img src="https://minotar.net/helm/' + encodeURIComponent(safe) + '/32.png" width="32" height="32" ' +
            'alt="" style="border-radius:6px;" onerror="this.style.display=\'none\'">' +
            '<div style="flex:1;min-width:0;"><div data-act="card" data-name="' + safe + '" ' +
            'title="Close card" style="font-weight:700;font-size:12px;color:#e5e7eb;cursor:pointer;">' +
            safe + '</div>' +
            '<div style="font-size:10px;">' + (joined
                ? '<span style="color:#22c55e;">\u25CF ONLINE' +
                  (joined.seconds != null ? ' \u00B7 ' + fmtDur(joined.seconds) + ' session' : '') + '</span>'
                : '<span style="color:#6b7280;">\u25CF OFFLINE' +
                  (st.last_seen ? ' \u00B7 seen ' + fmtAgo(st.last_seen) : '') + '</span>') +
            '</div></div>' +
            '<button type="button" data-act="card" data-name="' + safe + '" title="Close card" ' +
            'style="flex-shrink:0;background:none;border:none;color:#6b7280;cursor:pointer;' +
            'font-size:13px;padding:2px 4px;line-height:1;">&times;</button></div>' +
            stat('Joins', st.joins != null ? st.joins : '—') +
            stat('Total playtime', st.total_seconds != null ? fmtDur(st.total_seconds) : '—') +
            stat('Avg session', st.joins && st.total_seconds ? fmtDur(st.total_seconds / st.joins) : '—') +
            stat('Playtime today', st.today_seconds != null ? fmtDur(st.today_seconds) : '—') +
            stat('First seen', st.first_seen ? fmtAgo(st.first_seen) : '—') +
            stat('Played together', st.last_together ? fmtAgo(st.last_together) : '—') +
            (d.uuids && d.uuids[name]
                ? '<div style="font-size:8px;color:#4b5563;padding-top:3px;font-family:monospace;' +
                  'overflow:hidden;text-overflow:ellipsis;" title="' + esc(d.uuids[name]) + '">' +
                  esc(d.uuids[name]) + '</div>'
                : '') +
            sessionHistory(name) +
            '<div style="font-size:9px;color:#6b7280;margin:6px 0 2px;letter-spacing:0.5px;">TAG</div>' +
            '<div style="display:flex;gap:3px;flex-wrap:wrap;margin-bottom:4px;">' +
            Object.keys(PLAYER_TAGS).map(function (k) {
                var t = PLAYER_TAGS[k];
                var on = getTags()[name] === k;
                return '<button type="button" data-act="tag" data-tag="' + k + '" data-name="' + safe +
                    '" style="font-size:8px;font-weight:700;padding:1px 6px;border-radius:4px;cursor:pointer;' +
                    'letter-spacing:0.3px;border:1px solid ' + t.color + ';' +
                    'background:' + (on ? t.color : t.color + '22') + ';' +
                    'color:' + (on ? '#0b1220' : t.color) + ';">' + t.label + '</button>';
            }).join('') +
            '<button type="button" data-act="tag" data-tag="" data-name="' + safe + '" ' +
            'title="Clear tag" style="font-size:8px;padding:1px 5px;border-radius:4px;cursor:pointer;' +
            'border:1px solid rgba(255,255,255,0.15);background:none;color:#6b7280;">×</button></div>' +
            '<button type="button" data-act="report" data-name="' + safe + '" title="Copy player report" ' +
            'style="width:100%;font-size:8px;font-weight:700;padding:3px;border-radius:4px;cursor:pointer;' +
            'border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.05);color:#9ca3af;' +
            'margin-bottom:2px;">COPY REPORT</button>' +
            '<div style="font-size:9px;color:#6b7280;margin:6px 0 2px;letter-spacing:0.5px;">NOTES</div>' +
            '<textarea data-note="' + safe + '" rows="2" placeholder="Private admin notes..." ' +
            'style="width:100%;box-sizing:border-box;background:#1f2937;color:#e5e7eb;font-size:11px;' +
            'border:1px solid rgba(255,255,255,0.15);border-radius:6px;padding:5px 7px;resize:vertical;">' +
            esc(getNote(name)) + '</textarea></div>';
    }

    function buildReport(name) {
        var d = lastData || {};
        var st = (d.stats && d.stats[name]) || {};
        var joined = (d.player_details || []).filter(function (p) { return p.name === name; })[0];
        var tag = (PLAYER_TAGS[getTags()[name]] || {}).label || 'none';
        var lines = [
            '=== PLAYER REPORT: ' + name + ' ===',
            'Status:        ' + (joined ? 'ONLINE (session ' + fmtDur(joined.seconds) + ')' : 'OFFLINE'),
            'Tag:           ' + tag,
            'UUID:          ' + (d.uuids && d.uuids[name] ? d.uuids[name] : 'n/a'),
            'Joins:         ' + (st.joins != null ? st.joins : 'n/a'),
            'Total playtime:' + ' ' + (st.total_seconds != null ? fmtDur(st.total_seconds) : 'n/a'),
            'Avg session:   ' + (st.joins && st.total_seconds ? fmtDur(st.total_seconds / st.joins) : 'n/a'),
            'Today:         ' + (st.today_seconds != null ? fmtDur(st.today_seconds) : 'n/a'),
            'First seen:    ' + (st.first_seen ? fmtDate(st.first_seen) : 'n/a'),
            'Last seen:     ' + (st.last_seen ? fmtDate(st.last_seen) : 'n/a'),
            'Played w/others:' + ' ' + (st.last_together ? fmtDate(st.last_together) : 'n/a')
        ];
        var sess = [];
        (d.log || []).slice().reverse().forEach(function (ev) {
            if (ev.name !== name || sess.length >= 5) return;
            sess.push('  ' + fmtDate(ev.ts) + '  ' + (ev.event === 'join' ? 'JOIN' :
                'LEFT (session ' + fmtDur(ev.session_seconds) + ')'));
        });
        if (sess.length) lines.push('Recent sessions:', sess.join('\n'));
        var note = getNote(name);
        if (note) lines.push('Admin notes:   ' + note);
        return lines.join('\n');
    }

    function sessionHistory(name) {
        var d = lastData || {};
        var lines = [];
        var log = (d.log || []).slice().reverse();
        for (var i = 0; i < log.length && lines.length < 3; i++) {
            var ev = log[i];
            if (ev.name !== name) continue;
            if (ev.event === 'leave') {
                lines.push(fmtDur(ev.session_seconds) + ' session, ended ' + fmtAgo(ev.ts));
            } else {
                lines.push('joined ' + fmtAgo(ev.ts));
            }
        }
        if (!lines.length) return '';
        var html = '<div style="font-size:9px;color:#6b7280;margin:6px 0 2px;letter-spacing:0.5px;">' +
            'RECENT SESSIONS</div>';
        for (var j = 0; j < lines.length; j++) {
            html += '<div style="font-size:10px;color:#9ca3af;padding:1px 0;">' + esc(lines[j]) + '</div>';
        }
        return html;
    }

    function logRow(ev, onlineNames) {
        var join = ev.event === 'join';
        var isOn = onlineNames && onlineNames.indexOf(ev.name) !== -1;
        var dot = '<span style="width:6px;height:6px;border-radius:50%;flex-shrink:0;display:inline-block;' +
            'background:' + (isOn ? '#22c55e;box-shadow:0 0 4px #22c55e;' : '#4b5563') + ';" ' +
            'title="' + (isOn ? 'Online now' : 'Offline') + '"></span>';
        var badge = join
            ? '<span style="display:inline-block;min-width:26px;text-align:center;background:rgba(34,197,94,0.15);' +
              'color:#22c55e;border-radius:3px;padding:0 3px;font-size:8px;font-weight:700;letter-spacing:0.5px;">JOIN</span>'
            : '<span style="display:inline-block;min-width:26px;text-align:center;background:rgba(239,68,68,0.15);' +
              'color:#ef4444;border-radius:3px;padding:0 3px;font-size:8px;font-weight:700;letter-spacing:0.5px;">LEFT</span>';
        var extra = (!join && ev.session_seconds)
            ? miniBadge(fmtDur(ev.session_seconds), durColor(ev.session_seconds),
                'Session length ' + fmtDur(ev.session_seconds))
            : '';
        return '<div style="display:flex;align-items:center;gap:5px;padding:2px 10px;font-size:10px;' +
            'color:#9ca3af;line-height:1.5;" title="' + fmtDate(ev.ts) + '">' + dot + badge +
            '<span style="color:#e5e7eb;font-weight:500;overflow:hidden;text-overflow:ellipsis;' +
            'white-space:nowrap;">' + esc(ev.name) + '</span>' + extra +
            '<span style="margin-left:auto;color:' + agoColor(ev.ts) + ';flex-shrink:0;">' +
            fmtAgo(ev.ts) + '</span></div>';
    }

    function uiBusy() {
        // An input inside a widget has focus - don't wipe it with a re-render
        var el = document.activeElement;
        if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return false;
        return !!((pill && pill.contains(el)) || (optPill && optPill.contains(el)));
    }

    function sectHead(key, title, count, rightHtml) {
        var collapsed = settings.collapse[key];
        return '<div data-act="sect" data-sect="' + key + '" style="display:flex;align-items:center;' +
            'gap:6px;padding:5px 10px;cursor:pointer;border-top:1px solid rgba(255,255,255,0.08);">' +
            '<span style="font-size:9px;font-weight:700;letter-spacing:1px;color:#6b7280;">' + title +
            (count != null ? ' <span style="color:#3b82f6;">' + count + '</span>' : '') + '</span>' +
            (rightHtml || '') +
            '<span style="margin-left:auto;color:#4b5563;font-size:9px;transition:transform .2s ease;' +
            'transform:rotate(' + (collapsed ? '-90deg' : '0deg') + ');">\u25BE</span></div>';
    }

    function sectBody(key, inner) {
        var collapsed = settings.collapse[key];
        return '<div class="pw-sect-body" style="max-height:' + (collapsed ? '0' : '900px') + ';' +
            'opacity:' + (collapsed ? '0' : '1') + ';">' + (collapsed ? '' : inner) + '</div>';
    }

    function statsStrip(d, online) {
        var st = (d && d.stats) || {};
        var names = Object.keys(st);
        var peak = 0;
        for (var i = 0; i < countHist.length; i++) { if (countHist[i].v > peak) peak = countHist[i].v; }
        var t0 = new Date(); t0.setHours(0, 0, 0, 0);
        var todaySec = t0.getTime() / 1000;
        var uniqueToday = names.filter(function (n) { return (st[n].last_seen || 0) >= todaySec; }).length;
        var cell = function (label, val, color) {
            return '<div style="flex:1;text-align:center;background:rgba(255,255,255,0.04);' +
                'border-radius:6px;padding:4px 2px;">' +
                '<div style="font-size:12px;font-weight:700;color:' + (color || '#e5e7eb') + ';">' + val + '</div>' +
                '<div style="font-size:8px;color:#6b7280;letter-spacing:0.5px;">' + label + '</div></div>';
        };
        return '<div class="pw-no-toggle" style="display:flex;gap:5px;padding:6px 10px;">' +
            cell('ONLINE', online ? d.online : 0, '#22c55e') +
            cell('PEAK', peak, '#60a5fa') +
            cell('TODAY', uniqueToday, '#f59e0b') +
            cell('ALL-TIME', names.length, '#a78bfa') +
            cell('PING', d.ping_ms != null ? d.ping_ms + 'ms' : '--', '#34d399') + '</div>';
    }

    function renderPill(force) {
        if (!serverId || (!force && uiBusy())) return;
        var w = ensurePill();
        applyPillStyle();

        var d = lastData;
        var online = d && d.status === 'online';
        var notMc = d && d.is_mc === false;
        var pad = (settings.size === 'compact' || isMobile()) ? '6px 10px' : '9px 12px';

        var html = '<div style="display:flex;align-items:center;gap:8px;padding:' + pad + ';">' +
            '<span class="pw-resize" title="Drag to resize" style="cursor:ew-resize;color:#4b5563;' +
            'font-size:10px;flex-shrink:0;margin-right:-4px;">\u2922</span>' +
            '<span style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:' +
            (online ? '#22c55e;box-shadow:0 0 6px #22c55e;' : '#6b7280;') + '"></span>' +
            '<span style="font-weight:600;letter-spacing:0.5px;">PLAYERS</span>' +
            '<button type="button" data-act="refresh" title="Refresh" style="background:none;border:none;' +
            'color:#9ca3af;cursor:pointer;font-size:13px;padding:0;line-height:1;">\u21BB</button>' +
            '<span style="margin-left:auto;font-weight:700;">' +
            (online ? d.online + ' / ' + d.max : (notMc ? 'N/A' : '--')) + '</span>' +
            '<span style="color:#9ca3af;font-size:10px;transition:transform .2s ease;display:inline-block;' +
            'transform:rotate(' + (expanded ? '180deg' : '0deg') + ');">\u25BC</span></div>';

        if (expanded && !(autoHidden && !pillHover)) {
            // Confirm dialog - visible on every tab
            if (confirmState) {
                html += '<div class="pw-no-toggle pw-fadein" style="margin:6px 10px 0;padding:8px 10px;' +
                    'background:rgba(220,38,38,0.12);border:1px solid rgba(239,68,68,0.4);' +
                    'border-radius:8px;font-size:11px;">' +
                    '<div style="margin-bottom:6px;color:#fca5a5;">Run <b>' + esc(confirmState.cmd) +
                    '</b>' + (confirmState.label ? ' (' + esc(confirmState.label) + ')' : '') + '?</div>' +
                    '<div style="display:flex;gap:6px;">' +
                    '<button type="button" data-act="confirm-no" style="flex:1;padding:4px;border-radius:5px;' +
                    'border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#d1d5db;' +
                    'cursor:pointer;font-size:11px;">Cancel</button>' +
                    '<button type="button" data-act="confirm-yes" style="flex:1;padding:4px;border-radius:5px;' +
                    'border:none;background:#dc2626;color:#fff;cursor:pointer;font-size:11px;' +
                    'font-weight:700;">Confirm</button></div></div>';
            }

            // Tab bar
            var tabs = [['players', 'PLAYERS'], ['activity', 'ACTIVITY'], ['cmds', 'CMDS'], ['admin', 'ADMIN']];
            html += '<div class="pw-no-toggle" style="display:flex;border-top:1px solid rgba(255,255,255,0.08);' +
                'margin-top:2px;">' + tabs.map(function (t) {
                    var on = settings.tab === t[0];
                    var badge = (t[0] === 'activity' && unreadChat)
                        ? '<span style="background:#ef4444;color:#fff;border-radius:6px;padding:0 4px;' +
                          'font-size:8px;margin-left:3px;">' + unreadChat + '</span>' : '';
                    return '<button type="button" data-act="tab" data-tab="' + t[0] + '" style="flex:1;' +
                        'background:' + (on ? 'rgba(37,99,235,0.18)' : 'none') + ';border:none;' +
                        'border-bottom:2px solid ' + (on ? '#3b82f6' : 'transparent') + ';' +
                        'color:' + (on ? '#93c5fd' : '#6b7280') + ';padding:6px 2px;font-size:9px;' +
                        'font-weight:700;letter-spacing:0.5px;cursor:pointer;transition:all .15s ease;">' +
                        t[1] + badge + '</button>';
                }).join('') + '</div>';

            // Single scroll container for the whole tab
            html += '<div class="pw-scroll' + (tabFade ? ' pw-fadein' : '') + '" style="max-height:' +
                (isMobile() ? '52vh' : '60vh') + ';overflow-y:auto;overflow-x:hidden;">';
            tabFade = false;

            var mcTab = settings.tab === 'players' || settings.tab === 'activity';
            if (notMc && mcTab) {
                html += '<div style="padding:10px 12px;color:#9ca3af;font-size:11px;">' +
                    'Player tracking unavailable - not detected as a Minecraft server</div>';
            } else if (settings.tab === 'players') {

                if (online && d.motd) {
                    html += '<div style="padding:4px 12px 2px;color:#6b7280;font-size:10px;' +
                        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' +
                        esc(d.motd) + '">' + esc(d.motd) +
                        (d.version ? ' \u00B7 ' + esc(d.version) : '') + '</div>';
                }

                if (d && d.stats) html += statsStrip(d, online);

                var spark = settings.showSpark ? sparklineSvg() : '';
                if (spark) {
                    html += '<div class="pw-no-toggle" style="padding:0 10px 4px;opacity:0.9;">' + spark + '</div>';
                }

                // Last-activity map for idle badges: last join or chat per player
                lastActMap = {};
                if (d && d.log) {
                    for (var la = 0; la < d.log.length; la++) {
                        var lev = d.log[la];
                        if (lev.ts && (!lastActMap[lev.name] || lev.ts > lastActMap[lev.name])) {
                            lastActMap[lev.name] = lev.ts;
                        }
                    }
                }
                for (var lc = 0; lc < chatLog.length; lc++) {
                    var cm = chatLog[lc];
                    if (!lastActMap[cm.name] || cm.ts > lastActMap[cm.name]) lastActMap[cm.name] = cm.ts;
                }
                (d && d.player_details ? d.player_details : []).forEach(function (p) {
                    if (p.seconds != null) {
                        var jt = Date.now() / 1000 - p.seconds;
                        if (!lastActMap[p.name] || jt > lastActMap[p.name]) lastActMap[p.name] = jt;
                    }
                });

                // CURRENT roster
                var rosterInner = '';
                if (online) {
                    var details = d.player_details || [];
                    if (details.length) {
                        var rows = '';
                        for (var i = 0; i < details.length; i++) rows += playerRow(details[i]);
                        if (d.names_limited) {
                            rows += '<div style="padding:4px 12px;color:#9ca3af;font-size:11px;">+ more (names hidden by server)</div>';
                        }
                        rosterInner = details.length > 5
                            ? '<div style="position:relative;">' +
                              '<div class="pw-scroll pw-roster" style="max-height:142px;overflow-y:auto;">' +
                              rows + '</div>' +
                              '<div class="pw-rosterfade" style="position:absolute;bottom:0;left:0;right:0;' +
                              'height:20px;pointer-events:none;display:flex;align-items:flex-end;' +
                              'justify-content:center;background:linear-gradient(transparent,rgba(17,24,39,0.95));">' +
                              '<span class="pw-chev" style="font-size:9px;color:#93c5fd;line-height:14px;">\u25BC</span>' +
                              '</div></div>'
                            : rows;
                    } else {
                        rosterInner += '<div style="padding:6px 12px;color:#9ca3af;">' +
                            (d.online > 0 ? d.online + ' online (names hidden by server)' : 'No players online') +
                            '</div>';
                    }
                } else {
                    rosterInner += '<div style="padding:8px 12px;color:#9ca3af;font-size:11px;">' +
                        'Server offline or not reachable</div>';
                }
                var copyBtn = (online && (d.players || []).length)
                    ? '<button type="button" data-act="copynames" title="Copy player list" style="' +
                      'font-size:8px;padding:0 5px;border-radius:3px;cursor:pointer;' +
                      'border:1px solid rgba(255,255,255,0.15);background:none;color:#9ca3af;">COPY</button>'
                    : '';
                html += sectHead('cur', 'CURRENT', online ? d.online : 0, copyBtn) + sectBody('cur', rosterInner);

                // Full player history
                var allNames = (d && d.stats && settings.showHistory ? Object.keys(d.stats) : []);
                if (playersFilter) {
                    var flt = playersFilter.toLowerCase();
                    allNames = allNames.filter(function (n) { return n.toLowerCase().indexOf(flt) !== -1; });
                }
                allNames.sort(playersSort === 'top'
                    ? function (a, b) { return (d.stats[b].total_seconds || 0) - (d.stats[a].total_seconds || 0); }
                    : function (a, b) { return (d.stats[b].last_seen || 0) - (d.stats[a].last_seen || 0); });
                var histInner = '';
                if (allNames.length) {
                    var chip = function (mode, label) {
                        var on = playersSort === mode;
                        return '<button type="button" data-act="psort" data-mode="' + mode + '" style="' +
                            'font-size:8px;padding:0 5px;border-radius:3px;cursor:pointer;border:1px solid ' +
                            (on ? '#2563eb;background:#2563eb;color:#fff;' : 'rgba(255,255,255,0.15);background:none;color:#9ca3af;') +
                            '">' + label + '</button>';
                    };
                    histInner += '<div style="display:flex;align-items:center;gap:5px;padding:2px 10px 4px;">' +
                        '<span style="display:flex;gap:3px;">' + chip('recent', 'RECENT') + chip('top', 'TOP') + '</span>' +
                        (Object.keys(d.stats).length > 8
                            ? '<input id="pw-pfilter" type="text" placeholder="Search..." value="' +
                              esc(playersFilter) + '" style="flex:1;min-width:0;background:#1f2937;' +
                              'color:#e5e7eb;font-size:10px;border:1px solid rgba(255,255,255,0.15);' +
                              'border-radius:5px;padding:3px 7px;">'
                            : '') + '</div>';
                    var onlineSet = d.players || [];
                    for (var on = 0; on < allNames.length; on++) {
                        var oname = esc(allNames[on]);
                        var ost = d.stats[allNames[on]];
                        var isOn = onlineSet.indexOf(allNames[on]) !== -1;
                        histInner += '<div class="pw-rowh pw-no-toggle" style="display:flex;align-items:center;gap:6px;' +
                            'padding:2px 10px;font-size:11px;border-radius:4px;">' +
                            '<span style="width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' +
                            (isOn ? '#22c55e;box-shadow:0 0 4px #22c55e;' : '#4b5563') + ';"></span>' +
                            '<span data-act="card" data-name="' + oname + '" title="Player card" ' +
                            'style="color:' + (isOn ? '#e5e7eb' : '#9ca3af') + ';overflow:hidden;' +
                            'text-overflow:ellipsis;white-space:nowrap;cursor:pointer;">' + oname + '</span>' +
                            tagBadge(allNames[on]) +
                            '<span style="margin-left:auto;display:flex;gap:4px;align-items:center;flex-shrink:0;">' +
                            (isOn ? miniBadge('ONLINE', '#22c55e')
                                : (ost.last_seen ? miniBadge('LAST ' + fmtAgo(ost.last_seen), agoColor(ost.last_seen),
                                    'Last seen ' + fmtDate(ost.last_seen)) : '')) +
                            (ost.total_seconds ? miniBadge('TOT ' + fmtDur(ost.total_seconds), durColor(ost.total_seconds),
                                'Total playtime ' + fmtDur(ost.total_seconds)) : '') +
                            '</span></div>';
                        if (openCard === allNames[on]) histInner += playerCard(allNames[on]);
                    }
                } else {
                    histInner += '<div style="padding:6px 12px;color:#6b7280;font-size:10px;">No players recorded yet</div>';
                }
                html += sectHead('hist', 'PLAYERS', (d && d.stats ? Object.keys(d.stats).length : 0)) +
                    sectBody('hist', histInner);

                // Mods (Forge servers report their modlist via SLP)
                if (d && d.mods && d.mods.length) {
                    var modInner = '';
                    for (var mi = 0; mi < d.mods.length; mi++) {
                        modInner += '<div style="display:flex;padding:1px 12px;font-size:10px;' +
                            'color:#9ca3af;"><span>' + esc(d.mods[mi].id) + '</span>' +
                            '<span style="margin-left:auto;color:#4b5563;">' + esc(d.mods[mi].version) + '</span></div>';
                    }
                    html += sectHead('mods', 'MODS', d.mods.length) + sectBody('mods', modInner);
                }

                // Activity heatmap: interactive weekday x hour grid (month-browsable)
                if (d && d.heatmap) {
                    var hmMonths = d.heatmap_months || {};
                    var hmKeys = Object.keys(hmMonths).sort();
                    var mRec = heatMonth && hmMonths[heatMonth] ? hmMonths[heatMonth] : null;
                    if (heatMonth && !mRec) heatMonth = null;
                    var hm = mRec ? mRec.secs : d.heatmap;
                    var hmp = mRec ? mRec.players : (d.heatmap_players || null);
                    var mTotal = mRec ? mRec.secs.reduce(function (a2, r2) {
                        return a2 + r2.reduce(function (b2, v2) { return b2 + v2; }, 0);
                    }, 0) : 0;
                    heatGridNow = hm; heatGridPly = hmp;
                    var days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
                    var hmMax = 0, hmTotal = 0;
                    var dayTotals = [0, 0, 0, 0, 0, 0, 0];
                    var topR = 0, topC = 0;
                    for (var r = 0; r < 7; r++) {
                        for (var col = 0; col < 24; col++) {
                            var v = hm[r][col] || 0;
                            dayTotals[r] += v;
                            hmTotal += v;
                            if (v > hmMax) { hmMax = v; topR = r; topC = col; }
                        }
                    }
                    if (hmMax > 0) {
                        var sel = heatSel || { r: topR, c: topC };
                        var selPlay = fmtDur(hm[sel.r][sel.c]);
                        var selPly = hmp ? hmp[sel.r][sel.c] : null;
                        var hmHtml = '<div style="padding:3px 10px 6px;">' +
                            (hmKeys.length ? '<div style="display:flex;align-items:center;gap:4px;' +
                            'padding:0 0 4px;">' +
                            '<button type="button" data-act="hmon" data-dir="-1" ' +
                            'title="Previous month" style="background:none;border:none;color:#93c5fd;' +
                            'cursor:pointer;font-size:11px;padding:0 3px;">‹</button>' +
                            '<span style="flex:1;text-align:center;font-size:8px;color:#9ca3af;">' +
                            (heatMonth ? heatMonth + ' · ' + fmtDur(mTotal) : 'ALL TIME') +
                            '</span>' +
                            '<button type="button" data-act="hmon" data-dir="1" ' +
                            'title="Next month" style="background:none;border:none;color:#93c5fd;' +
                            'cursor:pointer;font-size:11px;padding:0 3px;">›</button>' +
                            (heatMonth ? '<button type="button" data-act="hmon" data-dir="0" ' +
                            'title="Show all-time" style="background:rgba(59,130,246,0.15);border:none;' +
                            'color:#93c5fd;cursor:pointer;font-size:8px;border-radius:3px;padding:0 5px;">ALL</button>' : '') +
                            '</div>' : '') +
                            '<div id="pw-hmdetail" style="font-size:9px;color:#9ca3af;padding:0 0 2px;' +
                            'min-height:12px;letter-spacing:0.2px;">' +
                            '<span style="color:#e5e7eb;font-weight:600;">' + days[sel.r] + ' ' +
                            sel.c + ':00–' + (sel.c + 1) + ':00</span> · ' +
                            '<span style="color:#93c5fd;">' + selPlay + '</span> played' +
                            (selPly && selPly.length ? ' · <span style="color:#a78bfa;">' + selPly.length + '</span> ' +
                                (selPly.length === 1 ? 'player' : 'players') : '') + '</div>' +
                            '<div id="pw-hmnames" style="font-size:8px;color:#a78bfa;padding:0 0 4px;' +
                            'min-height:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
                            (selPly && selPly.length ? esc(selPly.slice(0, 8).join(', ')) +
                                (selPly.length > 8 ? ' +' + (selPly.length - 8) + ' more' : '') : '') +
                            '</div>';
                        var busiestDay = dayTotals.indexOf(Math.max.apply(null, dayTotals));
                        for (var hr = 0; hr < 7; hr++) {
                            var isSelRow = sel.r === hr;
                            hmHtml += '<div style="display:flex;gap:1px;align-items:center;margin-bottom:1px;">' +
                                '<span style="width:20px;font-size:7px;color:' +
                                (isSelRow ? '#93c5fd' : '#4b5563') + ';">' + days[hr] + '</span>';
                            for (var hc = 0; hc < 24; hc++) {
                                var hv = hm[hr][hc] || 0;
                                var pct = hv / hmMax;
                                var isSel = sel.r === hr && sel.c === hc;
                                var colr = hv ? (0.12 + 0.88 * pct).toFixed(2) : '0.06';
                                hmHtml += '<div data-act="heatcell" data-r="' + hr + '" data-c="' + hc + '" ' +
                                    'title="' + days[hr] + ' ' + hc + ':00 - ' + fmtDur(hv) + ' played' +
                                    (hmp && hmp[hr][hc].length ? ' · ' + hmp[hr][hc].join(', ') : '') + '" ' +
                                    'style="flex:1;height:9px;border-radius:1px;cursor:pointer;' +
                                    'background:rgba(59,130,246,' + colr + ');' +
                                    (isSel ? 'outline:1px solid #93c5fd;box-shadow:0 0 4px rgba(147,197,253,0.7);'
                                        : 'outline:1px solid transparent;') +
                                    'transition:transform 0.1s;"></div>';
                            }
                            hmHtml += '<span style="width:26px;text-align:right;font-size:7px;color:' +
                                (hr === busiestDay ? '#f59e0b;font-weight:700' : '#4b5563') + ';" ' +
                                'title="' + days[hr] + ' total">' + fmtDur(dayTotals[hr]) + '</span></div>';
                        }
                        hmHtml += '<div style="display:flex;gap:1px;padding:2px 0 0 20px;font-size:7px;' +
                            'color:#4b5563;"><span style="flex:2;text-align:center;">00</span>' +
                            '<span style="flex:2;text-align:center;">06</span>' +
                            '<span style="flex:2;text-align:center;">12</span>' +
                            '<span style="flex:2;text-align:center;">18</span>' +
                            '<span style="flex:1;"></span></div>' +
                            '<div style="display:flex;justify-content:space-between;align-items:center;' +
                            'padding:4px 0 0;font-size:8px;color:#6b7280;">' +
                            '<span>Peak <span style="color:#93c5fd;">' + days[topR] + ' ' + topC + ':00</span>' +
                            ' · Best day <span style="color:#f59e0b;">' + days[busiestDay] + '</span>' +
                            ' · ' + fmtDur(hmTotal) + ' tracked</span>' +
                            '<span style="display:flex;align-items:center;gap:2px;" title="Activity scale">' +
                            '<span style="font-size:7px;color:#4b5563;">quiet</span>' +
                            '<span style="width:7px;height:7px;border-radius:1px;background:rgba(59,130,246,0.15);"></span>' +
                            '<span style="width:7px;height:7px;border-radius:1px;background:rgba(59,130,246,0.45);"></span>' +
                            '<span style="width:7px;height:7px;border-radius:1px;background:rgba(59,130,246,0.75);"></span>' +
                            '<span style="width:7px;height:7px;border-radius:1px;background:rgba(59,130,246,1);"></span>' +
                            '<span style="font-size:7px;color:#4b5563;">busy</span></span></div></div>';
                        html += sectHead('heat', 'ACTIVITY MAP', fmtDur(hmTotal)) + sectBody('heat', hmHtml);
                    }
                }

            } else if (settings.tab === 'activity') {

                // TODAY timeline: per-player online windows on a 24h strip
                if (settings.showTimeline && d && d.log) {
                    var nowS = Date.now() / 1000;
                    var day = new Date();
                    day.setHours(0, 0, 0, 0);
                    var dayStart = day.getTime() / 1000;
                    var openJoins2 = {};
                    var win = {};
                    for (var te = 0; te < d.log.length; te++) {
                        var ev2 = d.log[te];
                        if (!ev2.ts || ev2.ts < dayStart) continue;
                        if (ev2.event === 'join') openJoins2[ev2.name] = ev2.ts;
                        else if (ev2.event === 'leave' && openJoins2[ev2.name]) {
                            (win[ev2.name] = win[ev2.name] || []).push([openJoins2[ev2.name], ev2.ts]);
                            delete openJoins2[ev2.name];
                        }
                    }
                    (d.player_details || []).forEach(function (p) {
                        var start = p.seconds != null ? Math.max(dayStart, nowS - p.seconds)
                            : (openJoins2[p.name] || nowS);
                        (win[p.name] = win[p.name] || []).push([start, nowS]);
                        delete openJoins2[p.name];
                    });
                    for (var nm2 in openJoins2) {
                        (win[nm2] = win[nm2] || []).push([Math.max(dayStart, openJoins2[nm2]), nowS]);
                    }
                    var tn = Object.keys(win).sort(function (a2, b2) {
                        var ta = 0, tb = 0;
                        win[a2].forEach(function (s) { ta += s[1] - s[0]; });
                        win[b2].forEach(function (s) { tb += s[1] - s[0]; });
                        return tb - ta;
                    }).slice(0, 8);
                    if (tn.length) {
                        var tlInner = '';
                        tn.forEach(function (pn) {
                            var segs = '';
                            win[pn].forEach(function (s) {
                                var l = Math.max(0, (s[0] - dayStart) / 86400 * 100);
                                var wd = Math.max(0.8, (s[1] - s[0]) / 86400 * 100);
                                segs += '<div title="' + fmtClock(s[0]) + ' - ' + fmtClock(s[1]) + ' (' +
                                    fmtDur(s[1] - s[0]) + ')" style="position:absolute;left:' + l.toFixed(1) +
                                    '%;width:' + wd.toFixed(1) + '%;top:0;bottom:0;border-radius:2px;' +
                                    'background:' + nameColor(pn) + ';"></div>';
                            });
                            var tot = 0;
                            win[pn].forEach(function (s) { tot += s[1] - s[0]; });
                            tlInner += '<div style="display:flex;align-items:center;gap:5px;padding:2px 10px;">' +
                                '<span style="width:52px;font-size:9px;color:#d1d5db;overflow:hidden;' +
                                'text-overflow:ellipsis;white-space:nowrap;">' + esc(pn) + '</span>' +
                                '<div style="flex:1;position:relative;height:9px;border-radius:3px;' +
                                'background:rgba(255,255,255,0.05);">' + segs + '</div>' +
                                '<span style="width:30px;text-align:right;font-size:8px;color:#6b7280;">' +
                                fmtDur(tot) + '</span></div>';
                        });
                        tlInner += '<div style="display:flex;justify-content:space-between;padding:2px 10px 4px ' +
                            '67px;font-size:7px;color:#4b5563;"><span>12am</span><span>6am</span>' +
                            '<span>12pm</span><span>6pm</span><span>now</span></div>';
                        html += sectHead('today', 'TODAY', tn.length) + sectBody('today', tlInner);
                    }
                }

                var chatInner = '';
                if (chatLog.length) {
                    for (var c = 0; c < chatLog.length; c++) {
                        var msg = chatLog[c];
                        chatInner += '<div style="padding:2px 12px;font-size:11px;color:#d1d5db;' +
                            'line-height:1.4;overflow-wrap:anywhere;" title="' + fmtClock(msg.ts) + '">' +
                            '<span style="color:#93c5fd;font-weight:600;">' + esc(msg.name) + '</span>' +
                            '<span style="color:#6b7280;">: </span>' + esc(msg.text) + '</div>';
                    }
                } else {
                    chatInner = '<div style="padding:8px 12px;color:#6b7280;font-size:10px;">' +
                        'No chat captured yet - appears live as players talk</div>';
                }
                html += sectHead('chat', 'CHAT', chatLog.length || null) +
                    sectBody('chat', '<div id="pw-chat">' + chatInner + '</div>');

                var logInner = '';
                var log = (d && d.log ? d.log.slice().reverse() : []);
                if (log.length) {
                    for (var j = 0; j < log.length; j++) logInner += logRow(log[j], d.players);
                } else {
                    logInner = '<div style="padding:8px 12px;color:#6b7280;font-size:10px;">No join/leave events yet</div>';
                }
                html += sectHead('log', 'ACTIVITY LOG', log.length || null) + sectBody('log', logInner);

            } else if (settings.tab === 'cmds') {

                var modeLabel = inputMode ? inputMode.label + (inputMode.needs === 'target' ? ': target player' : '') : null;
                html += '<div class="pw-no-toggle" style="padding:8px 10px;">' +
                    '<div style="font-size:9px;font-weight:700;letter-spacing:1px;color:#6b7280;' +
                    'margin-bottom:5px;">QUICK COMMANDS</div>' +
                    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:8px;">' +
                    SERVER_CMDS.map(function (c, i) {
                        return '<button type="button" data-act="qcmd" data-idx="' + i + '" style="' +
                            'font-size:10px;padding:5px 6px;border-radius:5px;cursor:pointer;text-align:left;' +
                            'border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.04);' +
                            'color:#d1d5db;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
                            'transition:background .12s ease;" title="' + esc(c.cmd) + '">' + esc(c.label) + '</button>';
                    }).join('') + '</div>' +
                    '<div style="font-size:9px;font-weight:700;letter-spacing:1px;color:#6b7280;' +
                    'margin-bottom:4px;">CONSOLE</div>' +
                    (modeLabel
                        ? '<div style="display:flex;align-items:center;gap:5px;margin-bottom:4px;">' +
                          '<span style="font-size:10px;color:#93c5fd;">' + esc(modeLabel) + '</span>' +
                          '<button type="button" data-act="clearmode" style="margin-left:auto;background:none;' +
                          'border:none;color:#9ca3af;cursor:pointer;font-size:11px;padding:0;">&times;</button></div>'
                        : '') +
                    '<div style="display:flex;gap:5px;">' +
                    '<input id="pw-msg-input" type="text" placeholder="' +
                    (inputMode ? (inputMode.needs === 'target' ? 'Player to teleport...' : 'Message text...') : 'Message or /command...') +
                    '" style="flex:1;min-width:0;background:#1f2937;border:1px solid rgba(255,255,255,0.15);' +
                    'border-radius:6px;padding:5px 8px;color:#e5e7eb;font-size:11px;">' +
                    '<button type="button" data-act="sendmsg" style="flex-shrink:0;font-size:10px;font-weight:700;' +
                    'padding:5px 10px;border-radius:6px;border:none;cursor:pointer;color:#fff;' +
                    'background:' + (sendFlash === 'ok' ? '#16a34a' : sendFlash === 'fail' ? '#dc2626' : '#2563eb') + ';">' +
                    (sendFlash === 'ok' ? 'SENT' : sendFlash === 'fail' ? 'FAIL' : 'SEND') + '</button></div>' +
                    '<div style="font-size:9px;color:#4b5563;margin-top:5px;">Tip: \u2191/\u2193 recalls ' +
                    'previous commands \u00B7 prefix / for raw commands</div></div>';

            } else if (settings.tab === 'admin') {

                var sched = settings.showSchedRow ? loadSched() : null;
                if (sched) {
                    var schedDesc = sched.enabled
                        ? 'next in ' + fmtDur((nextRestartTs(sched) - Date.now()) / 1000)
                        : 'off';
                    html += '<div class="pw-no-toggle" style="' +
                        'padding:6px 10px;font-size:10px;color:#6b7280;display:flex;align-items:center;gap:6px;">' +
                        '<span title="Scheduled restart - fires while this panel tab is open">AUTO-RESTART</span>' +
                        '<span style="color:' + (sched.enabled ? '#22c55e' : '#6b7280') + ';">' + schedDesc + '</span>' +
                        '<button type="button" data-act="sched-edit" style="margin-left:auto;background:none;' +
                        'border:1px solid rgba(255,255,255,0.15);color:#9ca3af;border-radius:4px;padding:1px 6px;' +
                        'cursor:pointer;font-size:10px;">' + (schedEditing ? 'CLOSE' : 'EDIT') + '</button>' +
                        '<label class="pw-toggle pw-toggle-sm" title="Enable schedule">' +
                        '<input type="checkbox" data-act="sched-toggle"' + (sched.enabled ? ' checked' : '') + '>' +
                        '<span class="pw-track"><span class="pw-knob"></span></span></label>' +
                        '</div>';

                    if (schedEditing) {
                        html += '<div class="pw-no-toggle pw-fadein" style="margin:0 10px 6px;padding:8px;' +
                            'background:#0b1220;border:1px solid rgba(255,255,255,0.1);border-radius:8px;' +
                            'font-size:10px;color:#d1d5db;">' +
                            '<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">' +
                            '<select id="pw-sched-mode" style="background:#1f2937;color:#e5e7eb;border:1px solid ' +
                            'rgba(255,255,255,0.15);border-radius:4px;padding:2px 4px;font-size:10px;">' +
                            '<option value="daily"' + (sched.mode === 'daily' ? ' selected' : '') + '>Daily at</option>' +
                            '<option value="interval"' + (sched.mode === 'interval' ? ' selected' : '') + '>Every</option></select>' +
                            (sched.mode === 'daily'
                                ? (function () {
                                    var tParts = (sched.time || '04:00').split(':');
                                    var h24 = parseInt(tParts[0], 10);
                                    var ampm = h24 >= 12 ? 'PM' : 'AM';
                                    var h12 = h24 % 12 || 12;
                                    var selStyle = 'background:#1f2937;color:#e5e7eb;border:1px solid ' +
                                        'rgba(255,255,255,0.15);border-radius:4px;padding:1px 3px;font-size:10px;';
                                    var hrs = '';
                                    for (var h = 1; h <= 12; h++) {
                                        hrs += '<option value="' + h + '"' + (h === h12 ? ' selected' : '') + '>' + h + '</option>';
                                    }
                                    var mins = '';
                                    var mvals = [0, 15, 30, 45];
                                    if (tParts[1] && mvals.indexOf(parseInt(tParts[1], 10)) === -1) {
                                        mvals.push(parseInt(tParts[1], 10));
                                        mvals.sort(function (a, b) { return a - b; });
                                    }
                                    var seen = {};
                                    for (var m = 0; m < mvals.length; m++) {
                                        var mm = String(mvals[m]).padStart(2, '0');
                                        if (seen[mm]) continue;
                                        seen[mm] = 1;
                                        mins += '<option value="' + mm + '"' + (mm === tParts[1] ? ' selected' : '') + '>' + mm + '</option>';
                                    }
                                    var tzs = SCHED_TZ.map(function (t) {
                                        return '<option value="' + t[0] + '"' + (t[0] === sched.tz ? ' selected' : '') +
                                            '>' + t[1] + '</option>';
                                    }).join('');
                                    return '<select id="pw-sched-hour" style="' + selStyle + '">' + hrs + '</select>' +
                                        '<span style="color:#6b7280;">:</span>' +
                                        '<select id="pw-sched-min" style="' + selStyle + '">' + mins + '</select>' +
                                        '<select id="pw-sched-ampm" style="' + selStyle + '">' +
                                        '<option' + (ampm === 'AM' ? ' selected' : '') + '>AM</option>' +
                                        '<option' + (ampm === 'PM' ? ' selected' : '') + '>PM</option></select>' +
                                        '<select id="pw-sched-tz" style="' + selStyle + '" title="Timezone">' + tzs + '</select>';
                                })()
                                : '<input id="pw-sched-every" type="number" min="1" max="168" value="' + sched.every + '" ' +
                                  'style="width:45px;background:#1f2937;color:#e5e7eb;border:1px solid ' +
                                  'rgba(255,255,255,0.15);border-radius:4px;padding:1px 4px;font-size:10px;"> hours') +
                            '</div>' +
                            (function () {
                                // Peak-hours hint: how busy is the chosen hour historically?
                                if (sched.mode !== 'daily' || !d || !d.heatmap || !sched.time) return '';
                                var schH = parseInt(sched.time.split(':')[0], 10);
                                var colT = 0, mx = 1;
                                for (var pr = 0; pr < 7; pr++) {
                                    colT += d.heatmap[pr][schH] || 0;
                                    for (var pc = 0; pc < 24; pc++) {
                                        if (d.heatmap[pr][pc] > mx) mx = d.heatmap[pr][pc];
                                    }
                                }
                                var pct = colT / (mx * 7);
                                var lab = pct > 0.5 ? ['HOT', '#ef4444'] : pct > 0.2 ? ['WARM', '#f59e0b'] : ['QUIET', '#22c55e'];
                                return '<div style="display:flex;align-items:center;gap:5px;margin-bottom:6px;' +
                                    'font-size:8px;color:#6b7280;" title="Historical activity in this hour slot">' +
                                    miniBadge(lab[0] + ' HOUR', lab[1],
                                        fmtDur(colT) + ' of playtime recorded in the ' + schH + ':00 hour') +
                                    '<span>' + fmtDur(colT) + ' played in this slot' +
                                    (lab[0] === 'QUIET' ? ' - good restart window' : ' - players are often on') +
                                    '</span></div>';
                            })() +
                            '<div style="display:flex;align-items:center;gap:4px;margin-bottom:6px;">' +
                            '<span style="color:#6b7280;">Warn:</span>' +
                            [10, 5, 1].map(function (m) {
                                var wOn = sched.warns.indexOf(m) !== -1;
                                return '<button type="button" data-act="sched-warn" data-min="' + m + '" style="' +
                                    'font-size:9px;padding:1px 6px;border-radius:4px;cursor:pointer;border:1px solid ' +
                                    (wOn ? '#2563eb;background:#2563eb;color:#fff;' : 'rgba(255,255,255,0.15);background:none;color:#9ca3af;') +
                                    '">' + m + 'm</button>';
                            }).join('') +
                            '</div>' +
                            '<label style="display:flex;align-items:center;gap:5px;margin-bottom:6px;cursor:pointer;">' +
                            '<input id="pw-sched-skip" type="checkbox"' + (sched.skipOnline ? ' checked' : '') + '>' +
                            'Skip while players are online</label>' +
                            '<button type="button" data-act="sched-save" style="width:100%;background:#2563eb;' +
                            'border:none;color:#fff;border-radius:5px;padding:4px;cursor:pointer;font-size:10px;' +
                            'font-weight:700;">SAVE SCHEDULE</button></div>';
                    }
                }

                if (settings.showServers) {
                    var netInner = '';
                    if (serverList && serverList.length > 1) {
                        for (var si = 0; si < serverList.length; si++) {
                            var srv = serverList[si];
                            if (srv.id === serverId) continue;
                            var sd = serverCounts[srv.id];
                            var sOnline = sd && sd.status === 'online';
                            netInner += '<div data-act="goto" data-srv="' + srv.id + '" title="Open server" ' +
                                'class="pw-rowh" style="display:flex;align-items:center;gap:6px;' +
                                'padding:4px 10px;font-size:11px;cursor:pointer;border-radius:4px;">' +
                                '<span style="width:6px;height:6px;border-radius:50%;flex-shrink:0;background:' +
                                (sOnline ? '#22c55e' : '#4b5563') + ';"></span>' +
                                '<span style="color:#d1d5db;overflow:hidden;text-overflow:ellipsis;' +
                                'white-space:nowrap;">' + esc(srv.name) + '</span>' +
                                '<span style="margin-left:auto;color:#6b7280;flex-shrink:0;">' +
                                (sOnline ? sd.online + '/' + sd.max : 'off') + '</span></div>';
                        }
                    } else {
                        netInner = '<div style="padding:8px 12px;color:#6b7280;font-size:10px;">Loading servers...</div>';
                    }
                    netInner += '<div style="padding:6px 10px;border-top:1px solid rgba(255,255,255,0.06);' +
                        'margin-top:4px;">' +
                        '<div style="display:flex;gap:5px;margin-bottom:5px;">' +
                        '<input id="pw-bcast" type="text" placeholder="Command to ALL servers..." ' +
                        'style="flex:1;min-width:0;background:#1f2937;border:1px solid rgba(255,255,255,0.15);' +
                        'border-radius:5px;padding:4px 7px;color:#e5e7eb;font-size:10px;">' +
                        '<button type="button" data-act="bcast" style="flex-shrink:0;font-size:9px;' +
                        'font-weight:700;padding:4px 8px;border-radius:5px;border:none;cursor:pointer;' +
                        'color:#fff;background:#2563eb;">ALL</button></div>' +
                        '<button type="button" data-act="panic" style="width:100%;font-size:9px;font-weight:700;' +
                        'padding:4px;border-radius:5px;cursor:pointer;color:#fca5a5;' +
                        'background:rgba(220,38,38,0.12);border:1px solid rgba(239,68,68,0.4);">' +
                        'PANIC - warn + save + stop all servers</button></div>';
                    html += sectHead('net', 'NETWORK', serverList ? serverList.length - 1 : null) +
                        sectBody('net', netInner);
                }
            }

            html += '</div>'; // end scroll container
        }

        // Preserve scroll position across re-renders (reset only on tab switch)
        var oldScroll = w.querySelector('.pw-scroll');
        var savedTop = (lastRenderedTab === settings.tab && oldScroll) ? oldScroll.scrollTop : 0;
        lastRenderedTab = settings.tab;
        w.innerHTML = html;
        var newScroll = w.querySelector('.pw-scroll');
        if (newScroll && savedTop) newScroll.scrollTop = savedTop;
        bindActions(w);
        var chatEl = w.querySelector('#pw-chat');
        if (chatEl) chatEl.parentElement.scrollTop = chatEl.parentElement.scrollHeight;
        var rosterEl = w.querySelector('.pw-roster');
        if (rosterEl) {
            var fadeEl = w.querySelector('.pw-rosterfade');
            var updFade = function () {
                if (fadeEl) fadeEl.style.opacity =
                    (rosterEl.scrollTop + rosterEl.clientHeight >= rosterEl.scrollHeight - 4) ? '0' : '1';
            };
            rosterEl.addEventListener('scroll', updFade);
            updFade();
        }
        w.querySelectorAll('[data-note]').forEach(function (ta) {
            ta.addEventListener('input', function () { setNote(this.getAttribute('data-note'), this.value); });
            ta.addEventListener('click', function (e) { e.stopPropagation(); });
        });
        var pfilter = w.querySelector('#pw-pfilter');
        if (pfilter) {
            pfilter.addEventListener('input', function () {
                playersFilter = this.value;
                renderPill(true);
                var f = pill && pill.querySelector('#pw-pfilter');
                if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
            });
        }
        if (expanded) fetchServers();
        positionGear();
    }

    // ---------- actions ----------

    function bindActions(w) {
        w.querySelectorAll('[data-act]').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.stopPropagation();
                var act = this.getAttribute('data-act');
                var name = this.getAttribute('data-name');

                if (act === 'refresh') {
                    poll();
                } else if (act === 'copynames') {
                    if (lastData && lastData.players && navigator.clipboard) {
                        navigator.clipboard.writeText(lastData.players.join(', '));
                        this.textContent = 'COPIED';
                        var btn = this;
                        setTimeout(function () { btn.textContent = 'COPY'; }, 1200);
                    }
                } else if (act === 'tab') {
                    settings.tab = this.getAttribute('data-tab');
                    if (settings.tab === 'activity') unreadChat = 0;
                    tabFade = true;
                    saveSettings();
                    renderPill();
                } else if (act === 'sect') {
                    var key = this.getAttribute('data-sect');
                    settings.collapse[key] = !settings.collapse[key];
                    saveSettings();
                    renderPill();
                } else if (act === 'menu') {
                    openMenu = openMenu === name ? null : name;
                    renderPill();
                } else if (act === 'quick-toggle') {
                    quickOpen = !quickOpen;
                    renderPill();
                } else if (act === 'qcmd') {
                    var qc = SERVER_CMDS[parseInt(this.getAttribute('data-idx'), 10)];
                    runCommand({ label: qc.label, cmd: qc.cmd, needs: qc.needs });
                } else if (act === 'pcmd') {
                    var c = PLAYER_CMDS[parseInt(this.getAttribute('data-idx'), 10)];
                    openMenu = null;
                    if (c.action === 'copy') {
                        navigator.clipboard && navigator.clipboard.writeText(name);
                        renderPill();
                    } else {
                        runCommand({ label: c.label, cmd: c.cmd, needs: c.needs, confirm: c.confirm, player: name });
                    }
                } else if (act === 'confirm-yes') {
                    var cfm = confirmState;
                    confirmState = null;
                    if (cfm && cfm.run) cfm.run();
                    else if (cfm && cfm.cmd) execCmd(cfm.cmd);
                    renderPill();
                } else if (act === 'confirm-no') {
                    confirmState = null;
                    renderPill();
                } else if (act === 'clearmode') {
                    inputMode = null;
                    renderPill();
                } else if (act === 'psort') {
                    playersSort = this.getAttribute('data-mode');
                    renderPill();
                } else if (act === 'card') {
                    if (e.shiftKey && name) {
                        // Shift+click: straight to message mode
                        inputMode = { label: 'Message ' + name, cmd: 'msg ' + name + ' {text}', needs: 'text' };
                        settings.tab = 'cmds';
                        renderPill();
                        var mi = pill && pill.querySelector('#pw-msg-input');
                        if (mi) mi.focus();
                        return;
                    }
                    openCard = openCard === name ? null : name;
                    openMenu = null;
                    renderPill(true);
                } else if (act === 'watch') {
                    var curTag = getTags()[name];
                    setTag(name, curTag === 'watch' ? '' : 'watch');
                    if (curTag !== 'watch' && settings.notifySound) soundWatch();
                    renderPill();
                } else if (act === 'tag') {
                    setTag(name, this.getAttribute('data-tag'));
                    renderPill();
                } else if (act === 'report') {
                    var rep = buildReport(name);
                    if (rep && navigator.clipboard) {
                        navigator.clipboard.writeText(rep);
                        this.textContent = 'COPIED';
                        var btn2 = this;
                        setTimeout(function () { btn2.textContent = 'COPY REPORT'; }, 1500);
                    }
                } else if (act === 'goto') {
                    window.location.href = '/server/' + this.getAttribute('data-srv');
                } else if (act === 'bcast') {
                    var bIn = w.querySelector('#pw-bcast');
                    var bText = bIn && bIn.value.trim();
                    if (!bText || !serverList) return;
                    var bCmd = bText.charAt(0) === '/' ? bText.substring(1) : 'say ' + bText;
                    confirmState = {
                        cmd: bCmd,
                        label: 'to ' + (serverList.length - 1) + ' other servers',
                        run: function () {
                            serverList.forEach(function (srv) {
                                if (srv.id !== serverId) sendCommand(bCmd, null, srv.id);
                            });
                            sendFlash = 'ok';
                            renderPill();
                        }
                    };
                    renderPill();
                } else if (act === 'panic') {
                    confirmState = {
                        cmd: 'warn + save + STOP on all servers',
                        label: 'PANIC',
                        run: function () {
                            (serverList || []).forEach(function (srv) {
                                sendCommand('say Server shutting down!', null, srv.id);
                                sendCommand('save-all', null, srv.id);
                            });
                            setTimeout(function () {
                                (serverList || []).forEach(function (srv) {
                                    sendPower('stop', null, srv.id);
                                });
                            }, 4000);
                        }
                    };
                    renderPill();
                } else if (act === 'heatcell') {
                    var hr2 = +this.getAttribute('data-r'), hc2 = +this.getAttribute('data-c');
                    heatSel = (heatSel && heatSel.r === hr2 && heatSel.c === hc2)
                        ? null : { r: hr2, c: hc2 };
                    renderPill();
                } else if (act === 'hmon') {
                    var keys = lastData && lastData.heatmap_months
                        ? Object.keys(lastData.heatmap_months).sort() : [];
                    var dir = +this.getAttribute('data-dir');
                    var i = keys.indexOf(heatMonth);
                    if (dir === 0 || !keys.length) {
                        heatMonth = null;
                    } else if (dir > 0) {
                        // newest month -> back to all-time
                        heatMonth = (i === -1 || i === keys.length - 1) ? keys[0] : keys[i + 1];
                    } else {
                        heatMonth = i <= 0 ? keys[keys.length - 1] : keys[i - 1];
                    }
                    heatSel = null;
                    renderPill();
                } else if (act === 'sched-edit') {
                    schedEditing = !schedEditing;
                    renderPill();
                } else if (act === 'sched-toggle') {
                    var s0 = loadSched();
                    s0.enabled = this.checked;
                    if (s0.enabled && s0.mode === 'interval' && !s0.anchor) s0.anchor = Date.now();
                    saveSched(s0);
                    renderPill();
                } else if (act === 'sched-warn') {
                    var s2 = loadSched();
                    var min = parseInt(this.getAttribute('data-min'), 10);
                    var idx = s2.warns.indexOf(min);
                    if (idx === -1) s2.warns.push(min); else s2.warns.splice(idx, 1);
                    saveSched(s2);
                    renderPill();
                } else if (act === 'sched-save') {
                    var s1 = loadSched();
                    var modeEl = w.querySelector('#pw-sched-mode');
                    var hourEl = w.querySelector('#pw-sched-hour');
                    var minEl = w.querySelector('#pw-sched-min');
                    var ampmEl = w.querySelector('#pw-sched-ampm');
                    var tzEl = w.querySelector('#pw-sched-tz');
                    var everyEl = w.querySelector('#pw-sched-every');
                    var skipEl = w.querySelector('#pw-sched-skip');
                    if (modeEl) s1.mode = modeEl.value;
                    if (hourEl && minEl) {
                        var hh = parseInt(hourEl.value, 10) % 12;
                        if (ampmEl && ampmEl.value === 'PM') hh += 12;
                        s1.time = String(hh).padStart(2, '0') + ':' + minEl.value;
                    }
                    if (tzEl) s1.tz = tzEl.value;
                    if (everyEl && everyEl.value) s1.every = Math.max(1, parseInt(everyEl.value, 10) || 6);
                    s1.skipOnline = skipEl ? skipEl.checked : false;
                    s1.enabled = true;
                    s1.anchor = Date.now(); // interval mode counts from now
                    s1.firedWarns = {};
                    saveSched(s1);
                    schedEditing = false;
                    renderPill();
                } else if (act === 'sendmsg') {
                    var input = w.querySelector('#pw-msg-input');
                    var text = input && input.value.trim();
                    if (!text) return;
                    if (inputMode) {
                        var mode = inputMode;
                        inputMode = null;
                        runCommand({ label: mode.label, cmd: mode.cmd, needs: mode.needs }, text);
                    } else if (text.charAt(0) === '/') {
                        execCmd(text.substring(1));
                    } else {
                        execCmd('say ' + text);
                    }
                    if (input) input.value = '';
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
                } else if (e.key === 'ArrowUp' && cmdHistory.length) {
                    e.preventDefault();
                    histIdx = histIdx < 0 ? cmdHistory.length - 1 : Math.max(0, histIdx - 1);
                    this.value = '/' + cmdHistory[histIdx];
                } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (histIdx >= 0) {
                        histIdx++;
                        this.value = histIdx < cmdHistory.length ? '/' + cmdHistory[histIdx] : '';
                        if (histIdx >= cmdHistory.length) histIdx = -1;
                    }
                }
            });
        }
    }

    // ---------- optimization widget ----------

    var OPT_ACTIONS = [
        { label: 'Save world', cmd: 'save-all' },
        { label: 'Clear item drops', cmd: 'kill @e[type=item]', confirm: true },
        { label: 'Clear XP orbs', cmd: 'kill @e[type=experience_orb]' },
        { label: 'Check TPS', cmd: 'tps', tps: true },
        { label: 'Restart server', power: 'restart', confirm: true },
        { label: 'Kill server', power: 'kill', confirm: true }
    ];

    function acKey() { return 'pw_autoclean_' + serverId; }

    function loadAutoClean() {
        try {
            return Object.assign({ enabled: false, everyMin: 30, lastRun: 0 },
                JSON.parse(localStorage.getItem(acKey()) || '{}'));
        } catch {
            return { enabled: false, everyMin: 30, lastRun: 0 };
        }
    }

    function checkAutoClean() {
        var ac = loadAutoClean();
        if (!ac.enabled) return;
        if (Date.now() - ac.lastRun < Math.max(5, ac.everyMin) * 60000) return;
        ac.lastRun = Date.now();
        localStorage.setItem(acKey(), JSON.stringify(ac));
        execCmd('kill @e[type=item]');
        execCmd('kill @e[type=experience_orb]');
    }

    function fmtBytes(b) {
        if (b == null) return '--';
        if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
        if (b >= 1048576) return (b / 1048576).toFixed(0) + ' MB';
        return (b / 1024).toFixed(0) + ' KB';
    }

    function ensureOpt() {
        if (optPill && optPill.isConnected) return optPill;
        optPill = document.createElement('div');
        optPill.id = 'opt-widget';
        optPill.addEventListener('click', function (e) {
            if (e.target.closest('button, input, select, label, .pw-no-toggle')) return;
            optExpanded = !optExpanded;
            if (optExpanded) pollOpt();
            renderOpt();
        });
        document.body.appendChild(optPill);
        return optPill;
    }

    function optBar(label, pct, detail) {
        var color = pct == null ? '#4b5563' : pct > 90 ? '#ef4444' : pct > 70 ? '#f59e0b' : '#22c55e';
        return '<div style="padding:3px 0;">' +
            '<div style="display:flex;justify-content:space-between;font-size:9px;color:#9ca3af;margin-bottom:2px;">' +
            '<span>' + label + '</span><span>' + detail + '</span></div>' +
            '<div style="height:5px;background:rgba(255,255,255,0.08);border-radius:3px;overflow:hidden;">' +
            '<div style="height:100%;width:' + Math.min(100, pct || 0) + '%;background:' + color +
            ';border-radius:3px;transition:width .4s ease;"></div></div></div>';
    }

    function renderOpt() {
        if (!serverId || !settings.optVisible || uiBusy()) return;
        var w = ensureOpt();
        var p = POSITIONS[settings.optPosition] || POSITIONS.bl;
        w.style.cssText = [
            'position:fixed', 'z-index:9999',
            'top:' + p.top, 'right:' + p.right, 'bottom:' + p.bottom, 'left:' + p.left,
            'font-size:12px', 'width:' + (isMobile() ? 'min(72vw,230px)' : '230px'),
            'color:#e5e7eb', 'background:rgba(17,24,39,0.95)',
            'border:1px solid rgba(255,255,255,0.1)', 'border-radius:10px',
            'box-shadow:0 4px 12px rgba(0,0,0,0.4)', 'overflow:hidden',
            'cursor:pointer', 'user-select:none'
        ].join(';');

        var res = optData && optData.resources || {};
        var state = optData && optData.current_state;
        var running = state === 'running';
        var memLimit = null;
        if (serverList) {
            for (var i = 0; i < serverList.length; i++) {
                if (serverList[i].id === serverId && serverList[i].memMb) memLimit = serverList[i].memMb;
            }
        }
        var memPct = (res.memory_bytes != null && memLimit)
            ? Math.round(res.memory_bytes / (memLimit * 1048576) * 100) : null;

        var html = '<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;">' +
            '<span style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:' +
            (running ? '#22c55e;box-shadow:0 0 6px #22c55e;' : '#6b7280;') + '"></span>' +
            '<span style="font-weight:600;letter-spacing:0.5px;">OPTIMIZE</span>' +
            '<span style="margin-left:auto;font-weight:700;color:' +
            (memPct != null && memPct > 90 ? '#ef4444' : '#e5e7eb') + ';">' +
            (memPct != null ? memPct + '%' : '--') + '</span>' +
            '<span style="color:#9ca3af;font-size:10px;">' + (optExpanded ? '\u25B2' : '\u25BC') + '</span></div>';

        if (optExpanded) {
            if (optConfirm) {
                html += '<div class="pw-no-toggle" style="margin:0 10px 6px;padding:8px 10px;' +
                    'background:rgba(220,38,38,0.12);border:1px solid rgba(239,68,68,0.4);' +
                    'border-radius:8px;font-size:11px;">' +
                    '<div style="margin-bottom:6px;color:#fca5a5;">' + esc(optConfirm.label) + '?</div>' +
                    '<div style="display:flex;gap:6px;">' +
                    '<button type="button" data-opt="confirm-no" style="flex:1;padding:4px;border-radius:5px;' +
                    'border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#d1d5db;' +
                    'cursor:pointer;font-size:11px;">Cancel</button>' +
                    '<button type="button" data-opt="confirm-yes" style="flex:1;padding:4px;border-radius:5px;' +
                    'border:none;background:#dc2626;color:#fff;cursor:pointer;font-size:11px;' +
                    'font-weight:700;">Confirm</button></div></div>';
            }

            html += '<div class="pw-no-toggle" style="border-top:1px solid rgba(255,255,255,0.08);padding:6px 12px;">';
            if (running || res.cpu_absolute != null) {
                html += optBar('CPU', res.cpu_absolute, res.cpu_absolute != null ? res.cpu_absolute.toFixed(0) + '%' : '--') +
                    optBar('RAM', memPct, fmtBytes(res.memory_bytes) + (memLimit ? ' / ' + memLimit + ' MB' : '')) +
                    optBar('DISK', null, fmtBytes(res.disk_bytes)) +
                    '<div style="display:flex;justify-content:space-between;font-size:9px;color:#6b7280;padding-top:2px;">' +
                    '<span>State: ' + esc(state || 'unknown') + '</span>' +
                    '<span>Up ' + fmtDur((res.uptime || 0) / 1000) + '</span></div>';
            } else {
                html += '<div style="color:#9ca3af;font-size:10px;">Server not running</div>';
            }
            html += '</div>';

            if (tpsResult && Date.now() - tpsResult.ts < 120000) {
                html += '<div class="pw-no-toggle" style="padding:3px 12px;font-size:10px;color:#86efac;">' +
                    esc(tpsResult.text) + '</div>';
            }
            var th = tpsHistGet();
            if (th.length > 1) {
                var tp = th.map(function (p, i) {
                    return (i / (th.length - 1) * 100).toFixed(1) + ',' +
                        (24 - Math.min(20, p.v) / 20 * 20).toFixed(1);
                }).join(' ');
                var dips = th.filter(function (p) { return p.v < 15; }).length;
                html += '<div class="pw-no-toggle" style="padding:0 12px 4px;" title="TPS history (20 = perfect)' +
                    (dips ? ' - ' + dips + ' dips below 15' : '') + '">' +
                    '<svg viewBox="0 0 100 26" preserveAspectRatio="none" style="width:100%;height:26px;display:block;">' +
                    '<line x1="0" y1="6" x2="100" y2="6" stroke="rgba(255,255,255,0.08)" stroke-dasharray="2,2"/>' +
                    '<polyline points="0,26 ' + tp + ' 100,26" fill="rgba(134,239,172,0.12)" stroke="none"/>' +
                    '<polyline points="' + tp + '" fill="none" stroke="#86efac" stroke-width="1.5"/></svg></div>';
            }

            html += '<div class="pw-no-toggle" style="border-top:1px solid rgba(255,255,255,0.08);padding:7px 10px;">' +
                '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">' +
                OPT_ACTIONS.map(function (a, i) {
                    return '<button type="button" data-opt="act" data-idx="' + i + '" style="' +
                        'font-size:10px;padding:4px 5px;border-radius:5px;cursor:pointer;text-align:left;' +
                        'border:1px solid ' + (a.confirm ? 'rgba(239,68,68,0.4);color:#fca5a5;' : 'rgba(255,255,255,0.12);color:#d1d5db;') +
                        'background:rgba(255,255,255,0.04);">' + esc(a.label) + '</button>';
                }).join('') + '</div>' +
                '<div style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:9px;color:#6b7280;">' +
                '<span>AUTO-CLEAN items+XP</span>' +
                '<input id="pw-ac-min" type="number" min="5" max="1440" value="' + loadAutoClean().everyMin + '" ' +
                'style="width:40px;background:#1f2937;color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);' +
                'border-radius:4px;padding:1px 4px;font-size:10px;" title="Every N minutes">m' +
                '<label class="pw-toggle pw-toggle-sm" style="margin-left:auto;" title="Enable auto-clean">' +
                '<input type="checkbox" data-opt="ac-toggle"' + (loadAutoClean().enabled ? ' checked' : '') + '>' +
                '<span class="pw-track"><span class="pw-knob"></span></span></label></div>' +
                (optFlash ? '<div style="font-size:9px;color:' + (optFlash === 'ok' ? '#22c55e' : '#ef4444') +
                    ';margin-top:4px;">' + (optFlash === 'ok' ? 'Action sent' : 'Action failed') + '</div>' : '') +
                '</div>';
        }

        w.innerHTML = html;
        w.querySelectorAll('[data-opt]').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.stopPropagation();
                var act = this.getAttribute('data-opt');
                if (act === 'confirm-yes') {
                    var fn = optConfirm && optConfirm.run;
                    optConfirm = null;
                    if (fn) fn();
                    renderOpt();
                } else if (act === 'confirm-no') {
                    optConfirm = null;
                    renderOpt();
                } else if (act === 'ac-toggle') {
                    var ac = loadAutoClean();
                    ac.enabled = this.checked;
                    var minEl = w.querySelector('#pw-ac-min');
                    if (minEl && minEl.value) ac.everyMin = Math.max(5, parseInt(minEl.value, 10) || 30);
                    localStorage.setItem(acKey(), JSON.stringify(ac));
                    renderOpt();
                } else if (act === 'act') {
                    var a = OPT_ACTIONS[parseInt(this.getAttribute('data-idx'), 10)];
                    var run = function () {
                        if (a.tps) { tpsPending = true; }
                        var done = function (ok) {
                            optFlash = ok ? 'ok' : 'fail';
                            renderOpt();
                            setTimeout(function () { optFlash = null; renderOpt(); }, 1500);
                            if (ok) { pollOpt(); poll(); }
                        };
                        if (a.power) sendPower(a.power, done); else sendCommand(a.cmd, done);
                    };
                    if (a.confirm) {
                        optConfirm = { label: 'Run ' + a.label.toLowerCase(), run: run };
                        renderOpt();
                    } else {
                        run();
                    }
                }
            });
        });
        var acMin = w.querySelector('#pw-ac-min');
        if (acMin) {
            acMin.addEventListener('change', function () {
                var ac = loadAutoClean();
                ac.everyMin = Math.max(5, parseInt(this.value, 10) || 30);
                localStorage.setItem(acKey(), JSON.stringify(ac));
            });
        }
    }

    function pollOpt() {
        if (!serverId || !settings.optVisible) return;
        checkAutoClean();
        if (settings.autoTps && lastData && lastData.is_mc !== false && ++tpsAutoCount % 6 === 0) {
            tpsPending = true;
            sendCommand('tps');
        }
        fetch('/api/client/servers/' + serverId + '/resources', {
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json' }
        }).then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (d && d.attributes) optData = d.attributes;
                checkResAlert();
                renderOpt();
            }).catch(function () { /* keep last */ });
    }

    function memPctNow() {
        if (!optData || !optData.resources || optData.resources.memory_bytes == null || !serverList) {
            return null;
        }
        for (var i = 0; i < serverList.length; i++) {
            if (serverList[i].id === serverId && serverList[i].memMb) {
                return Math.round(optData.resources.memory_bytes / (serverList[i].memMb * 1048576) * 100);
            }
        }
        return null;
    }

    function checkResAlert() {
        if (!settings.resAlert || !optData || !optData.resources) return;
        var cpu = optData.resources.cpu_absolute || 0;
        var mem = memPctNow();
        resStreak = (cpu > 90 || (mem != null && mem > 90)) ? resStreak + 1 : 0;
        if (resStreak >= 3 && Date.now() - lastResAlert > 300000) {
            lastResAlert = Date.now();
            tone(880, 0.25);
            tone(880, 0.25, 0.35);
            if (optPill) {
                optPill.style.boxShadow = '0 0 14px rgba(239,68,68,0.8)';
                setTimeout(function () {
                    if (optPill) optPill.style.boxShadow = '0 4px 12px rgba(0,0,0,0.4)';
                }, 1500);
            }
        }
    }

    // ---------- polling ----------

    var MILE_JOINS = [1, 10, 25, 50, 100, 250, 500];
    var MILE_HOURS = [10, 25, 50, 100, 250, 500];

    function checkMilestones(d) {
        if (!settings.milestones || !d || d.status !== 'online' || !d.stats) return;
        var fired;
        try { fired = JSON.parse(localStorage.getItem('pw_mile_' + serverId) || '{}'); } catch { fired = {}; }
        var changed = false;
        (d.players || []).forEach(function (name) {
            var st = d.stats[name] || {};
            var f = fired[name] || [];
            if (MILE_JOINS.indexOf(st.joins) !== -1 && f.indexOf('j' + st.joins) === -1) {
                f.push('j' + st.joins);
                changed = true;
                sendCommand('say ' + name + ' has joined ' + st.joins + ' times!');
            }
            for (var i = 0; i < MILE_HOURS.length; i++) {
                var h = MILE_HOURS[i];
                if (st.total_seconds >= h * 3600 && f.indexOf('h' + h) === -1) {
                    f.push('h' + h);
                    changed = true;
                    sendCommand('say ' + name + ' has reached ' + h + ' hours of playtime!');
                }
            }
            fired[name] = f;
        });
        if (changed) {
            try { localStorage.setItem('pw_mile_' + serverId, JSON.stringify(fired)); } catch { /* full */ }
        }
    }

    function checkJoins(d) {
        if (!d || d.status !== 'online' || !d.players) { lastNames = []; return; }
        var names = d.players;
        var joined = names.filter(function (n) { return lastNames.indexOf(n) === -1; });
        var left = lastNames.filter(function (n) { return names.indexOf(n) === -1; });
        if (lastNames.length || document.hasFocus()) {
            if (joined.length) {
                if (settings.notifySound) soundJoin();
                flashPill();
                if (settings.watchAlerts) {
                    var tg = getTags();
                    if (joined.some(function (n) { return tg[n] === 'watch'; })) {
                        soundWatch();
                        flashPill('rgba(245,158,11,0.85)');
                    }
                }
            } else if (left.length && settings.notifySound) {
                soundLeave();
            }
            // quick follow-up poll to catch paired/rapid changes early
            if (joined.length || left.length) setTimeout(poll, 1500);
        }
        lastNames = names;
    }

    function updateTitle() {
        if (!serverId) return;
        if (!baseTitle) baseTitle = document.title;
        document.title = (lastData && lastData.status === 'online' && lastData.online > 0)
            ? '(' + lastData.online + ') ' + baseTitle
            : baseTitle;
    }

    function poll() {
        if (!serverId) return;
        checkSchedule();
        refreshServerCounts();
        fetch(API_BASE + '/players/' + serverId)
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
                if (d) {
                    lastData = d;
                    checkJoins(d);
                    recordCount(d.status === 'online' ? d.online : 0);
                    updateTitle();
                    checkMilestones(d);
                }
                renderPill();
            })
            .catch(function () { renderPill(); /* show last known / offline state */ });
    }

    function restartPoll() {
        if (pollTimer) clearInterval(pollTimer);
        if (serverId) pollTimer = setInterval(poll, settings.pollSec * 1000);
    }

    function stop() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (optTimer) { clearInterval(optTimer); optTimer = null; }
        if (consoleWs) { try { consoleWs.close(); } catch { /* ignore */ } consoleWs = null; }
        if (pill) { pill.remove(); pill = null; }
        if (optPill) { optPill.remove(); optPill = null; }
        optData = null;
        optExpanded = false;
        optConfirm = null;
        tpsResult = null;
        tpsPending = false;
        lastData = null;
        lastNames = [];
        openMenu = null;
        openCard = null;
        inputMode = null;
        confirmState = null;
        schedEditing = false;
        chatLog = [];
        if (baseTitle) { document.title = baseTitle; baseTitle = null; }
    }

    // ---------- settings gear + modal ----------

    function positionGear() {
        if (!gearBtn) return;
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
        '.pw-toggle:active .pw-knob{transform:scale(0.85);}' +
        '.pw-toggle-sm{width:30px;height:16px;}' +
        '.pw-toggle-sm .pw-knob{width:11px;height:11px;}' +
        '.pw-toggle-sm input:checked + .pw-track .pw-knob{left:15px;}' +
        '@keyframes pwFadeIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}' +
        '.pw-fadein{animation:pwFadeIn .18s ease;}' +
        '.pw-sect-body{transition:max-height .25s ease,opacity .2s ease;overflow:hidden;}' +
        '.pw-rowh{transition:background .12s ease;}' +
        '.pw-rowh:hover{background:rgba(255,255,255,0.05);}' +
        '.pw-scroll::-webkit-scrollbar{width:5px;}' +
        '.pw-scroll::-webkit-scrollbar-track{background:transparent;}' +
        '.pw-scroll::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.12);border-radius:3px;}' +
        '@keyframes pwChevron{0%,100%{transform:translateY(0);opacity:.45}50%{transform:translateY(3px);opacity:1}}' +
        '.pw-chev{display:inline-block;animation:pwChevron 1.1s ease-in-out infinite;}' +
        '.pw-rosterfade{transition:opacity .25s ease;}';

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
                '<option value="3">3s</option><option value="5">5s</option><option value="10">10s</option>' +
                '<option value="15">15s</option><option value="30">30s</option><option value="60">60s</option></select>') +
            settingRow('Auto-expand player list', toggleHtml('pw-autoexpand')) +
            settingRow('Show skin heads', toggleHtml('pw-heads')) +
            settingRow('Show activity log', toggleHtml('pw-showlog')) +
            settingRow('Show live chat', toggleHtml('pw-showchat')) +
            settingRow('Show network servers', toggleHtml('pw-showservers')) +
            settingRow('Show sparkline', toggleHtml('pw-showspark')) +
            settingRow('Show player history', toggleHtml('pw-showhistory')) +
            settingRow('Show command bar', toggleHtml('pw-showcmds')) +
            settingRow('Show auto-restart', toggleHtml('pw-showsched')) +
            settingRow('Join/leave sounds', toggleHtml('pw-sound')) +
            settingRow('Sound theme', '<select id="pw-stheme" style="background:#1f2937;color:#e5e7eb;' +
                'border:1px solid rgba(255,255,255,0.15);border-radius:5px;padding:2px 5px;font-size:10px;">' +
                Object.keys(SOUND_THEMES).map(function (k) {
                    return '<option value="' + k + '">' + k + '</option>';
                }).join('') + '</select>') +
            settingRow('Sound volume', '<input id="pw-svol" type="range" min="0" max="100" ' +
                'style="width:90px;" title="Volume">') +
            settingRow('Watch alerts (\u2605 players)', toggleHtml('pw-watch')) +
            settingRow('Show today timeline', toggleHtml('pw-timeline')) +
            settingRow('Show idle badges', toggleHtml('pw-idle')) +
            settingRow('Compact when unfocused', toggleHtml('pw-compact')) +
            settingRow('Milestone broadcasts', toggleHtml('pw-milestones')) +

            '<div style="font-size:11px;font-weight:700;letter-spacing:1px;color:#9ca3af;padding:12px 0 2px;">OPTIMIZATION WIDGET</div>' +

            settingRow('Show widget', toggleHtml('pw-optvisible')) +
            settingRow('Resource alerts (>90%)', toggleHtml('pw-resalert')) +
            settingRow('Auto TPS check (60s)', toggleHtml('pw-autotps')) +
            settingRow('Position', '<div style="display:flex;gap:4px;">' + ['tl', 'tr', 'bl', 'br'].map(function (p) {
                return '<button type="button" data-opos="' + p + '" class="pw-opos-btn" style="' +
                    'width:34px;height:30px;border-radius:6px;border:1px solid rgba(255,255,255,0.15);' +
                    'background:rgba(255,255,255,0.05);color:#e5e7eb;cursor:pointer;font-size:11px;">' +
                    p.toUpperCase() + '</button>';
            }).join('') + '</div>') +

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
        modal.querySelector('#pw-showchat').addEventListener('change', function () {
            settings.showChat = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-showservers').addEventListener('change', function () {
            settings.showServers = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-showspark').addEventListener('change', function () {
            settings.showSpark = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-showhistory').addEventListener('change', function () {
            settings.showHistory = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-showcmds').addEventListener('change', function () {
            settings.showCmds = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-showsched').addEventListener('change', function () {
            settings.showSchedRow = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-milestones').addEventListener('change', function () {
            settings.milestones = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-resalert').addEventListener('change', function () {
            settings.resAlert = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-watch').addEventListener('change', function () {
            settings.watchAlerts = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-timeline').addEventListener('change', function () {
            settings.showTimeline = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-idle').addEventListener('change', function () {
            settings.showIdle = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-compact').addEventListener('change', function () {
            settings.autoCompact = this.checked;
            applySettings();
            updCompact();
        });
        modal.querySelector('#pw-autotps').addEventListener('change', function () {
            settings.autoTps = this.checked;
            applySettings();
        });
        modal.querySelector('#pw-stheme').addEventListener('change', function () {
            settings.soundTheme = this.value;
            applySettings();
            if (settings.notifySound) soundJoin();
        });
        modal.querySelector('#pw-svol').addEventListener('input', function () {
            settings.soundVol = this.value / 100;
            applySettings();
        });
        modal.querySelector('#pw-optvisible').addEventListener('change', function () {
            settings.optVisible = this.checked;
            if (this.checked && serverId) {
                if (!optTimer) optTimer = setInterval(pollOpt, 10000);
                renderOpt();
                pollOpt();
            } else {
                if (optTimer) { clearInterval(optTimer); optTimer = null; }
                if (optPill) { optPill.remove(); optPill = null; }
            }
            applySettings();
        });
        modal.querySelectorAll('.pw-opos-btn').forEach(function (btn) {
            btn.addEventListener('click', function () {
                settings.optPosition = this.getAttribute('data-opos');
                syncModal();
                renderOpt();
                applySettings();
            });
        });
        modal.querySelector('#pw-sound').addEventListener('change', function () {
            settings.notifySound = this.checked;
            applySettings();
            if (this.checked) soundJoin(); // preview the sound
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
        modal.querySelector('#pw-showchat').checked = settings.showChat;
        modal.querySelector('#pw-showservers').checked = settings.showServers;
        modal.querySelector('#pw-showspark').checked = settings.showSpark;
        modal.querySelector('#pw-showhistory').checked = settings.showHistory;
        modal.querySelector('#pw-showcmds').checked = settings.showCmds;
        modal.querySelector('#pw-showsched').checked = settings.showSchedRow;
        modal.querySelector('#pw-optvisible').checked = settings.optVisible;
        modal.querySelector('#pw-milestones').checked = settings.milestones;
        modal.querySelector('#pw-resalert').checked = settings.resAlert;
        modal.querySelector('#pw-watch').checked = settings.watchAlerts;
        modal.querySelector('#pw-timeline').checked = settings.showTimeline;
        modal.querySelector('#pw-idle').checked = settings.showIdle;
        modal.querySelector('#pw-compact').checked = settings.autoCompact;
        modal.querySelector('#pw-autotps').checked = settings.autoTps;
        modal.querySelector('#pw-stheme').value = settings.soundTheme;
        modal.querySelector('#pw-svol').value = Math.round((settings.soundVol != null ? settings.soundVol : 1) * 100);
        modal.querySelectorAll('.pw-opos-btn').forEach(function (btn) {
            var active = btn.getAttribute('data-opos') === settings.optPosition;
            btn.style.background = active ? '#2563eb' : 'rgba(255,255,255,0.05)';
            btn.style.borderColor = active ? '#2563eb' : 'rgba(255,255,255,0.15)';
        });
        modal.querySelector('#pw-sound').checked = settings.notifySound;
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

    var styleEl = document.createElement('style');
    styleEl.textContent = TOGGLE_CSS;
    document.head.appendChild(styleEl);

    ensureGear();

    setInterval(function () {
        var id = currentServerId();
        if (id === serverId) return;
        stop();
        serverId = id;
        if (serverId) {
            expanded = settings.autoExpand;
            loadCountHist();
            renderPill();
            poll();
            restartPoll();
            connectConsoleWs();
            if (settings.optVisible) {
                renderOpt();
                pollOpt();
                optTimer = setInterval(pollOpt, 10000);
            }
        }
    }, ROUTE_CHECK_MS);
})();
