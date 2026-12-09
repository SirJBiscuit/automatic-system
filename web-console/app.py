#!/usr/bin/env python3
"""
Pterodactyl Web Console
Web-based dashboard for managing Pterodactyl game servers
"""

from flask import Flask, render_template, request, jsonify, session, redirect, url_for
from flask_socketio import SocketIO, emit
from werkzeug.middleware.proxy_fix import ProxyFix
import requests
import os
import socket
import struct
import time
from datetime import datetime
import secrets
import logging
import websocket
import threading
import json as json_lib

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__)
app.config['SECRET_KEY'] = os.getenv('SECRET_KEY', secrets.token_hex(32))

# Support for Cloudflare Tunnel and reverse proxies
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1)

socketio = SocketIO(app, cors_allowed_origins="*", async_mode='threading')

# Configuration
PTERODACTYL_URL = os.getenv('PTERODACTYL_URL', 'https://panel.yourdomain.com')
PTERODACTYL_API_KEY = os.getenv('PTERODACTYL_API_KEY', '')
WEB_USERNAME = os.getenv('WEB_USERNAME', 'admin')
WEB_PASSWORD = os.getenv('WEB_PASSWORD', 'changeme')

# Active WebSocket connections for console streaming
active_console_connections = {}

# Player query config
GAME_HOST_OVERRIDE = os.getenv('GAME_HOST_OVERRIDE', '')  # Force a host for MC pings (e.g. if console runs off-host)
PLAYER_CACHE_TTL = 15   # seconds between SLP re-queries per server
ALLOC_CACHE_TTL = 60    # seconds between allocation lookups per server

player_cache = {}   # server_id -> {'data': {...}, 'fetched': float}
alloc_cache = {}    # server_id -> {'alloc': (ip, port), 'fetched': float}

# Player activity tracking (join/leave log, play duration, last seen)
TRACK_POLL_SEC = int(os.environ.get('TRACK_POLL_SEC', '5'))  # background SLP sweep interval
TRACK_LOG_MAX = 2000         # max log events kept per server (long-term history)
TRACK_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'player_log.json')
MC_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mc_servers.json')
SERVER_LIST_TTL = 60         # seconds between /api/client refreshes

tracker_lock = threading.Lock()
player_tracker = {}   # server_id -> {'online': {name: joined_ts}, 'last_seen': {name: ts}, 'log': [...]}
known_servers = {'fetched': 0, 'ids': []}
mc_servers_seen = set()  # only keep polling servers that answered SLP at least once

# API Headers
headers = {
    'Authorization': f'Bearer {PTERODACTYL_API_KEY}',
    'Accept': 'application/json',
    'Content-Type': 'application/json'
}

def check_auth():
    """Check if user is authenticated"""
    return session.get('authenticated', False)

@app.route('/health')
def health():
    """Health check endpoint for monitoring"""
    return jsonify({
        'status': 'healthy',
        'service': 'pterodactyl-web-console',
        'timestamp': datetime.now().isoformat()
    }), 200

@app.route('/api/status')
def api_status():
    """API status check"""
    try:
        # Test Pterodactyl API connection
        response = requests.get(f'{PTERODACTYL_URL}/api/client', headers=headers, timeout=5)
        api_working = response.status_code == 200
    except Exception as e:
        logger.error(f"API check failed: {e}")
        api_working = False
    
    return jsonify({
        'web_console': 'running',
        'pterodactyl_api': 'connected' if api_working else 'disconnected',
        'panel_url': PTERODACTYL_URL
    }), 200

@app.route('/')
def index():
    """Main dashboard"""
    if not check_auth():
        return redirect(url_for('login'))
    return render_template('dashboard.html')

@app.route('/login', methods=['GET', 'POST'])
def login():
    """Login page"""
    if request.method == 'POST':
        username = request.form.get('username')
        password = request.form.get('password')
        
        if username == WEB_USERNAME and password == WEB_PASSWORD:
            session['authenticated'] = True
            return redirect(url_for('index'))
        else:
            return render_template('login.html', error='Invalid credentials')
    
    return render_template('login.html')

@app.route('/logout')
def logout():
    """Logout"""
    session.clear()
    return redirect(url_for('login'))

@app.route('/api/servers')
def get_servers():
    """Get all servers"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    try:
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client',
            headers=headers
        )
        
        if response.status_code == 200:
            return jsonify(response.json())
        else:
            return jsonify({'error': 'Failed to fetch servers'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/status')
def get_server_status(server_id):
    """Get server status"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    try:
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/resources',
            headers=headers
        )
        
        if response.status_code == 200:
            return jsonify(response.json())
        else:
            return jsonify({'error': 'Failed to fetch status'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/power', methods=['POST'])
def server_power(server_id):
    """Send power action to server"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    action = request.json.get('action')
    
    try:
        response = requests.post(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/power',
            headers=headers,
            json={'signal': action}
        )
        
        if response.status_code == 204:
            return jsonify({'success': True})
        else:
            return jsonify({'error': 'Failed to send power action'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/command', methods=['POST'])
def send_command(server_id):
    """Send console command"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    command = request.json.get('command')
    
    try:
        response = requests.post(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/command',
            headers=headers,
            json={'command': command}
        )
        
        if response.status_code == 204:
            return jsonify({'success': True})
        else:
            return jsonify({'error': 'Failed to send command'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

def _pack_varint(value):
    """Encode an int as a Minecraft VarInt"""
    out = b''
    v = value & 0xFFFFFFFF
    while True:
        byte = v & 0x7F
        v >>= 7
        out += bytes([byte | 0x80]) if v else bytes([byte])
        if not v:
            return out


def _read_varint(f):
    """Read a VarInt from a socket file"""
    num = 0
    for i in range(5):
        byte = f.read(1)
        if not byte:
            raise IOError('Connection closed while reading VarInt')
        num |= (byte[0] & 0x7F) << (7 * i)
        if not byte[0] & 0x80:
            return num
    raise IOError('VarInt too long')


def query_minecraft_status(host, port, timeout=3):
    """Minecraft Server List Ping. Returns the decoded status JSON dict."""
    handshake = (
        b'\x00'
        + _pack_varint(767)
        + _pack_varint(len(host)) + host.encode()
        + struct.pack('>H', int(port))
        + b'\x01'
    )
    handshake = _pack_varint(len(handshake)) + handshake

    with socket.create_connection((host, int(port)), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(handshake + b'\x01\x00')
        f = sock.makefile('rb')
        _read_varint(f)  # packet length
        if _read_varint(f) != 0:
            raise IOError('Unexpected SLP packet id')
        return json_lib.loads(f.read(_read_varint(f)))


def get_server_allocations(server_id):
    """Get all of a server's allocations [(ip, port)...] from Pterodactyl, cached."""
    cached = alloc_cache.get(server_id)
    if cached and time.time() - cached['fetched'] < ALLOC_CACHE_TTL:
        return cached['allocs']

    allocs = []
    try:
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}',
            headers=headers,
            timeout=10
        )
        if response.status_code == 200:
            data = response.json().get('attributes', {}).get(
                'relationships', {}).get('allocations', {}).get('data', [])
            default_first = sorted(
                data,
                key=lambda a: not a.get('attributes', {}).get('is_default', False)
            )
            allocs = [
                (a['attributes'].get('ip'), a['attributes'].get('port'))
                for a in default_first
            ]
    except requests.RequestException as e:
        logger.debug(f"Allocation lookup failed for {server_id}: {e}")

    alloc_cache[server_id] = {'allocs': allocs, 'fetched': time.time()}
    return allocs


def fetch_server_players(server_id):
    """Query a server's Minecraft status and normalize the player data.

    Tries every allocation (default first) until one answers SLP - the
    default allocation isn't always the game port.
    """
    allocs = get_server_allocations(server_id)
    if not allocs:
        return {'status': 'no_allocation', 'online': 0, 'max': 0, 'players': []}

    status = None
    last_err = None
    ping_ms = None
    for ip, port in allocs:
        host = GAME_HOST_OVERRIDE or (ip if ip not in ('0.0.0.0', '::', '') else '127.0.0.1')
        try:
            t0 = time.time()
            status = query_minecraft_status(host, port)
            ping_ms = round((time.time() - t0) * 1000)
            break
        except Exception as e:
            last_err = e

    if status is None:
        raise IOError(f"SLP failed on all {len(allocs)} allocations: {last_err}")

    players = status.get('players', {})
    names = [p.get('name', '') for p in players.get('sample', []) if p.get('name')]
    uuids = {p['name']: p.get('id') for p in players.get('sample', []) if p.get('name')}
    motd = status.get('description', '')
    if isinstance(motd, dict):
        motd = motd.get('text', '')

    # Modlist - Forge servers advertise it in the ping response
    mods = []
    for m in (status.get('modinfo') or {}).get('modList', []) or []:
        mods.append({'id': m.get('modid') or m.get('modId') or '?', 'version': m.get('version', '')})
    for m in (status.get('forgeData') or {}).get('mods', []) or []:
        mods.append({'id': m.get('modId', '?'), 'version': m.get('modmarker', '')})

    return {
        'status': 'online',
        'online': players.get('online', 0),
        'max': players.get('max', 0),
        'players': names,
        'uuids': uuids,
        'names_limited': players.get('online', 0) > len(names),
        'version': status.get('version', {}).get('name', ''),
        'motd': motd,
        'ping_ms': ping_ms,
        'mods': mods
    }


# ---------- player activity tracking ----------

def load_tracker():
    """Load persisted player activity from disk."""
    global player_tracker
    try:
        with open(TRACK_FILE, 'r') as f:
            player_tracker = json_lib.load(f)
        logger.info(f"Loaded player activity for {len(player_tracker)} servers")
    except (IOError, ValueError):
        player_tracker = {}
    rebuild_stats()
    try:
        with open(MC_FILE, 'r') as f:
            mc_servers_seen.update(json_lib.load(f))
    except (IOError, ValueError):
        pass  # no saved MC server list yet


def rebuild_stats():
    """Rebuild per-player lifetime stats by replaying the stored event log.

    Self-healing: fills in joins/first_seen/total_seconds for history that
    predates the stats feature, and repairs any drift after crashes.
    """
    with tracker_lock:
        for t in player_tracker.values():
            stats = {}
            for ev in t.get('log', []):
                name = ev.get('name')
                if not name:
                    continue
                st = stats.setdefault(name, {'joins': 0, 'total_seconds': 0, 'first_seen': ev.get('ts')})
                if ev.get('event') == 'join':
                    st['joins'] += 1
                    if ev.get('ts'):
                        st['first_seen'] = min(st['first_seen'], ev['ts'])
                elif ev.get('event') == 'leave':
                    st['total_seconds'] += ev.get('session_seconds', 0)
            t['stats'] = stats


def save_mc_servers():
    """Persist the set of servers that have answered a Minecraft ping."""
    try:
        tmp = MC_FILE + '.tmp'
        with open(tmp, 'w') as f:
            json_lib.dump(sorted(mc_servers_seen), f)
        os.replace(tmp, MC_FILE)
    except IOError as e:
        logger.warning(f"Could not save MC server list: {e}")


def save_tracker():
    """Persist player activity to disk."""
    try:
        tmp = TRACK_FILE + '.tmp'
        with open(tmp, 'w') as f:
            json_lib.dump(player_tracker, f)
        os.replace(tmp, TRACK_FILE)
    except IOError as e:
        logger.warning(f"Could not save player log: {e}")


def update_tracker(server_id, names):
    """Record joins/leaves for a server. names=None means server unreachable."""
    now = time.time()
    names = set(names) if names is not None else set()

    with tracker_lock:
        t = player_tracker.setdefault(server_id, {'online': {}, 'last_seen': {}, 'log': [], 'stats': {}})
        stats = t.setdefault('stats', {})
        online = t['online']
        changed = False

        for name in names:
            if name not in online:
                online[name] = now
                st = stats.setdefault(name, {'joins': 0, 'total_seconds': 0, 'first_seen': now})
                st['joins'] = st.get('joins', 0) + 1
                st.setdefault('first_seen', now)
                t['log'].append({'name': name, 'event': 'join', 'ts': now})
                changed = True
            t['last_seen'][name] = now

        for name in list(online):
            if name not in names:
                session = round(now - online.pop(name))
                stats.setdefault(name, {'joins': 0, 'total_seconds': 0, 'first_seen': now})
                stats[name]['total_seconds'] = stats[name].get('total_seconds', 0) + session
                t['log'].append({
                    'name': name, 'event': 'leave', 'ts': now,
                    'session_seconds': session
                })
                changed = True

        # co-play tracking: everyone online together right now
        if len(names) >= 2:
            for n in names:
                stats.setdefault(n, {'joins': 0, 'total_seconds': 0, 'first_seen': now})
                stats[n]['last_together'] = now

        if len(t['log']) > TRACK_LOG_MAX:
            t['log'] = t['log'][-TRACK_LOG_MAX:]

        if changed:
            save_tracker()


def get_tracked_servers():
    """Return the list of server ids to sweep, refreshing from the API periodically."""
    if time.time() - known_servers['fetched'] > SERVER_LIST_TTL:
        try:
            r = requests.get(f'{PTERODACTYL_URL}/api/client', headers=headers, timeout=10)
            if r.status_code == 200:
                known_servers['ids'] = [
                    s['attributes']['identifier'] for s in r.json().get('data', [])
                ]
                known_servers['fetched'] = time.time()
        except requests.RequestException as e:
            logger.debug(f"Server list refresh failed: {e}")
    return known_servers['ids']


def player_tracker_loop():
    """Background sweep: SLP every known MC server and record join/leave events."""
    while True:
        for sid in get_tracked_servers():
            try:
                data = fetch_server_players(sid)
            except Exception as e:
                logger.debug(f"Tracker sweep: {sid} unreachable: {e}")
                continue  # unreachable / not a MC server - skip this tick
            if data['status'] == 'online':
                if sid not in mc_servers_seen:
                    mc_servers_seen.add(sid)
                    save_mc_servers()
                update_tracker(sid, data['players'])
            else:
                update_tracker(sid, [])
        time.sleep(TRACK_POLL_SEC)


def players_data(server_id):
    """Return cached-or-fresh player data dict for a server, plus activity."""
    cached = player_cache.get(server_id)
    if cached and time.time() - cached['fetched'] < PLAYER_CACHE_TTL:
        data = cached['data']
    else:
        try:
            data = fetch_server_players(server_id)
        except Exception as e:
            logger.debug(f"Player query failed for {server_id}: {e}")
            data = {'status': 'offline', 'online': 0, 'max': 0, 'players': []}
        player_cache[server_id] = {'data': data, 'fetched': time.time()}

    # Merge in tracked activity (join times, sessions, lifetime stats)
    with tracker_lock:
        t = player_tracker.get(server_id, {'online': {}, 'last_seen': {}, 'log': [], 'stats': {}})
        online_map = dict(t['online'])
        log_tail = t['log'][-50:]
        last_seen = dict(t['last_seen'])
        raw_stats = dict(t.get('stats', {}))

    now = time.time()
    data = dict(data)
    data['player_details'] = [
        {'name': n, 'joined': online_map.get(n), 'seconds': round(now - online_map[n]) if n in online_map else None}
        for n in data.get('players', [])
    ]
    data['log'] = log_tail
    data['last_seen'] = last_seen
    data['is_mc'] = server_id in mc_servers_seen

    # Playtime today per player: completed sessions since local midnight + active
    lt = time.localtime(now)
    day_start = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))
    today_secs = {}
    for ev in t.get('log', []):
        if ev.get('ts', 0) >= day_start and ev.get('session_seconds'):
            today_secs[ev['name']] = today_secs.get(ev['name'], 0) + ev['session_seconds']
    for name, joined_at in online_map.items():
        today_secs[name] = today_secs.get(name, 0) + round(now - max(joined_at, day_start))

    # Activity heatmap: play-seconds + distinct players per (weekday, hour), Mon=0
    grid = [[0] * 24 for _ in range(7)]
    pgrid = [[set() for _ in range(24)] for _ in range(7)]
    sessions = []
    open_joins = {}
    for ev in t.get('log', []):
        if ev.get('event') == 'join' and ev.get('ts'):
            open_joins[ev['name']] = ev['ts']
        elif ev.get('event') == 'leave' and ev.get('name') in open_joins:
            sessions.append((open_joins.pop(ev['name']), ev['ts'], ev['name']))
    for name, jt in online_map.items():
        sessions.append((jt, now, name))
    months = {}
    for a, b, name in sessions:
        cur = a
        while cur < b:
            lt = time.localtime(cur)
            nxt = (cur // 3600 + 1) * 3600
            seg = int(min(nxt, b) - cur)
            grid[lt.tm_wday][lt.tm_hour] += seg
            pgrid[lt.tm_wday][lt.tm_hour].add(name)
            mk = '%04d-%02d' % (lt.tm_year, lt.tm_mon)
            mg = months.get(mk)
            if mg is None:
                mg = months[mk] = ([[0] * 24 for _ in range(7)],
                                   [[set() for _ in range(24)] for _ in range(7)])
            mg[0][lt.tm_wday][lt.tm_hour] += seg
            mg[1][lt.tm_wday][lt.tm_hour].add(name)
            cur = nxt
    data['heatmap'] = grid
    data['heatmap_players'] = [[sorted(s) for s in row] for row in pgrid]
    data['heatmap_months'] = {
        mk: {'secs': mg[0], 'players': [[sorted(s) for s in row] for row in mg[1]]}
        for mk, mg in months.items()
    }

    # Lifetime stats per player - active session counted into total_seconds
    data['stats'] = {
        name: {
            'joins': st.get('joins', 0),
            'first_seen': st.get('first_seen'),
            'last_seen': last_seen.get(name),
            'total_seconds': st.get('total_seconds', 0) + (round(now - online_map[name]) if name in online_map else 0),
            'today_seconds': today_secs.get(name, 0),
            'last_together': st.get('last_together')
        }
        for name, st in raw_stats.items()
    }
    return data


@app.route('/api/servers/<server_id>/players')
def get_players(server_id):
    """Get online player count/names via Minecraft Server List Ping"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    return jsonify(players_data(server_id))


@app.route('/api/public/players/<server_id>')
def get_players_public(server_id):
    """Unauthenticated player query for the panel-injected widget.

    Exposes only online count + visible player names - nothing sensitive.
    CORS is open so the Pterodactyl panel page (different origin) can call it.
    """
    resp = jsonify(players_data(server_id))
    resp.headers['Access-Control-Allow-Origin'] = '*'
    return resp


@app.route('/api/public/players/<server_id>/log')
def get_players_log_public(server_id):
    """Join/leave history and last-seen times for the panel widget."""
    with tracker_lock:
        t = player_tracker.get(server_id, {'online': {}, 'last_seen': {}, 'log': []})
        data = {
            'log': t['log'][-50:],
            'last_seen': t['last_seen'],
            'online': list(t['online'].keys())
        }
    resp = jsonify(data)
    resp.headers['Access-Control-Allow-Origin'] = '*'
    return resp

@app.route('/api/system/stats')
def get_system_stats():
    """Get system-wide statistics including GPU"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    try:
        import psutil
        
        # CPU Stats
        cpu_percent = psutil.cpu_percent(interval=1, percpu=True)
        cpu_freq = psutil.cpu_freq()
        
        # Memory Stats
        memory = psutil.virtual_memory()
        
        # Disk Stats
        disk = psutil.disk_usage('/')
        
        # Network Stats
        net_io = psutil.net_io_counters()
        
        stats = {
            'cpu': {
                'percent': round(sum(cpu_percent) / len(cpu_percent), 1),
                'cores': cpu_percent,
                'frequency': round(cpu_freq.current, 0) if cpu_freq else 0,
                'count': psutil.cpu_count()
            },
            'memory': {
                'total': memory.total,
                'used': memory.used,
                'percent': memory.percent,
                'available': memory.available
            },
            'disk': {
                'total': disk.total,
                'used': disk.used,
                'free': disk.free,
                'percent': disk.percent
            },
            'network': {
                'bytes_sent': net_io.bytes_sent,
                'bytes_recv': net_io.bytes_recv,
                'packets_sent': net_io.packets_sent,
                'packets_recv': net_io.packets_recv
            }
        }
        
        # Try to get GPU stats (NVIDIA)
        try:
            import subprocess
            nvidia_smi = subprocess.check_output(
                ['nvidia-smi', '--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
                encoding='utf-8'
            )
            
            gpus = []
            for line in nvidia_smi.strip().split('\n'):
                parts = [p.strip() for p in line.split(',')]
                if len(parts) >= 6:
                    gpus.append({
                        'index': int(parts[0]),
                        'name': parts[1],
                        'temperature': int(parts[2]),
                        'utilization': int(parts[3]),
                        'memory_used': int(parts[4]),
                        'memory_total': int(parts[5])
                    })
            
            stats['gpu'] = {
                'available': True,
                'count': len(gpus),
                'devices': gpus
            }
        except:
            stats['gpu'] = {
                'available': False,
                'count': 0,
                'devices': []
            }
        
        return jsonify(stats)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/metrics')
def get_server_metrics(server_id):
    """Get detailed server metrics"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    try:
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/resources',
            headers=headers
        )
        
        if response.status_code == 200:
            data = response.json()
            resources = data.get('attributes', {}).get('resources', {})
            
            metrics = {
                'cpu': {
                    'current': resources.get('cpu_absolute', 0),
                    'limit': 100  # Would need to get from server limits
                },
                'memory': {
                    'current': resources.get('memory_bytes', 0),
                    'limit': resources.get('memory_limit_bytes', 0)
                },
                'disk': {
                    'current': resources.get('disk_bytes', 0),
                    'limit': resources.get('disk_limit_bytes', 0)
                },
                'network': {
                    'rx': resources.get('network_rx_bytes', 0),
                    'tx': resources.get('network_tx_bytes', 0)
                },
                'uptime': resources.get('uptime', 0),
                'state': data.get('attributes', {}).get('current_state', 'unknown')
            }
            
            return jsonify(metrics)
        else:
            return jsonify({'error': 'Failed to fetch metrics'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/files')
def list_files(server_id):
    """List files in server directory"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    path = request.args.get('path', '/')
    
    try:
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/files/list',
            headers=headers,
            params={'directory': path}
        )
        
        if response.status_code == 200:
            return jsonify(response.json())
        else:
            return jsonify({'error': 'Failed to list files'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/files/content')
def get_file_content(server_id):
    """Get file content"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    file_path = request.args.get('file')
    
    try:
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/files/contents',
            headers=headers,
            params={'file': file_path}
        )
        
        if response.status_code == 200:
            return response.text
        else:
            return jsonify({'error': 'Failed to read file'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/servers/<server_id>/files/save', methods=['POST'])
def save_file(server_id):
    """Save file content"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    file_path = request.json.get('file')
    content = request.json.get('content')
    
    try:
        response = requests.post(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/files/write',
            headers=headers,
            params={'file': file_path},
            data=content
        )
        
        if response.status_code == 204:
            return jsonify({'success': True})
        else:
            return jsonify({'error': 'Failed to save file'}), 500
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/schedules', methods=['GET'])
def get_schedules():
    """Get all scheduled tasks"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    # For now, return from a simple JSON file or database
    # This would need to be implemented with actual storage
    try:
        import json
        import os
        schedule_file = 'schedules.json'
        if os.path.exists(schedule_file):
            with open(schedule_file, 'r') as f:
                schedules = json.load(f)
            return jsonify(schedules)
        else:
            return jsonify([])
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/schedules', methods=['POST'])
def create_schedule():
    """Create a new scheduled task"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    schedule_data = request.json
    
    try:
        import json
        import os
        schedule_file = 'schedules.json'
        
        schedules = []
        if os.path.exists(schedule_file):
            with open(schedule_file, 'r') as f:
                schedules = json.load(f)
        
        schedule_data['id'] = len(schedules) + 1
        schedules.append(schedule_data)
        
        with open(schedule_file, 'w') as f:
            json.dump(schedules, f, indent=2)
        
        return jsonify({'success': True, 'schedule': schedule_data})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/schedules/<int:schedule_id>', methods=['DELETE'])
def delete_schedule(schedule_id):
    """Delete a scheduled task"""
    if not check_auth():
        return jsonify({'error': 'Unauthorized'}), 401
    
    try:
        import json
        import os
        schedule_file = 'schedules.json'
        
        if os.path.exists(schedule_file):
            with open(schedule_file, 'r') as f:
                schedules = json.load(f)
            
            schedules = [s for s in schedules if s.get('id') != schedule_id]
            
            with open(schedule_file, 'w') as f:
                json.dump(schedules, f, indent=2)
        
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@socketio.on('connect')
def handle_connect():
    """Handle WebSocket connection"""
    if not check_auth():
        return False
    emit('connected', {'message': 'Connected to server'})
    logger.info(f"Client connected: {request.sid}")

@socketio.on('disconnect')
def handle_disconnect():
    """Handle WebSocket disconnection"""
    # Clean up any active console connections for this client
    if request.sid in active_console_connections:
        ws = active_console_connections[request.sid]
        try:
            ws.close()
        except:
            pass
        del active_console_connections[request.sid]
    logger.info(f"Client disconnected: {request.sid}")

@socketio.on('subscribe_console')
def handle_subscribe_console(data):
    """Subscribe to server console output"""
    if not check_auth():
        return False
    
    server_id = data.get('server_id')
    if not server_id:
        emit('console_error', {'error': 'No server_id provided'})
        return
    
    logger.info(f"Client {request.sid} subscribing to console for server {server_id}")
    
    try:
        # Get WebSocket credentials from Pterodactyl API
        response = requests.get(
            f'{PTERODACTYL_URL}/api/client/servers/{server_id}/websocket',
            headers=headers
        )
        
        if response.status_code != 200:
            emit('console_error', {'error': 'Failed to get WebSocket credentials'})
            return
        
        ws_data = response.json().get('data', {})
        ws_url = ws_data.get('socket')
        ws_token = ws_data.get('token')
        
        if not ws_url or not ws_token:
            emit('console_error', {'error': 'Invalid WebSocket credentials'})
            return
        
        # Start WebSocket connection in a separate thread
        thread = threading.Thread(
            target=connect_to_pterodactyl_console,
            args=(server_id, ws_url, ws_token, request.sid)
        )
        thread.daemon = True
        thread.start()
        
        emit('console_subscribed', {'server_id': server_id})
        
    except Exception as e:
        logger.error(f"Error subscribing to console: {e}")
        emit('console_error', {'error': str(e)})

@socketio.on('send_console_command')
def handle_console_command(data):
    """Send command to server console via WebSocket"""
    if not check_auth():
        return False
    
    server_id = data.get('server_id')
    command = data.get('command')
    
    if not server_id or not command:
        emit('console_error', {'error': 'Missing server_id or command'})
        return
    
    # Get the active WebSocket connection for this client
    if request.sid in active_console_connections:
        ws = active_console_connections[request.sid]
        try:
            # Send command through WebSocket
            ws.send(json_lib.dumps({
                'event': 'send command',
                'args': [command]
            }))
            logger.info(f"Sent command to {server_id}: {command}")
        except Exception as e:
            logger.error(f"Error sending command: {e}")
            emit('console_error', {'error': str(e)})
    else:
        # Fallback to REST API if WebSocket not available
        try:
            response = requests.post(
                f'{PTERODACTYL_URL}/api/client/servers/{server_id}/command',
                headers=headers,
                json={'command': command}
            )
            if response.status_code == 204:
                emit('console_output', {'output': f'> {command}\n'})
            else:
                emit('console_error', {'error': 'Failed to send command'})
        except Exception as e:
            logger.error(f"Error sending command via API: {e}")
            emit('console_error', {'error': str(e)})

def connect_to_pterodactyl_console(server_id, ws_url, ws_token, client_sid):
    """Connect to Pterodactyl's WebSocket for real-time console output"""
    
    def on_message(ws, message):
        try:
            data = json_lib.loads(message)
            event = data.get('event')
            
            if event == 'console output':
                # Forward console output to the client
                args = data.get('args', [])
                if args:
                    output = args[0]
                    socketio.emit('console_output', {
                        'server_id': server_id,
                        'output': output
                    }, room=client_sid)
            
            elif event == 'status':
                # Forward status updates
                status = data.get('args', [None])[0]
                socketio.emit('server_status', {
                    'server_id': server_id,
                    'status': status
                }, room=client_sid)
            
            elif event == 'stats':
                # Forward resource stats
                stats = data.get('args', [{}])[0]
                socketio.emit('server_stats', {
                    'server_id': server_id,
                    'stats': stats
                }, room=client_sid)
                
        except Exception as e:
            logger.error(f"Error processing WebSocket message: {e}")
    
    def on_error(ws, error):
        logger.error(f"WebSocket error for {server_id}: {error}")
        socketio.emit('console_error', {
            'server_id': server_id,
            'error': str(error)
        }, room=client_sid)
    
    def on_close(ws, close_status_code, close_msg):
        logger.info(f"WebSocket closed for {server_id}")
        if client_sid in active_console_connections:
            del active_console_connections[client_sid]
        socketio.emit('console_disconnected', {
            'server_id': server_id
        }, room=client_sid)
    
    def on_open(ws):
        logger.info(f"WebSocket opened for {server_id}")
        # Authenticate with the token
        ws.send(json_lib.dumps({
            'event': 'auth',
            'args': [ws_token]
        }))
        # Request console logs
        ws.send(json_lib.dumps({
            'event': 'send logs',
            'args': [None]
        }))
    
    try:
        # Create WebSocket connection
        # Use the panel URL as origin since it's already in Wings' allowed_origins
        ws = websocket.WebSocketApp(
            ws_url,
            on_open=on_open,
            on_message=on_message,
            on_error=on_error,
            on_close=on_close
        )
        
        # Store the connection
        active_console_connections[client_sid] = ws
        
        # Run WebSocket connection with origin header
        # Pass origin in run_forever which is the correct way for websocket-client
        ws.run_forever(
            origin='https://panel.cloudmc.online',
            host='wings.cloudmc.online'
        )
        
    except Exception as e:
        logger.error(f"Error connecting to Pterodactyl WebSocket: {e}")
        socketio.emit('console_error', {
            'server_id': server_id,
            'error': str(e)
        }, room=client_sid)

load_tracker()
threading.Thread(target=player_tracker_loop, daemon=True).start()

if __name__ == '__main__':
    port = int(os.getenv('PORT', 8080))
    logger.info(f"🚀 Starting Pterodactyl Web Console on port {port}")
    logger.info(f"🔗 Panel URL: {PTERODACTYL_URL}")
    logger.info(f"🌐 Access at: http://0.0.0.0:{port}")
    
    try:
        socketio.run(app, host='0.0.0.0', port=port, debug=False, allow_unsafe_werkzeug=True)
    except Exception as e:
        logger.error(f"❌ Failed to start server: {e}")
        raise
