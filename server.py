#!/usr/bin/env python3
"""
Savage DRX — Hardened Localhost Game Server for macOS.

Serves the standalone WebGL2 RTSS client strictly on 127.0.0.1 with strict
Content-Security-Policy, path-boundary validation, rate limiting, and HTTP
method allow-listing.

TODO(security): This standalone offline macOS client deliberately omits user
accounts, passwords, OAuth/MFA, database connections, and file uploads. If
extended to hosted multiplayer with accounts in the future, add TLS 1.3,
Argon2 password hashing, OAuth2/MFA, HttpOnly/__Host- session cookies with CSRF
tokens, and parameterized SQL queries over mTLS.
"""

from __future__ import annotations

import argparse
import base64
import collections
import concurrent.futures
import hashlib
import http.server
import io
import json
import math
import mimetypes
import os
import re
import secrets
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib


def clamp(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))

HOST = "127.0.0.1"
DEFAULT_PORT = 8765
CLOUD_BRIDGE_MODE = os.environ.get("SAVAGE_CLOUD_BRIDGE", "").strip() == "1"
CLOUD_AUTH_TTL_SEC = 43200.0
_CLOUD_AUTH_LOCK = threading.Lock()
_CLOUD_AUTH_SESSIONS: dict[str, dict[str, object]] = {}


def _get_allowed_origins(port: int) -> tuple[str, ...]:
    origins = [f"http://127.0.0.1:{port}", f"http://localhost:{port}"]
    raw_extra = os.environ.get("SAVAGE_ALLOWED_ORIGIN", "").strip()
    if raw_extra:
        for item in raw_extra.split(","):
            cand = item.strip().rstrip("/")
            if cand and cand != "*" and (cand.startswith("https://") or cand.startswith("http://127.0.0.1:") or cand.startswith("http://localhost:")):
                if cand not in origins:
                    origins.append(cand)
    return tuple(origins)


def _parse_cookie_sid(cookie_header: str) -> str:
    if not cookie_header:
        return ""
    for part in cookie_header.split(";"):
        k, _, v = part.strip().partition("=")
        if k in ("__Secure-drx_sid", "drx_sid"):
            val = v.strip()
            if len(val) == 64 and all(c in "0123456789abcdef" for c in val):
                return val
    return ""


def _cloud_auth_raw(sid: str) -> dict[str, object]:
    if not sid:
        return {"uid": 0, "proof": "", "username": "", "displayName": "", "remember": False}
    now = time.time()
    with _CLOUD_AUTH_LOCK:
        sess = _CLOUD_AUTH_SESSIONS.get(sid)
        if not sess or float(sess.get("expiresAt") or 0.0) < now:
            _CLOUD_AUTH_SESSIONS.pop(sid, None)
            return {"uid": 0, "proof": "", "username": "", "displayName": "", "remember": False}
        return dict(sess)


def _cloud_auth_public(sid: str) -> dict[str, object]:
    raw = _cloud_auth_raw(sid)
    uid = int(raw.get("uid") or 0)
    proof = str(raw.get("proof") or "")
    return {
        "loggedIn": bool(uid > 0 and proof),
        "authenticated": bool(uid > 0 and proof),
        "uid": uid,
        "username": str(raw.get("username") or ""),
        "displayName": str(raw.get("displayName") or ""),
        "remember": False,
    }


def _cloud_auth_login(username: str, password: str) -> tuple[dict[str, object], str | None]:
    user = str(username or "").strip()
    pwd = str(password or "")
    if not user or not pwd:
        return ({"ok": False, "error": "Username/email and password are required."}, None)
    token = base64.b64encode(f"{user}:{pwd}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(DRX_METASERVER_URL + "user/login", data=b"{}", method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Basic {token}")
    req.add_header("User-Agent", "SavageDRX-WebGL2-Bridge/1.0")
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=8.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        uid = int(data.get("id") or 0)
        proof = str(data.get("proof") or "")
        disp = str(data.get("display_name") or user)
        if uid <= 0 or not proof:
            return ({"ok": False, "error": "Invalid login response from DRX metaserver."}, None)
        sid = secrets.token_hex(32)
        now = time.time()
        with _CLOUD_AUTH_LOCK:
            if len(_CLOUD_AUTH_SESSIONS) > 512:
                expired = [k for k, v in _CLOUD_AUTH_SESSIONS.items() if float(v.get("expiresAt") or 0.0) < now]
                for k in expired:
                    _CLOUD_AUTH_SESSIONS.pop(k, None)
            _CLOUD_AUTH_SESSIONS[sid] = {
                "uid": uid,
                "proof": proof,
                "username": user,
                "displayName": disp,
                "remember": False,
                "refreshedAt": now,
                "expiresAt": now + CLOUD_AUTH_TTL_SEC,
            }
        return ({"ok": True, **_cloud_auth_public(sid)}, sid)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return ({"ok": False, "error": "Invalid username or password."}, None)
        return ({"ok": False, "error": f"DRX metaserver HTTP {exc.code}."}, None)
    except Exception:
        return ({"ok": False, "error": "Unable to contact DRX metaserver."}, None)


def _cloud_auth_logout(sid: str) -> dict[str, object]:
    if sid:
        with _CLOUD_AUTH_LOCK:
            _CLOUD_AUTH_SESSIONS.pop(sid, None)
    return {"ok": True, "authenticated": False, "uid": 0, "username": "", "displayName": "", "remember": False}


BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_ROOT = os.path.realpath(os.path.join(BASE_DIR, "public"))

DRX_AUTH_FILE = os.path.join(os.path.expanduser("~"), ".savage_drx_auth.json")
DRX_KEYCHAIN_SERVICE = "com.savagedrx.client.auth"
DRX_AUTH_REFRESH_INTERVAL_SEC = 7200.0
DRX_METASERVER_URL = "https://api.savagedrx.com/metaserver/v1/"
_DRX_AUTH: dict[str, object] = {
    "uid": 0,
    "proof": "",
    "username": "",
    "displayName": "",
    "remember": False,
    "refreshedAt": 0.0,
}


def _keychain_save_password(username: str, password: str) -> bool:
    if sys.platform != "darwin" or not username or not password:
        return False
    try:
        res = subprocess.run(
            [
                "/usr/bin/security",
                "add-generic-password",
                "-U",
                "-s",
                DRX_KEYCHAIN_SERVICE,
                "-a",
                username,
                "-w",
                password,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5.0,
            check=False,
        )
        return res.returncode == 0
    except Exception:
        return False


def _keychain_get_password(username: str) -> str:
    if sys.platform != "darwin" or not username:
        return ""
    try:
        res = subprocess.run(
            [
                "/usr/bin/security",
                "find-generic-password",
                "-s",
                DRX_KEYCHAIN_SERVICE,
                "-a",
                username,
                "-w",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=5.0,
            check=False,
        )
        if res.returncode == 0:
            return res.stdout.decode("utf-8", errors="ignore").strip("\r\n")
    except Exception:
        pass
    return ""


def _keychain_delete_password(username: str) -> None:
    if sys.platform != "darwin" or not username:
        return
    try:
        subprocess.run(
            [
                "/usr/bin/security",
                "delete-generic-password",
                "-s",
                DRX_KEYCHAIN_SERVICE,
                "-a",
                username,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5.0,
            check=False,
        )
    except Exception:
        pass


def _load_drx_auth() -> None:
    try:
        if os.path.exists(DRX_AUTH_FILE):
            with open(DRX_AUTH_FILE, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict) and data.get("uid") and data.get("proof"):
                _DRX_AUTH["uid"] = int(data["uid"])
                _DRX_AUTH["proof"] = str(data["proof"])
                _DRX_AUTH["username"] = str(data.get("username") or "")
                _DRX_AUTH["displayName"] = str(data.get("displayName") or data.get("username") or "")
                _DRX_AUTH["remember"] = bool(data.get("remember"))
                _DRX_AUTH["refreshedAt"] = float(data.get("refreshedAt") or 0.0)
    except Exception:
        pass


def _save_drx_auth() -> None:
    try:
        fd = os.open(DRX_AUTH_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(_DRX_AUTH, fh)
    except OSError:
        pass


def get_drx_auth_public() -> dict[str, object]:
    uid = int(_DRX_AUTH.get("uid") or 0)
    proof = str(_DRX_AUTH.get("proof") or "")
    return {
        "loggedIn": bool(uid > 0 and proof),
        "uid": uid,
        "username": str(_DRX_AUTH.get("username") or ""),
        "displayName": str(_DRX_AUTH.get("displayName") or ""),
        "remember": bool(_DRX_AUTH.get("remember")),
    }


def drx_metaserver_login(username: str, password: str, remember: bool = False) -> dict[str, object]:
    user = str(username or "").strip()
    pwd = str(password or "")
    if not user or not pwd:
        return {"ok": False, "error": "Username/email and password are required."}
    token = base64.b64encode(f"{user}:{pwd}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        DRX_METASERVER_URL + "user/login",
        data=b"{}",
        method="POST",
    )
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Basic {token}")
    req.add_header("User-Agent", "SavageDRX-WebGL2-Bridge/1.0")
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=8.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        uid = int(data.get("id") or 0)
        proof = str(data.get("proof") or "")
        disp = str(data.get("display_name") or user)
        if uid <= 0 or not proof:
            return {"ok": False, "error": "Invalid login response from DRX metaserver."}
        saved_kc = False
        if remember:
            saved_kc = _keychain_save_password(user, pwd)
        else:
            _keychain_delete_password(user)
        _DRX_AUTH["uid"] = uid
        _DRX_AUTH["proof"] = proof
        _DRX_AUTH["username"] = user
        _DRX_AUTH["displayName"] = disp
        _DRX_AUTH["remember"] = bool(remember and saved_kc)
        _DRX_AUTH["refreshedAt"] = time.time()
        _save_drx_auth()
        return {"ok": True, **get_drx_auth_public()}
    except urllib.error.HTTPError as exc:
        detail = f"HTTP {exc.code}"
        needs_verify = exc.code == 425
        try:
            body = json.loads(exc.read().decode("utf-8", errors="replace"))
            if isinstance(body, dict) and body.get("detail"):
                detail = str(body["detail"])
                if "unverified" in detail.lower():
                    needs_verify = True
        except Exception:
            pass
        return {"ok": False, "error": detail, "needsVerify": needs_verify}
    except Exception as exc:
        return {"ok": False, "error": f"Unable to reach DRX auth server: {exc}"}


def drx_refresh_auth_if_needed(force: bool = False) -> bool:
    if not _DRX_AUTH.get("remember"):
        return False
    user = str(_DRX_AUTH.get("username") or "").strip()
    if not user:
        return False
    if not force:
        age = time.time() - float(_DRX_AUTH.get("refreshedAt") or 0.0)
        if age < DRX_AUTH_REFRESH_INTERVAL_SEC and _DRX_AUTH.get("proof"):
            return True
    pwd = _keychain_get_password(user)
    if not pwd:
        return False
    res = drx_metaserver_login(user, pwd, remember=True)
    return bool(res.get("ok"))


def drx_metaserver_logout() -> dict[str, object]:
    old_user = str(_DRX_AUTH.get("username") or "").strip()
    if old_user:
        _keychain_delete_password(old_user)
    _DRX_AUTH["uid"] = 0
    _DRX_AUTH["proof"] = ""
    _DRX_AUTH["username"] = ""
    _DRX_AUTH["displayName"] = ""
    _DRX_AUTH["remember"] = False
    _DRX_AUTH["refreshedAt"] = 0.0
    try:
        if os.path.exists(DRX_AUTH_FILE):
            os.remove(DRX_AUTH_FILE)
    except OSError:
        pass
    return {"ok": True, **get_drx_auth_public()}


_load_drx_auth()

ALLOWED_METHODS = frozenset({"GET", "HEAD"})
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_WS_FRAME_BYTES = 16384
WS_IDLE_TIMEOUT_SEC = 120.0
ALLOWED_MAP_IDS = frozenset({
    "alpenglow", "alpinevalley", "battlefront_fixed", "benchmark", "borderwar",
    "bunker", "crossroads", "dryhills", "eden2", "endofdays", "glacierpeak",
    "glacierpoint", "losthills", "morning_sep", "moss", "normandy",
    "sacrificeledge", "savagegrounds1_fixed", "snowblind", "tropical",
    "tuskanflats", "winter", "xr_duel_show", "xr_duel_tutor2", "xr_skirmish",
    "xr_tutorial_b1", "xr_tutorial_h1", "blank32", "blank64", "blank96",
    "blank128", "blank192", "blank256",
})
ALLOWED_GAME_MODES = frozenset({
    "rts", "duel", "standard", "instagib", "samurai", "deathmatch", "footy", "tag", "elementary",
})
ALLOWED_FACTIONS = frozenset({"human", "beast"})
ALLOWED_ROOM_ROLES = frozenset({"spectator", "human", "beast"})
ALLOWED_COMBAT_EVENTS = frozenset({"melee", "ranged", "leap", "jump", "interrupt", "block"})
ROOM_NAME_RE = re.compile(r"^[A-Za-z0-9 _\-]{1,28}$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,32}$")

MIME_MAP = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".bin": "application/octet-stream",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".ico": "image/x-icon",
}

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self'; "
    "img-src 'self' data: blob:; "
    "connect-src 'self'; "
    "font-src 'self'; "
    "media-src 'self' data: blob:; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)


class RateLimiter:
    """Simple sliding-window per-IP rate limiter."""

    def __init__(self, max_requests: int = 1200, window_seconds: float = 10.0) -> None:
        self._max_requests = max_requests
        self._window = window_seconds
        self._lock = threading.Lock()
        self._hits: dict[str, collections.deque[float]] = collections.defaultdict(
            collections.deque
        )

    def allow(self, client_ip: str) -> bool:
        now = time.monotonic()
        with self._lock:
            q = self._hits[client_ip]
            while q and now - q[0] > self._window:
                q.popleft()
            if len(q) >= self._max_requests:
                return False
            q.append(now)
            return True


RATE_LIMITER = RateLimiter()


def _clamp_num(val: object, lo: float, hi: float, default: float = 0.0) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return default
    f = float(val)
    if not math.isfinite(f):
        return default
    return max(lo, min(hi, f))


def _sanitize_ident(val: object, fallback: str, max_len: int = 24) -> str:
    if not isinstance(val, str):
        return fallback
    cleaned = val.strip()[:max_len]
    return cleaned if SAFE_ID_RE.match(cleaned) else fallback


class WsPeerConnection:
    """Thread-safe RFC 6455 peer wrapper with token-bucket rate limiting."""

    def __init__(self, peer_id: str, session_token: str, sock: socket.socket) -> None:
        self.peer_id = peer_id
        self.session_token = session_token
        self.sock = sock
        self.write_lock = threading.Lock()
        self.room_id: str | None = None
        self.faction: str = "human"
        self.closed = False
        self._tokens = 240.0
        self._last_refill = time.monotonic()

    def allow_message(self) -> bool:
        now = time.monotonic()
        elapsed = max(0.0, now - self._last_refill)
        self._last_refill = now
        self._tokens = min(240.0, self._tokens + elapsed * 180.0)
        if self._tokens < 1.0:
            return False
        self._tokens -= 1.0
        return True

    def send_frame(self, opcode: int, payload: bytes) -> bool:
        if self.closed:
            return False
        length = len(payload)
        if length < 126:
            header = struct.pack("!BB", 0x80 | (opcode & 0x0F), length)
        elif length < 65536:
            header = struct.pack("!BBH", 0x80 | (opcode & 0x0F), 126, length)
        elif length <= 1048576:
            header = struct.pack("!BBQ", 0x80 | (opcode & 0x0F), 127, length)
        else:
            return False
        with self.write_lock:
            if self.closed:
                return False
            try:
                self.sock.sendall(header + payload)
                return True
            except OSError:
                self.closed = True
                return False

    def send_json(self, obj: dict[str, object]) -> bool:
        raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        if len(raw) > 1048576:
            return False
        return self.send_frame(0x1, raw)

    def send_close(self, code: int = 1000, reason: str = "") -> None:
        if self.closed:
            return
        body = struct.pack("!H", code) + reason.encode("utf-8")[:64]
        self.send_frame(0x8, body)
        self.closed = True


DRX_SERVER_PROTOCOL = 12
DRX_ADDR_RE = re.compile(r"^[A-Za-z0-9.\-]{1,48}(?::(\d{1,5}))?$")


def _parse_silverback_kv(raw: bytes) -> dict[str, str]:
    text = raw.lstrip(b"\xff").decode("utf-8", errors="replace")
    parts = text.split("\\")
    out: dict[str, str] = {}
    if len(parts) >= 3:
        for i in range(1, len(parts) - 1, 2):
            k = parts[i].strip()
            v = parts[i + 1].strip()
            if k:
                out[k] = v
    return out


def _parse_a2s_info(data: bytes) -> dict[str, object]:
    if len(data) < 6 or data[:5] != b"\xff\xff\xff\xff\x49":
        return {}
    pos = 6  # skip header + protocol byte

    def read_cstr() -> str:
        nonlocal pos
        end = data.find(b"\x00", pos)
        if end < 0:
            s = data[pos:].decode("utf-8", errors="replace")
            pos = len(data)
            return s
        s = data[pos:end].decode("utf-8", errors="replace")
        pos = end + 1
        return s

    name = read_cstr()
    map_name = read_cstr()
    folder = read_cstr()
    game = read_cstr()
    if pos + 2 <= len(data):
        pos += 2  # steam app id
    players = data[pos] if pos < len(data) else 0
    max_players = data[pos + 1] if pos + 1 < len(data) else 0
    return {
        "name": re.sub(r"\^(?:clan \d+\^|\d+|[a-zA-Z])", "", name).strip(),
        "map": map_name,
        "folder": folder,
        "game": game,
        "players": players,
        "max_players": max_players,
    }


def _parse_a2s_players(data: bytes) -> list[dict[str, object]]:
    if len(data) < 6 or data[:5] != b"\xff\xff\xff\xff\x44":
        return []
    count = data[5]
    pos = 6
    out: list[dict[str, object]] = []
    for _ in range(count):
        if pos >= len(data):
            break
        pos += 1  # index
        end = data.find(b"\x00", pos)
        if end < 0:
            break
        pname = data[pos:end].decode("utf-8", errors="replace")
        pos = end + 1
        score = struct.unpack_from("<i", data, pos)[0] if pos + 4 <= len(data) else 0
        pos += 8  # score (4) + duration (4)
        clean_name = re.sub(r"\^(?:clan \d+\^|\d+|[a-zA-Z])", "", pname).strip()
        if clean_name:
            out.append({"name": clean_name, "score": score})
    return out


def _probe_s2connect(host: str, port: int, timeout: float = 0.45) -> bool:
    """Send Silverback BSDSock 0xC2 S2Connect handshake and check for 0xC3 Accepted."""
    cid = secrets.randbelow(29000) + 1000
    pkt = (
        b"\x9e\x4c\x23\x00\x00\xc2S2Connect\x00"
        + struct.pack("<h", DRX_SERVER_PROTOCOL)
        + b"\x00xs2n6*2\x00"
        + struct.pack("<h", cid)
        + b"\x00"
    )
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        sock.sendto(pkt, (host, port))
        resp, _ = sock.recvfrom(4096)
        ok = len(resp) >= 6 and resp[5] == 0xC3
        if ok:
            try:
                sock.sendto(struct.pack("<IBhB", 1, 1, cid, 0x04), (host, port))
            except OSError:
                pass
        return ok
    except OSError:
        return False
    finally:
        try:
            sock.close()
        except OSError:
            pass


def probe_drx_server(addr: str, timeout: float = 0.55) -> dict[str, object]:
    """Probe a Savage DRX server via Source A2S_INFO/A2S_PLAYER + Silverback S2Connect 0xC2->0xC3."""
    clean = str(addr or "").strip()
    m = DRX_ADDR_RE.match(clean)
    if not m:
        return {
            "addr": clean,
            "reachable": False,
            "protocol": DRX_SERVER_PROTOCOL,
            "info": {},
            "message": "Invalid server address format (expected host:port)",
        }
    host, _, port_str = clean.partition(":")
    port = int(port_str) if port_str else 11235
    if port < 1 or port > 65535:
        return {
            "addr": clean,
            "reachable": False,
            "protocol": DRX_SERVER_PROTOCOL,
            "info": {},
            "message": "Invalid UDP port",
        }
    t0 = time.monotonic()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        challenge = b"\xb8\xed\xee\xfe"  # 0xFEEDEDB8 little-endian
        sock.sendto(b"\xff\xff\xff\xffTSource Engine Query\x00" + challenge, (host, port))
        data, _ = sock.recvfrom(4096)
        ping_ms = max(1, int((time.monotonic() - t0) * 1000))
        info = _parse_a2s_info(data) or _parse_silverback_kv(data)

        player_list: list[dict[str, object]] = []
        try:
            sock.sendto(b"\xff\xff\xff\xff\x55\xff\xff\xff\xff", (host, port))
            pdata, _ = sock.recvfrom(4096)
            if len(pdata) >= 9 and pdata[:5] == b"\xff\xff\xff\xff\x41":
                srv_chal = pdata[5:9]
                sock.sendto(b"\xff\xff\xff\xff\x55" + srv_chal, (host, port))
                pdata, _ = sock.recvfrom(4096)
            player_list = _parse_a2s_players(pdata)
        except OSError:
            pass

        s2_ok = _probe_s2connect(host, port, timeout=min(0.45, timeout))
        srv_name = str(info.get("name") or f"{host}:{port}")
        map_name = str(info.get("map") or "unknown")
        p_cnt = info.get("players", 0)
        p_max = info.get("max_players", 0)
        names_preview = ", ".join(p["name"] for p in player_list[:5])
        roster_str = f" ({names_preview}{'...' if len(player_list) > 5 else ''})" if names_preview else ""
        s2_tag = "S2Connect 0xC3 Accepted" if s2_ok else f"A2S OK (proto {DRX_SERVER_PROTOCOL})"
        return {
            "addr": f"{host}:{port}",
            "reachable": True,
            "s2ConnectAccepted": s2_ok,
            "protocol": DRX_SERVER_PROTOCOL,
            "ping": ping_ms,
            "info": info,
            "playerList": player_list,
            "message": f"{s2_tag} ({ping_ms} ms) — {srv_name} | Map: {map_name} | {p_cnt}/{p_max} players{roster_str}",
        }
    except OSError as exc:
        return {
            "addr": f"{host}:{port}",
            "reachable": False,
            "s2ConnectAccepted": False,
            "protocol": DRX_SERVER_PROTOCOL,
            "info": {},
            "playerList": [],
            "message": f"UDP probe {host}:{port} unavailable ({exc.__class__.__name__}); s2demo state-string bridge ready",
        }
    finally:
        try:
            sock.close()
        except OSError:
            pass


_DRX_MAP_CACHE: dict[str, dict[str, object]] = {}
_DRX_MAP_INFLIGHT_LOCK = threading.Lock()
_DRX_MAP_INFLIGHT: dict[str, threading.Event] = {}
_DRX_MAP_ALLOWED_HOSTS = frozenset({"sav1maps.savagedrx.com", "savagedrx.com"})
import demo_replay

_DRX_SESSIONS: dict[str, "SilverbackSession"] = {}
_DRX_CONNECT_SEQ: dict[str, int] = {}
_DRX_SESSIONS_LOCK = threading.Lock()
_DEMO_SESSIONS: dict[str, demo_replay.NativeDemoReplaySession] = {}
_DEMO_DECODE_CACHE: dict[str, dict[str, object]] = {}


class SilverbackNetDecoder:
    """Pure-Python decoder for Silverback Net_ReadStructDiff (0x10e300) & state strings."""

    # baseObjectDesc (0x1e2d20): field index -> (name, type_id 0..9)
    BASE_OBJECT_DESC: tuple[tuple[str, int], ...] = (
        ("pos_x", 1), ("pos_y", 1), ("pos_z", 1),
        ("ang_x", 2), ("ang_y", 2), ("ang_z", 2),
        ("type", 8), ("team", 8), ("anim", 8), ("anim2", 8),
        ("flags", 5), ("state", 8), ("owner", 6), ("weapon", 8),
        ("surface", 8), ("effect", 8), ("index", 7),
        ("vel_x", 1), ("vel_y", 1), ("vel_z", 1),
        ("bmin_x", 1), ("bmin_y", 1), ("bmin_z", 1),
        ("health", 7), ("full_health", 7), ("armor", 7),
        ("scale", 4), ("mana", 7), ("stamina", 7), ("level", 8),
        ("exp", 5), ("gold", 5), ("redstone", 5), ("frame", 5),
        ("target", 7), ("parent", 7), ("attach", 8), ("skin", 8),
        ("shader", 8), ("extra", 5),
    )

    # Live XR 1.4 (DRX) baseObjectDesc (0x1e2d20, 42 fields) verified from silverback.bin
    XR_BASE_OBJECT_DESC: tuple[tuple[str, int], ...] = (
        ("pos_x", 1), ("pos_y", 1), ("pos_z", 1),
        ("ang_x", 2), ("ang_y", 2), ("ang_z", 2),
        ("index", 7), ("anim", 8), ("anim2", 8),
        ("health", 5), ("weapon", 8), ("surface", 8),
        ("type", 8), ("team", 8), ("exflags", 7),
        ("owner", 7), ("objflags", 8),
        ("vel_x", 1), ("vel_y", 1), ("vel_z", 1),
        ("bmin_x", 1), ("bmin_y", 1), ("bmin_z", 1),
        ("f23", 4), ("f24", 4), ("f25", 5),
        ("state0", 8), ("state1", 8), ("state2", 8), ("state3", 8),
        ("state4", 8), ("state5", 8), ("state6", 8), ("state7", 8),
        ("full_health", 5), ("frame", 5), ("f36", 8), ("scale", 4),
        ("anim3", 8), ("f39", 8), ("f40", 8), ("f41", 8),
    )

    # baseObject2Desc (0x1e2bc0, 26 fields)
    XR_BASE_OBJECT2_DESC: tuple[tuple[str, int], ...] = tuple(
        (f"o2_{i}", 8) for i in range(24)
    ) + (("o2_24", 5), ("o2_25", 4))

    # playerState1Desc (0x1e25a0, 119 fields) & playerState2Desc (0x1e2140, 91 fields)
    PLAYER_STATE1_DESC: tuple[tuple[str, int], ...] = tuple(
        (f"ps1_{i}", t) for i, t in enumerate((
            5, 4, 4, 4, 3, 3, 3, 4, 4, 4, 4, 8, 8, 8, 5, 8, 5, 6, 8, 5, 8, 5, 5, 4, 5, 5, 5, 7, 8, 8,
            5, 5, 5, 5, 5, 4, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
            6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
            5, 5, 7, 4, 4, 4, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 5, 5, 5, 5, 5, 5, 5, 5, 8, 8, 5, 5, 5,
        ))
    )

    PLAYER_STATE2_DESC: tuple[tuple[str, int], ...] = tuple(
        (f"ps2_{i}", t) for i, t in enumerate((
            5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
            8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
            5, 5, 5, 5, 8, 8, 8, 8, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 4, 5, 5,
        ))
    )

    @staticmethod
    def read_varshort(data: bytes, pos: int, big_endian: bool = False) -> tuple[int, int]:
        if pos >= len(data):
            return 0, pos
        b1 = data[pos]
        pos += 1
        if b1 < 0x80:
            return b1, pos
        b2 = data[pos] if pos < len(data) else 0
        pos += 1 if pos < len(data) else 0
        if big_endian:
            return ((b1 & 0x7F) << 8) | b2, pos
        return (b1 & 0x7F) | (b2 << 7), pos

    @staticmethod
    def read_net_events(data: bytes, pos: int) -> tuple[list[tuple[int, int, int]], int]:
        events: list[tuple[int, int, int]] = []
        if pos >= len(data):
            return events, pos
        num_events = data[pos]
        pos += 1
        for _ in range(num_events):
            if pos >= len(data):
                break
            b0 = data[pos]
            pos += 1
            ev_type = b0 & 0x3F
            p1 = 0
            p2 = 0
            if (b0 & 0x80) and pos < len(data):
                p1 = data[pos]
                pos += 1
            if (b0 & 0x40) and pos < len(data):
                p2 = data[pos]
                pos += 1
            if ev_type > 0:
                events.append((ev_type, p1, p2))
        return events, pos

    @staticmethod
    def skip_net_events(data: bytes, pos: int) -> int:
        _, next_pos = SilverbackNetDecoder.read_net_events(data, pos)
        return next_pos

    @classmethod
    def read_field(cls, data: bytes, pos: int, ftype: int, xr_mode: bool = False) -> tuple[object, int]:
        if ftype == 1:  # Coord: int16 / 2.0 in Silverback (0x112620)
            if pos + 2 > len(data):
                return 0.0, len(data)
            val = struct.unpack_from("<h", data, pos)[0] / (2.0 if xr_mode else 4.0)
            return val, pos + 2
        if ftype == 2:  # ByteAngle
            if pos >= len(data):
                return 0.0, len(data)
            return data[pos] * (360.0 / 256.0), pos + 1
        if ftype == 3:  # WordAngle: signed int16 (0x112730)
            if pos + 2 > len(data):
                return 0.0, len(data)
            fmt = "<h" if xr_mode else "<H"
            val = struct.unpack_from(fmt, data, pos)[0] * (360.0 / 65536.0)
            return val, pos + 2
        if ftype == 4:  # Float32
            if pos + 4 > len(data):
                return 0.0, len(data)
            return struct.unpack_from("<f", data, pos)[0], pos + 4
        if ftype == 5:  # Int32
            if pos + 4 > len(data):
                return 0, len(data)
            return struct.unpack_from("<i", data, pos)[0], pos + 4
        if ftype == 6:  # Int16
            if pos + 2 > len(data):
                return 0, len(data)
            return struct.unpack_from("<h", data, pos)[0], pos + 2
        if ftype == 7:  # 7/15-bit VarShort (big-endian in Silverback 0x10e3a0)
            return cls.read_varshort(data, pos, big_endian=xr_mode)
        if ftype == 8:  # Uint8
            if pos >= len(data):
                return 0, len(data)
            return data[pos], pos + 1
        if ftype == 9:  # CString
            end = data.find(b"\x00", pos)
            if end < 0:
                return data[pos:].decode("utf-8", errors="replace"), len(data)
            return data[pos:end].decode("utf-8", errors="replace"), end + 1
        # ftype 0 or unknown: 1 byte
        if pos >= len(data):
            return 0, len(data)
        return data[pos], pos + 1

    _UNPACK_H = struct.Struct("<h").unpack_from
    _UNPACK_UH = struct.Struct("<H").unpack_from
    _UNPACK_F = struct.Struct("<f").unpack_from
    _UNPACK_I = struct.Struct("<i").unpack_from

    @classmethod
    def read_struct_diff(
        cls,
        data: bytes,
        pos: int = 0,
        desc: tuple[tuple[str, int], ...] = BASE_OBJECT_DESC,
        xr_mode: bool = False,
    ) -> tuple[dict[str, object], int]:
        """Decode Net_ReadStructDiff (7-bit-per-byte presence bitmask + typed fields)."""
        dlen = len(data)
        mask_int = 0
        shift = 0
        while pos < dlen:
            b = data[pos]
            pos += 1
            mask_int |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
        out: dict[str, object] = {}
        if not mask_int:
            return out, pos
        desc_len = len(desc)
        unpack_h = cls._UNPACK_H
        unpack_uh = cls._UNPACK_UH
        unpack_f = cls._UNPACK_F
        unpack_i = cls._UNPACK_I
        coord_div = 2.0 if xr_mode else 4.0
        while mask_int:
            lsb = mask_int & -mask_int
            idx = lsb.bit_length() - 1
            mask_int ^= lsb
            if idx >= desc_len:
                continue
            fname, ftype = desc[idx]
            if ftype == 1:  # Coord
                if pos + 2 > dlen:
                    out[fname] = 0.0
                    pos = dlen
                else:
                    out[fname] = unpack_h(data, pos)[0] / coord_div
                    pos += 2
            elif ftype == 8:  # Uint8
                if pos >= dlen:
                    out[fname] = 0
                    pos = dlen
                else:
                    out[fname] = data[pos]
                    pos += 1
            elif ftype == 7:  # 7/15-bit VarShort
                if pos >= dlen:
                    out[fname] = 0
                    pos = dlen
                else:
                    b0 = data[pos]
                    if b0 & 0x80:
                        if pos + 1 >= dlen:
                            out[fname] = b0 & 0x7F
                            pos = dlen
                        else:
                            b1 = data[pos + 1]
                            out[fname] = (((b0 & 0x7F) << 8) | b1) if xr_mode else ((b0 & 0x7F) | (b1 << 7))
                            pos += 2
                    else:
                        out[fname] = b0
                        pos += 1
            elif ftype == 6:  # Int16
                if pos + 2 > dlen:
                    out[fname] = 0
                    pos = dlen
                else:
                    out[fname] = unpack_h(data, pos)[0]
                    pos += 2
            elif ftype == 2:  # ByteAngle
                if pos >= dlen:
                    out[fname] = 0.0
                    pos = dlen
                else:
                    out[fname] = data[pos] * (360.0 / 256.0)
                    pos += 1
            elif ftype == 3:  # WordAngle
                if pos + 2 > dlen:
                    out[fname] = 0.0
                    pos = dlen
                else:
                    out[fname] = (unpack_h(data, pos)[0] if xr_mode else unpack_uh(data, pos)[0]) * (360.0 / 65536.0)
                    pos += 2
            elif ftype == 4:  # Float32
                if pos + 4 > dlen:
                    out[fname] = 0.0
                    pos = dlen
                else:
                    out[fname] = unpack_f(data, pos)[0]
                    pos += 4
            elif ftype == 5:  # Int32
                if pos + 4 > dlen:
                    out[fname] = 0
                    pos = dlen
                else:
                    out[fname] = unpack_i(data, pos)[0]
                    pos += 4
            elif ftype == 9:  # CString
                end = data.find(b"\x00", pos)
                if end < 0:
                    out[fname] = data[pos:].decode("utf-8", errors="replace")
                    pos = dlen
                else:
                    out[fname] = data[pos:end].decode("utf-8", errors="replace")
                    pos = end + 1
            else:
                if pos >= dlen:
                    out[fname] = 0
                    pos = dlen
                else:
                    out[fname] = data[pos]
                    pos += 1
        return out, pos

    @staticmethod
    def parse_state_string_kv(raw_str: str) -> dict[str, str]:
        """Parse Silverback state string key/value pairs (\\xffkey\\xfeval)."""
        out: dict[str, str] = {}
        for part in raw_str.split("\xff"):
            if "\xfe" in part:
                k, _, v = part.partition("\xfe")
                k_clean = k.strip()
                if k_clean:
                    out[k_clean] = v.strip()
        return out


class SilverbackSession:
    """Live UDP-to-WebSocket Silverback protocol 12 session bridge."""

    def __init__(self, addr: str, hint_map: str = "", auth_state: dict[str, object] | None = None) -> None:
        self.addr = addr
        self.hint_map = str(hint_map or "").strip()[:64]
        self._auth_state: dict[str, object] = auth_state if auth_state is not None else _DRX_AUTH
        self.host, _, port_str = addr.partition(":")
        self.port = int(port_str) if port_str else 11235
        self.sock: socket.socket | None = None
        self.connected = False
        self.client_id: int = -1
        self.seq_out = 0
        self.unreliable_seq_out = 0
        self.input_seq_out = 0
        self.last_srv_frame = 0
        self.finished_state_strings = False
        self.state_strings: dict[str, str] = {}
        self.object_types: dict[int, str] = {}
        self.client_state_strings: dict[int, dict[str, str]] = {}
        self.last_players: list[dict[str, object]] = []
        self.initial_chats: list[dict[str, str]] = []
        self.seen_reliable_seqs: set[int] = set()
        self._stream_running = False
        self._pending_sdq: int | None = None
        self._auto_cmds: list[str] = []
        self._svu_sent_at: float = 0.0
        self._team_joined: bool = False
        self._team_requested: bool = False
        self._team_join_sent_at: float = 0.0
        self._team_join_retries: int = 0
        self._team_join_cooldown_until: float = 0.0
        self._team_join_blocked_reason: str = ""
        self._force_snapshot_emit: bool = False
        self._auth_refreshed_in_session: bool = False
        self._pending_commander: bool = False
        self._commander_retry_at: float = 0.0
        self._commander_retries: int = 0
        self._is_commander: bool = False
        self._vote_active: bool = False
        self._vote_desc: str = ""
        self._team_state_strings: dict[int, dict[str, str]] = {}
        self._team_stats: dict[int, dict[str, int]] = {1: {"g": 0, "s": 0}, 2: {"g": 0, "s": 0}}
        self._team_resources: dict[int, dict[str, int]] = {1: {}, 2: {}}
        self._big_str_bufs: dict[int, bytearray] = {}
        self._big_str_expected: dict[int, int] = {}
        self._pending_buildings: list[dict[str, object]] = []
        self._unconfirmed_spawn_bld: dict[str, object] | None = None
        self._team_spawn_ids: dict[int, int] = {}
        self._team_research_counts: dict[str, int] = {}
        self._last_pov_status: int = 0
        self._last_pov_hp: int = 0
        self._last_sent_yaw: float = 0.0
        self._last_sent_pitch: float = 0.0
        self._last_sent_fwd: float = 0.0
        self._last_sent_strafe: float = 0.0
        self._last_sent_buttons: int = 0
        self._last_pov_respawn_flag: int = 0
        self._last_pov_respawn_time_ms: int = 0
        self._last_relinquish_pulse_at: float = 0.0
        self._last_deploy_cmd: dict[str, object] | None = None
        self._last_deploy_sent_at: float = 0.0
        self._last_deploy_retries: int = 0
        self._pending_deploy: dict[str, object] | None = None
        self._last_user_input_at: float = 0.0
        self._last_srv_time_ms: int = 0
        self._last_srv_time_recv_at: float = 0.0
        self._last_input_sent_mono: float = 0.0
        self._client_seq_by_srv_seq: dict[int, int] = {}
        self._last_acked_client_seq: int = 0
        self.player_name: str = str(self._auth_state.get("displayName") or "project-x").strip()[:32] or "project-x"
        self.local_client_num: int | None = None
        self._authoritative_client_num: int | None = None
        self.team: int = 1
        self.world_half = 160.0
        self.map_span = 6400.0
        self.world_scale = 0.05

    def _send_ack(self, rseq: int) -> None:
        if self.sock is None:
            return
        try:
            # Silverback BSDSock 11-byte client->server ACK: <uint32_le seq=magic 0x00234C9E> <uint8 flags=2> <int16 client_id> <uint32_le ack_seq>
            self.sock.sendto(struct.pack("<IBhI", 0x00234C9E, 2, self.client_id, rseq), (self.host, self.port))
        except OSError:
            pass

    def _apply_state_string(self, sid: int, raw_txt_ss: str) -> None:
        if sid == 9:
            clean_vote = re.sub(r"\^.", "", raw_txt_ss).strip()
            self._vote_desc = clean_vote
            low_vote = clean_vote.lower()
            if clean_vote:
                self._vote_active = True
                pname_low = re.sub(r"\^.", "", str(self.player_name or "")).strip().lower()
                if "elect commander" in low_vote and (self._pending_commander or (pname_low and pname_low in low_vote)):
                    self._auto_cmds.append("vote yes")
        kv = SilverbackNetDecoder.parse_state_string_kv(raw_txt_ss)
        if not kv:
            # Silverback clears disconnected client slots by sending an empty state string
            if 14 <= sid < 78:
                self.client_state_strings.pop(sid - 14, None)
            elif 244 <= sid < 308:
                self.client_state_strings.pop(64 + (sid - 244), None)
            return
        if sid == 3:
            for ok_k, ok_v in kv.items():
                if ok_k.isdigit() and ok_v:
                    self.object_types[int(ok_k)] = ok_v
            self.state_strings.update(kv)
        elif 14 <= sid < 78:
            cinfo = self.client_state_strings.setdefault(sid - 14, {})
            cinfo.update(kv)
        elif 244 <= sid < 308 and ("n" in kv or "t" in kv or "u" in kv):
            # 128-player extended client state string slots (ST_CLIENTS + 230 = 244..307)
            cinfo = self.client_state_strings.setdefault(64 + (sid - 244), {})
            cinfo.update(kv)
        elif sid in (437, 438) and ("g" in kv or "s" in kv or "k" in kv):
            tidx = 1 if sid == 437 else 2
            self._team_stats[tidx].update({
                k: int(v) for k, v in kv.items()
                if k in ("g", "s", "k", "d", "b", "o", "t", "a") and str(v).lstrip("-").isdigit()
            })
        else:
            if "r" in kv and "c" in kv and str(kv["r"]).lstrip("-").isdigit():
                tr = int(kv["r"])
                if tr in (1, 2):
                    tinfo = self._team_state_strings.setdefault(tr, {})
                    tinfo.update(kv)
            elif 216 <= sid < 224:
                tinfo = self._team_state_strings.setdefault(sid - 216, {})
                tinfo.update(kv)
            my_team_info = self._team_state_strings.get(int(self.team or 1))
            if my_team_info is not None and self.local_client_num is not None:
                cmdr_val = str(my_team_info.get("c") or "")
                if cmdr_val == str(self.local_client_num):
                    self._is_commander = True
                    self._pending_commander = False
                elif cmdr_val in ("-1", ""):
                    self._is_commander = False
            for sk, sv in kv.items():
                if sk.isdigit() and int(sk) in self.object_types:
                    continue
                self.state_strings[sk] = sv

    def _parse_reliable_commands(self, body: bytes) -> tuple[str, list[dict[str, str]]]:
        pos = 0
        n = len(body)
        disconnect_reason = ""
        chats: list[dict[str, str]] = []
        while pos < n:
            op = body[pos]
            pos += 1
            if op == 0x00:
                continue
            if op == 0x0D:  # SNET_STARTING_STATE_STRINGS
                continue
            if op == 0x01:  # SNET_SERVER_COMMAND (chat, tchat, notice, echo, print)
                chan = body[pos] if pos < n else 0
                pos += 1
                if pos < n:
                    b_sender = body[pos]
                    if b_sender == 0xFF:
                        pos += 1
                    elif b_sender < 0x20 and pos + 1 < n and body[pos + 1] >= 0x20:
                        pos += 1
                    elif (
                        b_sender < 0x80
                        and pos + 1 < n
                        and body[pos + 1 :].startswith(
                            (b"chat ", b"tchat ", b"chat_team ", b"chat_squad ", b"chat_selected ", b"notice ")
                        )
                    ):
                        pos += 1
                end = body.find(b"\x00", pos)
                if end < 0:
                    raw_cmd = body[pos:].decode("latin-1", errors="ignore")
                    pos = n
                else:
                    raw_cmd = body[pos:end].decode("latin-1", errors="ignore")
                    pos = end + 1
                clean_cmd = re.sub(r"\^clan\s*\d+\^?", "", raw_cmd)
                clean_cmd = re.sub(r"\^\d{3}", "", clean_cmd)
                clean_cmd = re.sub(r"\^.", "", clean_cmd).strip()
                if clean_cmd:
                    low_cmd = clean_cmd.lower()
                    if low_cmd.startswith("sdq "):
                        parts = clean_cmd.split()
                        if len(parts) >= 2 and parts[1].lstrip("-").isdigit():
                            self._pending_sdq = int(parts[1])
                            ans = (self._pending_sdq // 10) * 4
                            uid = int(self._auth_state.get("uid") or 0)
                            proof = str(self._auth_state.get("proof") or "")
                            if uid > 0 and proof:
                                self._auto_cmds.append(f"svu 10130 {uid} 1 0 0 0 {proof}")
                            else:
                                self._auto_cmds.append("svu 10130 0 1")
                            self._auto_cmds.append(f"sda {ans}")
                    elif low_cmd == "svus" or low_cmd.startswith("svus "):
                        uid = int(self._auth_state.get("uid") or 0)
                        proof = str(self._auth_state.get("proof") or "")
                        if uid > 0 and proof:
                            self._auto_cmds.append(f"svu 10130 {uid} 1 0 0 0 {proof}")
                        else:
                            self._auto_cmds.append("svu 10130 0 1")
                    elif low_cmd == "checkclient":
                        self._auto_cmds.append("tsm 1.000000")
                    elif low_cmd.startswith("ru "):
                        # Silverback64 SERVER_CMD_RESEARCH_UPDATE (`ru <objTypeId> <count>` from SV_UpdateTeamResearch)
                        ru_parts = clean_cmd.split()
                        if len(ru_parts) >= 3 and ru_parts[1].isdigit() and ru_parts[2].lstrip("-").isdigit():
                            ru_oid = int(ru_parts[1])
                            ru_cnt = int(ru_parts[2])
                            ru_name = str(self.object_types.get(ru_oid) or self.state_strings.get(str(ru_oid), "")).strip().lower()
                            if ru_name:
                                if ru_cnt > 0:
                                    self._team_research_counts[ru_name] = ru_cnt
                                else:
                                    self._team_research_counts.pop(ru_name, None)
                                self._force_snapshot_emit = True
                    elif low_cmd.startswith("tr "):
                        # Silverback64 SERVER_CMD_TEAM_RESOURCE (`tr <resIdx> <amount>` or `tr <team> <resIdx> <amount>`)
                        # Official resource indices: 1=stone(s), 2=gold(g), 3=electric, 4=magnetic, 5=chemical, 6=fire, 7=strata, 8=entropy
                        tr_parts = clean_cmd.split()
                        tr_map = {1: "s", 2: "g", 3: "electric", 4: "magnetic", 5: "chemical", 6: "fire", 7: "strata", 8: "entropy"}
                        if len(tr_parts) >= 4 and tr_parts[1] in ("1", "2") and tr_parts[2].isdigit() and tr_parts[3].lstrip("-").isdigit():
                            tr_team = int(tr_parts[1])
                            tr_key = tr_map.get(int(tr_parts[2]))
                            if tr_key:
                                self._team_resources[tr_team][tr_key] = max(0, int(tr_parts[3]))
                                self._force_snapshot_emit = True
                        elif len(tr_parts) >= 3 and tr_parts[1].isdigit() and tr_parts[2].lstrip("-").isdigit():
                            tr_team = int(self.team) if int(self.team or 0) in (1, 2) else 1
                            tr_key = tr_map.get(int(tr_parts[1]))
                            if tr_key:
                                self._team_resources[tr_team][tr_key] = max(0, int(tr_parts[2]))
                                self._force_snapshot_emit = True
                    elif low_cmd.startswith("sca "):
                        cvar_q = clean_cmd[4:].strip()
                        if cvar_q.lower() == "client_version_local":
                            self._auto_cmds.append("ca client_version_local 1.6.3")
                    elif "joined team" in low_cmd:
                        pname_low = re.sub(r"\^.", "", str(self.player_name or "")).strip().lower()
                        if not pname_low or pname_low in low_cmd:
                            m_jt = re.search(r"joined team\s+(\d+)", low_cmd)
                            if m_jt:
                                jt = int(m_jt.group(1))
                                if jt == int(self.team):
                                    self._team_joined = True
                                    self._team_join_blocked_reason = ""
                                    self._team_join_cooldown_until = 0.0
                                    self._team_join_sent_at = time.monotonic()
                            else:
                                self._team_joined = True
                                self._team_join_blocked_reason = ""
                                self._team_join_cooldown_until = 0.0
                                self._team_join_sent_at = time.monotonic()
                    elif "become the new commander" in low_cmd or "became the new commander" in low_cmd or "already the commander" in low_cmd:
                        pname_low = re.sub(r"\^.", "", str(self.player_name or "")).strip().lower()
                        if not pname_low or pname_low in low_cmd or "you are already" in low_cmd:
                            self._is_commander = True
                            self._pending_commander = False
                            self._commander_retry_at = 0.0
                            self._vote_active = False
                    elif "resigned as commander" in low_cmd or "no longer commander" in low_cmd or "demoted" in low_cmd:
                        pname_low = re.sub(r"\^.", "", str(self.player_name or "")).strip().lower()
                        if not pname_low or pname_low in low_cmd:
                            self._is_commander = False
                    elif "vote passed" in low_cmd or "vote failed" in low_cmd:
                        self._vote_active = False
                    elif (
                        "switching teams too quickly" in low_cmd
                        or ("wait" in low_cmd and "second" in low_cmd and "switch team" in low_cmd)
                    ):
                        m_tw = re.search(r"wait\s+(\d+)\s+(?:more\s+)?second", low_cmd)
                        wait_s = int(m_tw.group(1)) if m_tw else 5
                        self._team_joined = False
                        self._team_join_cooldown_until = time.monotonic() + min(65.0, float(wait_s) + 0.6)
                        self._team_join_retries = 0
                        clean_reason = re.sub(r"^(?:echo|print|notice(?:\s+\d+)?)\s+", "", clean_cmd, flags=re.I).strip()
                        self._team_join_blocked_reason = clean_reason[:160]
                        self._force_snapshot_emit = True
                    elif "need to wait" in low_cmd and "seconds" in low_cmd:
                        m_wait = re.search(r"wait\s+(\d+)\s+second", low_cmd)
                        wait_s = int(m_wait.group(1)) if m_wait else 6
                        self._pending_commander = True
                        self._commander_retry_at = time.monotonic() + min(15, wait_s + 1)
                    elif (
                        "version is not up to date" in low_cmd
                        or "latest xr version" in low_cmd
                        or "latest drx version" in low_cmd
                        or "locked to spectator" in low_cmd
                    ):
                        self._team_joined = False
                        self._team_join_cooldown_until = 0.0
                        self._pending_deploy = None
                        self._last_deploy_cmd = None
                        clean_reason = re.sub(r"^(?:echo|print|notice(?:\s+\d+)?)\s+", "", clean_cmd, flags=re.I).strip()
                        self._team_join_blocked_reason = clean_reason[:160]
                        self._force_snapshot_emit = True
                    elif (
                        "can't switch teams" in low_cmd
                        or "cannot switch teams" in low_cmd
                        or "while on the field" in low_cmd
                        or "team is full" in low_cmd
                        or "has too many players" in low_cmd
                        or "too many players" in low_cmd
                        or "teams are currently uneven" in low_cmd
                        or "teams are uneven" in low_cmd
                        or "teams are unbalanced" in low_cmd
                        or "teams are stacked" in low_cmd
                        or "must join team" in low_cmd
                    ):
                        actual_t = None
                        if self.local_client_num is not None and self.local_client_num in self.client_state_strings:
                            actual_t = self._parse_team_str(
                                self.client_state_strings[self.local_client_num].get("t"),
                                default=None,
                            )
                        if actual_t in (0, 1, 2):
                            self.team = actual_t
                            self._team_joined = actual_t in (1, 2)
                        else:
                            self._team_joined = False
                        self._team_join_cooldown_until = 0.0
                        self._pending_deploy = None
                        self._last_deploy_cmd = None
                        clean_reason = re.sub(r"^(?:echo|print|notice(?:\s+\d+)?)\s+", "", clean_cmd, flags=re.I).strip()
                        self._team_join_blocked_reason = clean_reason[:160]
                        self._force_snapshot_emit = True
                    elif "requires authentication to join a team" in low_cmd or "please log in and try again" in low_cmd:
                        self._team_joined = False
                        self._team_join_blocked_reason = clean_cmd[:160]
                        if not CLOUD_BRIDGE_MODE and not self._auth_refreshed_in_session and drx_refresh_auth_if_needed(force=True):
                            self._auth_refreshed_in_session = True
                            uid = int(self._auth_state.get("uid") or 0)
                            proof = str(self._auth_state.get("proof") or "")
                            if uid > 0 and proof:
                                self._auto_cmds.append(f"svu 10130 {uid} 1 0 0 0 {proof}")
                        if self._team_join_retries < 4:
                            self._team_join_retries += 1
                            self._team_join_sent_at = 0.0
                            self._svu_sent_at = time.monotonic()
                    m_sb_chat = re.match(
                        r"^(t?chat(?:_team|_squad|_selected)?)\s+(.+)$",
                        clean_cmd,
                        re.I,
                    )
                    m_chat = re.match(
                        r"^(?:say|say_team|msg)\s+(?:\[[^\]]*\]\s*)?([^:]+):\s*(.+)$",
                        clean_cmd,
                        re.I,
                    )
                    if m_sb_chat:
                        c_cmd = m_sb_chat.group(1).lower()
                        c_body = m_sb_chat.group(2).strip()
                        chan_pfx = (
                            "[Team] "
                            if c_cmd in ("tchat", "chat_team")
                            else ("[Squad] " if c_cmd in ("chat_squad", "chat_selected") else "")
                        )
                        if ">" in c_body:
                            s_part, m_part = c_body.split(">", 1)
                            s_clean = s_part.strip()
                            m_clean = m_part.strip()
                            if m_clean:
                                chats.append({"sender": (chan_pfx + (s_clean or "Player"))[:48], "text": m_clean[:160]})
                        elif ":" in c_body:
                            s_part, m_part = c_body.split(":", 1)
                            s_clean = s_part.strip()
                            m_clean = m_part.strip()
                            if m_clean:
                                chats.append({"sender": (chan_pfx + (s_clean or "Player"))[:48], "text": m_clean[:160]})
                        elif c_body:
                            chats.append({"sender": (chan_pfx + "Chat").strip()[:48], "text": c_body[:160]})
                    elif m_chat:
                        sender = m_chat.group(1).strip()
                        msg = m_chat.group(2).strip()
                        chats.append({"sender": sender[:48] or "Player", "text": msg[:160]})
                    elif clean_cmd.lower().startswith(("say ", "say_team ")):
                        parts = clean_cmd.split(" ", 1)
                        if len(parts) > 1 and ":" in parts[1]:
                            s_part, m_part = parts[1].split(":", 1)
                            chats.append({"sender": s_part.strip()[:48] or "Player", "text": m_part.strip()[:160]})
                        elif len(parts) > 1:
                            chats.append({"sender": "Chat", "text": parts[1].strip()[:160]})
                    elif clean_cmd.lower().startswith("notice "):
                        tokens = clean_cmd.split(" ")
                        idx = 1
                        while idx < len(tokens) and tokens[idx].isdigit():
                            idx += 1
                        if idx < len(tokens):
                            notice_text = " ".join(tokens[idx:]).strip()
                            if notice_text:
                                chats.append({"sender": "Server", "text": notice_text[:160]})
                    elif clean_cmd.lower().startswith("echo "):
                        echo_txt = clean_cmd[5:].strip()
                        if echo_txt:
                            chats.append({"sender": "Server", "text": echo_txt[:160]})
                    elif clean_cmd.lower().startswith("print "):
                        print_txt = clean_cmd[6:].strip()
                        if print_txt:
                            chats.append({"sender": "Server", "text": print_txt[:160]})
                    elif ":" in clean_cmd and not clean_cmd.startswith(("/", "\\")):
                        s_part, m_part = clean_cmd.split(":", 1)
                        if len(s_part) < 32 and m_part.strip():
                            chats.append({"sender": s_part.strip()[:48], "text": m_part.strip()[:160]})
            elif op == 0x0A:  # SNET_SMALL_STRING: <uint16_le id> + <cstring>
                if pos + 2 > n:
                    break
                sid = struct.unpack_from("<H", body, pos)[0]
                pos += 2
                end = body.find(b"\x00", pos)
                if end < 0:
                    s_bytes = body[pos:]
                    pos = n
                else:
                    s_bytes = body[pos:end]
                    pos = end + 1
                raw_txt_ss = s_bytes.decode("latin-1", errors="ignore")
                self._apply_state_string(sid, raw_txt_ss)
            elif op == 0x0B:  # SNET_BIG_STRING_START/DONE: <uint16_le id> + <uint32_le total_len>
                if pos + 6 > n:
                    break
                sid, total_len = struct.unpack_from("<HI", body, pos)
                pos += 6
                if total_len <= 262144:
                    buf = self._big_str_bufs.get(sid)
                    if buf is not None and len(buf) >= max(1, total_len - 1):
                        raw_txt_ss = bytes(buf[:total_len]).rstrip(b"\x00").decode("latin-1", errors="ignore")
                        self._apply_state_string(sid, raw_txt_ss)
                        self._big_str_bufs.pop(sid, None)
                        self._big_str_expected.pop(sid, None)
                    else:
                        self._big_str_expected[sid] = total_len
                        if buf is None:
                            self._big_str_bufs[sid] = bytearray()
            elif op == 0x0C:  # SNET_BIG_STRING_CONTINUE: <uint16_le id> + <uint32_le offset> + <uint16_le chunk_len> + chunk
                if pos + 8 > n:
                    break
                sid, chunk_off, clen = struct.unpack_from("<HIH", body, pos)
                pos += 8
                chunk = body[pos : pos + clen]
                pos += clen
                if chunk_off <= 262144:
                    buf = self._big_str_bufs.setdefault(sid, bytearray())
                    end_off = chunk_off + len(chunk)
                    if end_off > len(buf):
                        buf.extend(b"\x00" * (end_off - len(buf)))
                    buf[chunk_off:end_off] = chunk
                    exp_len = self._big_str_expected.get(sid)
                    if exp_len is not None and len(buf) >= max(1, exp_len - 1):
                        raw_txt_ss = bytes(buf[:exp_len]).rstrip(b"\x00").decode("latin-1", errors="ignore")
                        self._apply_state_string(sid, raw_txt_ss)
                        self._big_str_bufs.pop(sid, None)
                        self._big_str_expected.pop(sid, None)
                    elif exp_len is None and b"\x00" in chunk:
                        # Single-chunk or immediate fallback when 0x0B arrives out of order
                        raw_txt_ss = bytes(buf).rstrip(b"\x00").decode("latin-1", errors="ignore")
                        self._apply_state_string(sid, raw_txt_ss)
            elif op == 0x0E:  # SNET_FINISHED_STATE_STRINGS: <uint8 client_num> + <int32_le server_time>
                self.finished_state_strings = True
                if pos + 5 <= n:
                    auth_cid = int(body[pos])
                    if 0 <= auth_cid < 128:
                        self._authoritative_client_num = auth_cid
                        self.local_client_num = auth_cid
                        self._sync_client_state_meta()
                    pos += 5
                else:
                    break
            elif op == 0x09:  # SNET_DISCONNECT: <cstring reason>
                end = body.find(b"\x00", pos)
                if end < 0:
                    r_bytes = body[pos:]
                    pos = n
                else:
                    r_bytes = body[pos:end]
                    pos = end + 1
                reason_txt = r_bytes.decode("latin-1", errors="ignore").strip()
                if reason_txt:
                    disconnect_reason = reason_txt
            elif op in (0x03, 0x04, 0x05, 0x0F):  # SNET_MESSAGE / server chat or console text
                end = body.find(b"\x00", pos)
                if end < 0:
                    m_bytes = body[pos:]
                    pos = n
                else:
                    m_bytes = body[pos:end]
                    pos = end + 1
                raw_txt = m_bytes.decode("latin-1", errors="ignore").strip()
                raw_txt = re.sub(r"\^clan\s*\d+\^?", "", raw_txt)
                raw_txt = re.sub(r"\^\d{3}", "", raw_txt)
                raw_txt = re.sub(r"\^.", "", raw_txt).strip()
                if raw_txt:
                    if ":" in raw_txt:
                        sender_part, msg_part = raw_txt.split(":", 1)
                        chats.append({"sender": sender_part.strip()[:48] or "Server", "text": msg_part.strip()[:160]})
                    else:
                        chats.append({"sender": "Server", "text": raw_txt[:160]})
            else:
                kv = SilverbackNetDecoder.parse_state_string_kv(body[pos - 1 :].decode("latin-1", errors="ignore"))
                if kv:
                    self.state_strings.update(kv)
                break
        return disconnect_reason, chats

    def connect_and_handshake(self, timeout: float = 1.8, progress_cb=None) -> dict[str, object]:
        """Execute single-socket 0xC2 S2Connect -> 0xC3 -> 0xCD DRX -> 0x08 + 0x06 state-string capture."""
        def _emit(stage: str, pct: int, message: str, extra: dict[str, object] | None = None) -> None:
            if callable(progress_cb):
                try:
                    progress_cb(stage, pct, message, extra or {})
                except Exception:
                    pass

        _emit("auth", 10, "Refreshing DRX metaserver authentication...")
        drx_refresh_auth_if_needed(force=False)
        clean = str(self.addr or "").strip()
        if not DRX_ADDR_RE.match(clean) or self.port < 1 or self.port > 65535:
            return {
                "addr": clean,
                "reachable": False,
                "protocol": DRX_SERVER_PROTOCOL,
                "info": {},
                "message": "Invalid server address format (expected host:port)",
                "connected": False,
                "stateStrings": {},
            }

        t0 = time.monotonic()
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(timeout)
        self.sock = sock
        try:
            _emit("handshake", 22, f"Sending S2Connect (0xC2) to {clean}...", {"addr": clean})
            # Official silverback.bin Client_Connect generates a unique 16-bit client_id per session so
            # the server creates a fresh slot and sends all state strings (including svr_world) rather
            # than matching a stale (IP, -1) slot and skipping state strings.
            self.client_id = secrets.randbelow(29000) + 1000
            self.finished_state_strings = False
            self.state_strings.clear()
            self.client_state_strings.clear()
            self.local_client_num = None
            self._authoritative_client_num = None
            self.seen_reliable_seqs.clear()
            pkt_c2 = (
                b"\x9e\x4c\x23\x00\x00\xc2S2Connect\x00"
                + struct.pack("<h", DRX_SERVER_PROTOCOL)
                + b"\x00xs2n6*2\x00"
                + struct.pack("<h", self.client_id)
                + b"\x00"
            )
            resp = b""
            for _attempt in range(3):
                sock.sendto(pkt_c2, (self.host, self.port))
                attempt_deadline = time.monotonic() + max(0.9, min(timeout, 1.8))
                while time.monotonic() < attempt_deadline:
                    sock.settimeout(max(0.15, attempt_deadline - time.monotonic()))
                    try:
                        cand, _ = sock.recvfrom(4096)
                        if len(cand) >= 6 and cand[5] in (0xC3, 0xC4):
                            resp = cand
                            break
                        if not resp and cand:
                            resp = cand
                    except OSError:
                        break
                if len(resp) >= 6 and resp[5] in (0xC3, 0xC4):
                    break
                if _attempt == 2 and not resp:
                    raise socket.timeout("timed out")
            sock.settimeout(timeout)
            rtt_ms = int(round((time.monotonic() - t0) * 1000.0))
            if len(resp) < 6 or resp[5] != 0xC3:
                rej_reason = ""
                if len(resp) > 6 and resp[5] == 0xC4:
                    rej_reason = resp[6:].split(b"\x00", 1)[0].decode("latin-1", errors="ignore").strip()
                msg_rej = f"Server {clean} rejected S2Connect: {rej_reason}" if rej_reason else f"Server {clean} rejected S2Connect"
                return {
                    "addr": clean,
                    "reachable": False,
                    "protocol": DRX_SERVER_PROTOCOL,
                    "info": {},
                    "message": msg_rej,
                    "connected": False,
                    "stateStrings": {},
                }

            _emit(
                "state_strings",
                34,
                f"Handshake accepted ({rtt_ms} ms) — receiving server state...",
                {"addr": clean, "rttMs": rtt_ms},
            )
            # Send reliable seq=1: 0x08 CNET_NETSETTINGS (netFrames clamped [1..60] in silverback.bin @ 0x145368)
            self.seq_out = 1
            player_name = self.player_name
            settings_str = (
                b"\xffname\xfe"
                + player_name.encode("latin-1", errors="replace")
                + b"\xffnetBPS\xfe128000\xffnetFrames\xfe40\xffmaxPacketSize\xfe1300\x00"
            )
            sock.sendto(
                struct.pack("<IBh", self.seq_out, 1, self.client_id) + b"\x08" + settings_str,
                (self.host, self.port),
            )
            # Send reliable seq=2: 0x06 CNET_REQUEST_STATE_STRINGS
            self.seq_out = 2
            sock.sendto(
                struct.pack("<IBh", self.seq_out, 1, self.client_id) + b"\x06",
                (self.host, self.port),
            )

            # Collect initial ST_SERVER_INFO / state strings
            deadline = time.monotonic() + max(2.5, min(4.0, timeout if timeout > 1.0 else 2.5))
            retried_ss = False
            while time.monotonic() < deadline:
                try:
                    pkt, _ = sock.recvfrom(8192)
                except OSError:
                    if not retried_ss and not self.state_strings:
                        retried_ss = True
                        try:
                            sock.sendto(
                                struct.pack("<IBh", 2, 1, self.client_id) + b"\x06",
                                (self.host, self.port),
                            )
                        except OSError:
                            break
                        continue
                    break
                if len(pkt) > 5 and pkt[4] == 0x01:
                    rseq = struct.unpack_from("<I", pkt, 0)[0]
                    self._send_ack(rseq)
                    _, h_chats = self._parse_reliable_commands(pkt[5:])
                    if h_chats:
                        self.initial_chats.extend(h_chats)
                    if self.finished_state_strings:
                        break

            self.connected = True
            world_name = str(self.state_strings.get("svr_world") or self.hint_map or "eden2").strip() or "eden2"
            map_url = self.state_strings.get("svr_mapurl") or "https://sav1maps.savagedrx.com"
            svr_name = self.state_strings.get("svr_name") or clean
            info = {"name": svr_name, "map": world_name}
            msg = f"S2Connect 0xC3 Accepted ({rtt_ms} ms) — {clean} | Map: {world_name}"
            _emit(
                "state_strings",
                45,
                f"Connected to {svr_name} — Loading map {world_name}...",
                {"addr": clean, "rttMs": rtt_ms, "world": world_name, "serverName": svr_name, "mapUrl": map_url},
            )
            return {
                "addr": clean,
                "reachable": True,
                "protocol": DRX_SERVER_PROTOCOL,
                "rttMs": rtt_ms,
                "info": info,
                "playerList": list(self.last_players),
                "message": msg,
                "connected": True,
                "world": world_name,
                "mapUrl": map_url,
                "stateStrings": dict(self.state_strings),
            }
        except OSError as exc:
            return {
                "addr": clean,
                "reachable": False,
                "protocol": DRX_SERVER_PROTOCOL,
                "info": {},
                "message": f"UDP handshake timeout/error ({exc})",
                "connected": False,
                "stateStrings": dict(self.state_strings),
            }

    def start_stream(self, peer: WsPeerConnection, team: int | None = None) -> None:
        """Continuously ACK reliable packets, decode SNET frames/entities & A2S players, and push drx_snapshot over /ws."""
        if not self.connected or self.sock is None:
            return
        self._stream_running = True
        if team is not None:
            self.team = int(team)
            self._team_requested = True
        else:
            # Official silverback.bin Client_Prep (0x75e9f) never auto-joins a team on connect;
            # server SV_ClientConnect (0x1d9a34) places fresh clients on Team 0 (STATUS_SPECTATE)
            # until the user explicitly chooses a team via team_join.
            self.team = 0
            self._team_requested = False

        def _loop() -> None:
            sock = self.sock
            if sock is None:
                return
            sock.settimeout(0.1)
            world_name = str(self.state_strings.get("svr_world") or self.hint_map or "").strip()
            map_url = self.state_strings.get("svr_mapurl") or "https://sav1maps.savagedrx.com"
            active_world = [world_name]
            world_sha1 = [b"\x00" * 20]
            world_half = [160.0]
            map_span = [6400.0]
            map_ready = threading.Event()
            ok_sent = [False]
            ok_sent_at = [0.0]
            ok_pkt = [b""]

            def _emit_loading(stage: str, pct: int, message: str, extra: dict[str, object] | None = None) -> None:
                if peer.closed or not self._stream_running:
                    return
                payload: dict[str, object] = {
                    "type": "drx_loading",
                    "addr": self.addr,
                    "world": active_world[0] or world_name,
                    "serverName": self.state_strings.get("svr_name") or self.addr,
                    "stage": stage,
                    "progress": max(0, min(100, int(pct))),
                    "message": message,
                }
                if extra:
                    payload.update(extra)
                peer.send_json(payload)

            def _fetch_map(target_world: str, target_url: str, is_map_change: bool = False) -> None:
                if target_world:
                    def _on_map_progress(phase: str, got: int, total: int) -> None:
                        if phase == "cached":
                            _emit_loading(
                                "map_parse",
                                74,
                                f"Loaded cached archive {target_world}.s2z",
                                {"map": target_world, "cached": True, "mapChange": is_map_change},
                            )
                        elif phase == "downloading":
                            if total > 0:
                                frac = min(1.0, max(0.0, float(got) / float(total)))
                                pct = 48 + int(round(frac * 22.0))
                                msg = f"Downloading {target_world}.s2z ({got / 1048576.0:.2f} / {total / 1048576.0:.2f} MB)..."
                            else:
                                pct = 58
                                msg = f"Downloading {target_world}.s2z ({got / 1024.0:.0f} KB)..."
                            _emit_loading(
                                "map_download",
                                pct,
                                msg,
                                {"map": target_world, "bytesReceived": got, "bytesTotal": total, "mapChange": is_map_change},
                            )
                        elif phase == "parsing":
                            _emit_loading(
                                "map_parse",
                                72,
                                f"Parsing {target_world}.hm heightmap & entity placements...",
                                {"map": target_world, "bytesReceived": got, "bytesTotal": total, "mapChange": is_map_change},
                            )
                        elif phase == "baking":
                            _emit_loading(
                                "map_parse",
                                78,
                                f"Baking {target_world} terrain colormap & minimap...",
                                {"map": target_world, "mapChange": is_map_change},
                            )

                    _emit_loading(
                        "map_download",
                        48,
                        f"Fetching map archive {target_world}.s2z...",
                        {"map": target_world, "mapChange": is_map_change},
                    )
                    m_info = fetch_and_parse_drx_map(target_world, target_url, progress_cb=_on_map_progress)
                    if m_info.get("ok") and m_info.get("sha1Hex"):
                        world_sha1[0] = bytes.fromhex(str(m_info["sha1Hex"]))
                    if m_info.get("worldHalf"):
                        world_half[0] = float(m_info["worldHalf"])
                        self.world_half = world_half[0]
                    if m_info.get("mapSpanSb"):
                        map_span[0] = max(100.0, float(m_info["mapSpanSb"]))
                        self.map_span = map_span[0]
                    elif m_info.get("origGw"):
                        map_span[0] = max(100.0, float(m_info["origGw"]) * 100.0)
                        self.map_span = map_span[0]
                    self.world_scale = (2.0 * self.world_half) / self.map_span
                    if not peer.closed and self._stream_running:
                        if m_info.get("ok"):
                            peer.send_json({
                                "type": "drx_map",
                                "addr": self.addr,
                                "mapChange": is_map_change,
                                **m_info,
                            })
                            _emit_loading(
                                "world_sync",
                                86,
                                f"Map {target_world} verified — awaiting live server entities...",
                                {
                                    "map": target_world,
                                    "overheadUrl": m_info.get("overheadUrl"),
                                    "terrainTex": m_info.get("terrainTex"),
                                    "sha1Short": str(m_info.get("sha1Hex") or "")[:8],
                                    "mapChange": is_map_change,
                                },
                            )
                        else:
                            _emit_loading(
                                "world_sync",
                                84,
                                f"Using local terrain fallback for {target_world} — syncing server...",
                                {"map": target_world, "mapFallback": True, "mapChange": is_map_change},
                            )
                map_ready.set()

            threading.Thread(target=_fetch_map, args=(world_name, map_url, False), daemon=True).start()

            def _send_ok_and_team() -> None:
                if self.sock is None:
                    return
                try:
                    self.seq_out += 1
                    ok_pkt[0] = (
                        struct.pack("<IBh", self.seq_out, 1, self.client_id)
                        + b"\x07"
                        + struct.pack("<h", len(world_sha1[0]))
                        + world_sha1[0]
                        + b"\x00"
                    )
                    self.sock.sendto(ok_pkt[0], (self.host, self.port))
                    # Official silverback.bin Client_Prep (0x75e9f) sends ONLY CNET_OK (0x07) here;
                    # only send an initial team command if an explicit team was requested by the caller.
                    if self._team_requested and self.team in (1, 2):
                        self.seq_out += 1
                        self.sock.sendto(
                            struct.pack("<IBh", self.seq_out, 1, self.client_id) + f"\x02team {self.team}\x00".encode("latin-1"),
                            (self.host, self.port),
                        )
                    ok_sent[0] = True
                    ok_sent_at[0] = time.monotonic()
                except OSError:
                    pass

            last_a2s = 0.0
            last_keepalive = 0.0
            last_sync_state_emit = 0.0
            last_snapshot_emit = 0.0
            last_handshake_retry = 0.0
            last_reconnect_try = 0.0
            stream_start = time.monotonic()
            entities_by_id: dict[int, dict[str, object]] = {}
            cur_ps: dict[str, object] = {}
            cur_ps2: dict[str, object] = {}
            frames_ring: dict[int, dict[int, dict[str, object]]] = {}
            frame_id_at_slot: dict[int, int] = {}
            pending_frame_num = [0]
            pending_chunk = [1]
            pending_ents: dict[int, dict[str, object]] = {}
            pending_events: list[dict[str, object]] = []
            _proj_type_tokens = (
                "arrow", "bolt", "proj", "mortar", "ballista", "catapult",
                "bow", "gun", "rifle", "fire", "entropy", "strata", "poison",
                "acid", "coil", "flux", "pulse", "discharger", "incinerator",
                "repeater", "scatter", "launcher", "sniper", "boulder", "vampire", "rabid",
            )
            client_names_by_slot: dict[int, str] = {}
            pkt_counts: dict[str, int] = {"reliable": 0, "unreliable": 0, "entities": 0, "a2s": 0, "chat": 0, "disconnect": 0}
            sync_reason = "Waiting for SNET_FRAME / entity stream"
            synced = False
            world_scale = (2.0 * world_half[0]) / map_span[0]

            if self.last_players:
                peer.send_json({
                    "type": "drx_snapshot",
                    "addr": self.addr,
                    "players": self.last_players,
                    "entities": [],
                    "serverTime": round(time.monotonic(), 2),
                })
            peer.send_json({
                "type": "drx_sync_state",
                "addr": self.addr,
                "synced": False,
                "reason": sync_reason,
                "entityCount": 0,
                "playerCount": len(self.last_players),
                "packets": dict(pkt_counts),
            })
            for chat_item in self.initial_chats:
                pkt_counts["chat"] += 1
                peer.send_json({
                    "type": "drx_chat",
                    "addr": self.addr,
                    "sender": chat_item.get("sender", "Server"),
                    "text": chat_item.get("text", ""),
                })
            self.initial_chats.clear()
            while self._stream_running and self.connected and not peer.closed:
                now = time.monotonic()
                latest_world = str(self.state_strings.get("svr_world") or "").strip()
                if latest_world and latest_world != active_world[0]:
                    had_prior_world = bool(active_world[0])
                    active_world[0] = latest_world
                    latest_map_url = str(self.state_strings.get("svr_mapurl") or map_url)
                    map_ready.clear()
                    ok_sent[0] = False
                    synced = False
                    entities_by_id.clear()
                    _emit_loading(
                        "map_download",
                        45,
                        f"Server rotating to map {latest_world}..." if had_prior_world else f"Fetching map archive {latest_world}.s2z...",
                        {"map": latest_world, "mapChange": had_prior_world},
                    )
                    threading.Thread(
                        target=_fetch_map,
                        args=(latest_world, latest_map_url, had_prior_world),
                        daemon=True,
                    ).start()
                if self.finished_state_strings and map_ready.is_set() and not ok_sent[0]:
                    world_scale = (2.0 * world_half[0]) / map_span[0]
                    _send_ok_and_team()
                elif not self.finished_state_strings and now - last_handshake_retry >= 0.8:
                    last_handshake_retry = now
                    if self.sock is not None:
                        try:
                            self.sock.sendto(struct.pack("<IBh", 2, 1, self.client_id) + b"\x06", (self.host, self.port))
                        except OSError:
                            pass

                if ok_sent[0] and now - last_keepalive >= 0.05 and now - self._last_user_input_at >= 0.25:
                    last_keepalive = now
                    try:
                        self.send_input({"yaw": 0.0, "pitch": 0.0, "buttons": 0}, from_user=False)
                    except Exception:
                        pass
                if (
                    synced
                    and self._team_requested
                    and self._svu_sent_at > 0.0
                    and not self._team_joined
                    and self._team_join_sent_at == 0.0
                    and now - self._svu_sent_at >= 1.2
                ):
                    self._team_join_sent_at = now
                    if getattr(self, "team", 0) in (0, 1, 2):
                        self.send_reliable_cmd("tsm 1.000000")
                        self.send_reliable_cmd(f"team_join {int(self.team)}")
                if (
                    synced
                    and self._team_requested
                    and not self._team_joined
                    and self._team_join_cooldown_until > 0.0
                    and now >= self._team_join_cooldown_until
                ):
                    self._team_join_cooldown_until = 0.0
                    self._team_join_blocked_reason = ""
                    self._team_join_sent_at = now
                    self._force_snapshot_emit = True
                    if getattr(self, "team", 0) in (0, 1, 2):
                        self.send_reliable_cmd("tsm 1.000000")
                        self.send_reliable_cmd(f"team_join {int(self.team)}")
                if (
                    synced
                    and self._team_requested
                    and not self._team_joined
                    and self._team_join_sent_at > 0.0
                    and not self._team_join_blocked_reason
                    and self._team_join_cooldown_until == 0.0
                    and self._team_join_retries < 3
                    and now - self._team_join_sent_at >= 1.5
                ):
                    self._team_join_retries += 1
                    self._team_join_sent_at = now
                    if getattr(self, "team", 0) in (0, 1, 2):
                        self.send_reliable_cmd("tsm 1.000000")
                        self.send_reliable_cmd(f"team_join {int(self.team)}")
                if (
                    synced
                    and self._pending_commander
                    and not self._is_commander
                    and not self._vote_active
                    and self._team_joined
                    and self._team_join_sent_at > 0.0
                    and now - self._team_join_sent_at >= 1.2
                    and now >= self._commander_retry_at
                ):
                    self._commander_retry_at = now + 2.5
                    self._commander_retries += 1
                    if self._commander_retries > 5:
                        self._pending_commander = False
                    else:
                        clean_name = re.sub(r"\^.", "", str(self.player_name or "")).strip()
                        if self._last_pov_status == 4 and clean_name:
                            self.send_reliable_cmd(f"callvote elect {clean_name}")
                        elif self._commander_retries >= 2 and clean_name:
                            self.send_reliable_cmd(f"callvote elect {clean_name}")
                        else:
                            self.send_reliable_cmd("request_commander")
                if self._is_commander and self._pending_buildings:
                    to_build = self._pending_buildings[:]
                    self._pending_buildings.clear()
                    for pb in to_build:
                        self.commander_spawn_building(
                            pb["objectKey"],
                            float(pb["x"]),
                            float(pb["y"]),
                            float(pb["z"]),
                            float(pb["yaw"]),
                        )
                if self._unconfirmed_spawn_bld is not None:
                    usb = self._unconfirmed_spawn_bld
                    # Check if a remote building appeared near (wx, wz)
                    near_replicated = any(
                        b.get("isBuilding")
                        and b.get("x") is not None
                        and b.get("z") is not None
                        and math.hypot(float(b["x"]) - float(usb["wx"]), float(b["z"]) - float(usb["wz"])) <= 6.0
                        for b in entities_by_id.values()
                    )
                    if near_replicated:
                        self._unconfirmed_spawn_bld = None
                    elif now - float(usb["sent_at"]) >= 0.85:
                        self._unconfirmed_spawn_bld = None
                        if int(usb.get("sb_z", 0)) != 0 and self._is_commander:
                            self.send_reliable_cmd(
                                f"spawn_bld {usb['typeId']} {usb['sb_x']} {usb['sb_y']} 0 0 0 {usb['yaw_deg']}"
                            )
                if (
                    synced
                    and self._pending_deploy
                    and self._team_joined
                    and getattr(self, "team", 0) in (1, 2)
                ):
                    dep = self._pending_deploy
                    self._pending_deploy = None
                    self.deploy_unit(
                        str(dep.get("unitObjectKey") or ""),
                        str(dep.get("weaponObjectKey") or ""),
                        int(dep.get("spawnId") if dep.get("spawnId") is not None else -1),
                        item_keys=dep.get("items"),
                    )
                if (
                    synced
                    and self._team_joined
                    and self._last_deploy_cmd is not None
                    and getattr(self, "team", 0) in (1, 2)
                ):
                    is_dead_corpse = self._last_pov_status == 4 and self._last_pov_hp <= 0
                    respawn_waiting = is_dead_corpse and (
                        self._last_pov_respawn_flag == 1
                        or (self._last_pov_respawn_time_ms > 0 and self._last_srv_time_ms < self._last_pov_respawn_time_ms)
                    )
                    if is_dead_corpse and not respawn_waiting and now - self._last_relinquish_pulse_at >= 0.45:
                        # Timer expired on server corpse (ps1_97 == 2): pulse real num_cmds=1 IN_ATTACK (buttons=1)
                        # so SV_CheckRespawnTimer calls SV_RelinquishLife -> STATUS_UNITSELECT (1).
                        self._last_relinquish_pulse_at = now
                        self.send_input({"buttons": 1, "deltaMs": 50}, from_user=True)
                        self._last_deploy_sent_at = now - 0.35
                    elif (
                        not respawn_waiting
                        and not is_dead_corpse
                        and self._last_deploy_retries < 5
                        and self._last_pov_status in (0, 1, 2, 3, 5)
                        and now - self._last_deploy_sent_at >= 0.65
                    ):
                        self._last_deploy_retries += 1
                        self._last_deploy_sent_at = now
                        retry_unit = str(self._last_deploy_cmd.get("unitObjectKey") or "")
                        retry_wep = str(self._last_deploy_cmd.get("weaponObjectKey") or "")
                        retry_sp = int(self._last_deploy_cmd.get("spawnId") if self._last_deploy_cmd.get("spawnId") is not None else -1)
                        retry_items = self._last_deploy_cmd.get("items")
                        if self._last_deploy_retries >= 2:
                            # Fallback to starter unit & authoritative Command Center HQ if requested class/weapon/spawner was rejected
                            retry_unit = "beast_scavenger" if int(self.team) == 2 else "human_nomad"
                            retry_wep = ""
                            retry_sp = -1
                            retry_items = None
                        self.deploy_unit(retry_unit, retry_wep, retry_sp, item_keys=retry_items, is_retry=True)

                # If map is ready and ok_sent, but still not synced after 3.2s, auto-reconnect cleanly
                if ok_sent[0] and not synced and (now - ok_sent_at[0] >= 3.2) and (now - last_reconnect_try >= 3.0):
                    last_reconnect_try = now
                    try:
                        if self.sock is not None:
                            self.sock.close()
                    except OSError:
                        pass
                    self.sock = None
                    self.connected = False
                    recon = self.connect_and_handshake(timeout=1.5)
                    if recon.get("connected") and self.sock is not None:
                        sock = self.sock
                        sock.settimeout(0.1)
                        _send_ok_and_team()
                elif ok_sent[0] and not synced and now - last_handshake_retry >= 1.0:
                    last_handshake_retry = now
                    if ok_pkt[0] and self.sock is not None:
                        try:
                            self.sock.sendto(ok_pkt[0], (self.host, self.port))
                            if self._team_requested and self.team in (1, 2):
                                self.sock.sendto(
                                    struct.pack("<IBh", self.seq_out, 1, self.client_id) + f"\x02team {self.team}\x00".encode("latin-1"),
                                    (self.host, self.port),
                                )
                        except OSError:
                            pass

                if now - last_a2s >= 2.0:
                    last_a2s = now
                    if self.sock is not None:
                        try:
                            self.sock.sendto(b"\xff\xff\xff\xff\x55\xff\xff\xff\xff", (self.host, self.port))
                        except OSError:
                            pass
                if now - last_sync_state_emit >= 1.0:
                    last_sync_state_emit = now
                    peer.send_json({
                        "type": "drx_sync_state",
                        "addr": self.addr,
                        "synced": synced,
                        "reason": sync_reason,
                        "entityCount": len(entities_by_id),
                        "playerCount": len(self.last_players),
                        "packets": dict(pkt_counts),
                    })

                if self.sock is None:
                    time.sleep(0.02)
                    continue

                try:
                    pkt, _ = self.sock.recvfrom(8192)
                except OSError:
                    continue

                if len(pkt) >= 9 and pkt[:5] == b"\xff\xff\xff\xff\x41":
                    try:
                        self.sock.sendto(b"\xff\xff\xff\xff\x55" + pkt[5:9], (self.host, self.port))
                    except OSError:
                        pass
                    continue

                if len(pkt) >= 6 and pkt[:5] == b"\xff\xff\xff\xff\x44":
                    pkt_counts["a2s"] += 1
                    plist = _parse_a2s_players(pkt)
                    if plist:
                        self.last_players = plist
                    continue

                if len(pkt) > 5 and pkt[4] == 0x01:
                    pkt_counts["reliable"] += 1
                    rseq = struct.unpack_from("<I", pkt, 0)[0]
                    self._send_ack(rseq)
                    if rseq in self.seen_reliable_seqs:
                        continue
                    self.seen_reliable_seqs.add(rseq)

                    prev_n = self.state_strings.get("n")
                    prev_css_snap = {k: dict(v) for k, v in self.client_state_strings.items()}
                    prev_tss_snap = {k: dict(v) for k, v in self._team_state_strings.items()}
                    disc_reason, chats = self._parse_reliable_commands(pkt[5:])
                    if self.client_state_strings != prev_css_snap or self._team_state_strings != prev_tss_snap:
                        self._sync_client_state_meta()
                        self._force_snapshot_emit = True
                    if self.finished_state_strings and map_ready.is_set() and not ok_sent[0]:
                        world_scale = (2.0 * world_half[0]) / map_span[0]
                        _send_ok_and_team()
                    if ok_sent[0] and self._auto_cmds:
                        while self._auto_cmds:
                            self.send_reliable_cmd(self._auto_cmds.pop(0))
                    if disc_reason:
                        pkt_counts["disconnect"] += 1
                        synced = False
                        sync_reason = f"Server rejected/disconnected: {disc_reason}"
                        peer.send_json({
                            "type": "drx_sync_state",
                            "addr": self.addr,
                            "synced": False,
                            "reason": sync_reason,
                            "entityCount": len(entities_by_id),
                            "playerCount": len(self.last_players),
                            "packets": dict(pkt_counts),
                        })
                    for chat_item in chats:
                        pkt_counts["chat"] += 1
                        peer.send_json({
                            "type": "drx_chat",
                            "addr": self.addr,
                            "sender": chat_item.get("sender", "Server"),
                            "text": chat_item.get("text", ""),
                        })
                    new_n = self.state_strings.get("n")
                    if new_n and new_n != prev_n:
                        slot = len(client_names_by_slot)
                        client_names_by_slot[slot] = new_n
                        if not self.last_players:
                            self.last_players = [{"name": n, "score": 0} for n in client_names_by_slot.values()]
                elif len(pkt) > 7 and pkt[4] == 0x00:
                    pkt_counts["unreliable"] += 1
                    f_off = 5
                    while f_off < len(pkt) and pkt[f_off] == 0x01:
                        z_end = pkt.find(b"\x00", f_off + 2)
                        if z_end < 0:
                            f_off = len(pkt)
                            break
                        f_off = z_end + 1
                    if f_off >= len(pkt):
                        continue
                    unrel_op = pkt[f_off]
                    pos = 0
                    cur_frame_num = 0
                    fragmented = False
                    active_ents: dict[int, dict[str, object]] | None = None
                    ps_evs: list[tuple[int, int, int]] = []
                    if unrel_op == 0x05 and f_off + 13 <= len(pkt):
                        # SNET_FRAME: <int32 server_time_ms><int32 delta_frame><int32 current_frame>
                        srv_time_ms, d_frame, srv_frame = struct.unpack_from("<iii", pkt, f_off + 1)
                        if srv_time_ms > 0:
                            self._last_srv_time_ms = int(srv_time_ms)
                            self._last_srv_time_recv_at = now
                        cur_frame_num = srv_frame
                        if srv_frame > 0:
                            was_synced = synced
                            synced = True
                            sync_reason = f"Live SNET_FRAME stream active (frame #{srv_frame}, {len(entities_by_id)} objects)"
                            if not was_synced:
                                uid = int(_DRX_AUTH.get("uid") or 0)
                                proof = str(_DRX_AUTH.get("proof") or "")
                                if uid > 0 and proof:
                                    self.send_reliable_cmd(f"svu 10130 {uid} 1 0 0 0 {proof}")
                                else:
                                    self.send_reliable_cmd("svu 10130 0 1")
                                self._svu_sent_at = now
                                if self._pending_sdq is not None:
                                    ans = (int(self._pending_sdq) // 10) * 4
                                    self.send_reliable_cmd(f"sda {ans}")
                                peer.send_json({
                                    "type": "drx_sync_state",
                                    "addr": self.addr,
                                    "synced": True,
                                    "reason": sync_reason,
                                    "entityCount": len(entities_by_id),
                                    "playerCount": len(self.last_players),
                                    "packets": dict(pkt_counts),
                                })
                                _emit_loading(
                                    "ready",
                                    100,
                                    f"Connected — {active_world[0] or world_name} synchronized!",
                                    {
                                        "map": active_world[0] or world_name,
                                        "entityCount": len(entities_by_id),
                                        "playerCount": len(self.last_players),
                                    },
                                )
                        # Restore baseline from frames_ring[delta_frame & 0x1FF]
                        if d_frame > 0 and frame_id_at_slot.get(d_frame & 0x1FF) == d_frame:
                            active_ents = {oid: dict(ev) for oid, ev in frames_ring[d_frame & 0x1FF].items()}
                        elif d_frame == 0:
                            active_ents = {}
                        else:
                            active_ents = {oid: dict(ev) for oid, ev in entities_by_id.items()}

                        # Client_ReadPlayerState (0x04): playerState1Desc + playerState2Desc + netEvents
                        ps_updated = False
                        cur = f_off + 13
                        if cur < len(pkt) and pkt[cur] == 0x04:
                            cur += 1
                            ps1_diff, cur = SilverbackNetDecoder.read_struct_diff(
                                pkt, cur, SilverbackNetDecoder.PLAYER_STATE1_DESC, xr_mode=True
                            )
                            if ps1_diff:
                                cur_ps.update(ps1_diff)
                                ps_updated = True
                            ps2_diff, cur = SilverbackNetDecoder.read_struct_diff(
                                pkt, cur, SilverbackNetDecoder.PLAYER_STATE2_DESC, xr_mode=True
                            )
                            if ps2_diff:
                                cur_ps2.update(ps2_diff)
                                ps_updated = True
                            ps_evs, cur = SilverbackNetDecoder.read_net_events(pkt, cur)
                            if ps_evs:
                                ps_updated = True
                        if cur < len(pkt) and pkt[cur] == 0x03:
                            pos = cur + 1
                    elif unrel_op == 0x06 and f_off + 7 <= len(pkt):
                        # SNET_FRAME_CONTINUED: <int32 frame_num><uint8 chunk_idx><0x03>
                        ps_updated = False
                        cont_frame = struct.unpack_from("<i", pkt, f_off + 1)[0]
                        chunk_idx = pkt[f_off + 5]
                        if cont_frame == pending_frame_num[0] and chunk_idx == pending_chunk[0] and pkt[f_off + 6] == 0x03:
                            cur_frame_num = cont_frame
                            active_ents = pending_ents
                            pending_chunk[0] = chunk_idx + 1
                            pos = f_off + 7
                    else:
                        ps_updated = False

                    updated_any = bool(ps_updated)
                    parsed_ok = pos > 0
                    _unit_type_tokens = (
                        "worker", "nomad", "savage", "legionnaire", "medic", "chaplain",
                        "ballista", "catapult", "scavenger", "stalker", "predator",
                        "summoner", "behemoth",
                        "monkit", "kongor", "bearloth", "oschore", "chiprel", "gerkat",
                    )
                    _building_type_tokens = (
                        "stronghold", "lair", "armory", "arsenal", "garrison", "lab", "research",
                        "siege", "tower", "outpost", "nexus", "arcana", "spire", "sanctuary",
                        "charmshrine", "monastery", "factory", "shrine", "burrow", "gateway",
                        "spawnflag",
                    )
                    if active_ents is not None and parsed_ok:
                        while pos > 0 and pos + 2 <= len(pkt):
                            header = struct.unpack_from("<H", pkt, pos)[0]
                            pos += 2
                            if header == 0x4000:
                                fragmented = True
                                break
                            if header == 0x2000:
                                break
                            obj_id = header & 0x03FF
                            has_events = bool(header & 0x0800)
                            removed = bool(header & 0x9000)
                            if removed:
                                active_ents.pop(obj_id, None)
                                updated_any = True
                                continue
                            fields1, next_pos = SilverbackNetDecoder.read_struct_diff(
                                pkt, pos, SilverbackNetDecoder.XR_BASE_OBJECT_DESC, xr_mode=True
                            )
                            if next_pos <= pos:
                                break
                            fields2, next_pos2 = SilverbackNetDecoder.read_struct_diff(
                                pkt, next_pos, SilverbackNetDecoder.XR_BASE_OBJECT2_DESC, xr_mode=True
                            )
                            pos = next_pos2
                            ent_events: list[tuple[int, int, int]] = []
                            if has_events:
                                ent_events, pos = SilverbackNetDecoder.read_net_events(pkt, pos)
                            fields = {**fields1, **fields2}
                            if fields or ent_events:
                                ent = active_ents.get(obj_id, {"id": obj_id})
                                prev_x, prev_z = ent.get("x"), ent.get("z")
                                if fields:
                                    ent.update(fields)
                                if "pos_x" in ent and "pos_y" in ent:
                                    wh = float(world_half[0])
                                    wx = (float(ent["pos_x"]) * world_scale) - wh
                                    wz = wh - (float(ent["pos_y"]) * world_scale)
                                    wy = float(ent.get("pos_z", 0.0)) * world_scale
                                    if -wh <= wx <= wh and -wh <= wz <= wh:
                                        ent["x"] = round(wx, 2)
                                        ent["z"] = round(wz, 2)
                                        ent["y"] = round(wy, 2)
                                        updated_any = True
                                if "ang_z" in ent:
                                    ent["yaw"] = round((float(ent["ang_z"]) * (math.pi / 180.0)) + math.pi, 3)
                                if "ang_x" in ent:
                                    raw_ax = float(ent["ang_x"])
                                    if raw_ax > 180.0:
                                        raw_ax -= 360.0
                                    ent["pitch"] = round(raw_ax * (math.pi / 180.0), 3)
                                t_id = ent.get("type")
                                if t_id is not None:
                                    if int(t_id) == 0:
                                        t_name = ""
                                        ent["typeName"] = ""
                                    else:
                                        t_name = self.object_types.get(int(t_id)) or self.state_strings.get(str(t_id), "")
                                        if t_name:
                                            ent["typeName"] = t_name
                                else:
                                    t_name = str(ent.get("typeName") or "")
                                w_id = ent.get("weapon")
                                if w_id is not None and int(w_id) > 0:
                                    ent["weaponName"] = self.object_types.get(int(w_id), "")
                                t_low = t_name.lower()
                                is_wep_proj = t_low.endswith("_weapon") or t_low.endswith("_proj")
                                is_unit = bool(t_name) and (not is_wep_proj) and (obj_id < 128 or any(tok in t_low for tok in _unit_type_tokens))
                                is_bldg = (not is_unit) and (not is_wep_proj) and (
                                    t_low == "spawnflag"
                                    or (t_low.startswith(("human_", "beast_")) and any(tok in t_low for tok in _building_type_tokens))
                                )
                                _dep_tokens = ("landmine", "fire_trap", "snare", "motion_sensor", "relocater", "goodiebag")
                                is_dep = (not is_unit) and (not is_bldg) and (not is_wep_proj) and bool(t_low) and any(tok in t_low for tok in _dep_tokens)
                                _non_proj = ("gold_mine", "redstone_mine", "_mine", "prop_", "tree", "goodie", "spawnflag", "npc_")
                                is_proj = (
                                    (not is_unit)
                                    and (not is_bldg)
                                    and (not is_dep)
                                    and bool(t_low)
                                    and (not any(nt in t_low for nt in _non_proj))
                                    and (is_wep_proj or any(tok in t_low for tok in _proj_type_tokens))
                                )
                                ent["isUnit"] = is_unit
                                ent["isBuilding"] = is_bldg
                                ent["isDeployable"] = is_dep
                                ent["isProjectile"] = is_proj
                                if ent_events:
                                    for ev_t, ev_p1, ev_p2 in ent_events:
                                        if ev_t in (1, 2, 3, 4, 5, 6, 9, 10, 14, 15, 16, 17, 29, 30, 31, 32, 34, 35, 37, 38, 39, 40, 48, 50, 51) and len(pending_events) < 48:
                                            pending_events.append({
                                                "entId": obj_id,
                                                "type": ev_t,
                                                "p1": ev_p1,
                                                "p2": ev_p2,
                                                "x": ent.get("x"),
                                                "y": ent.get("y", 0.0),
                                                "z": ent.get("z"),
                                            })
                                vx = float(ent.get("vel_x") or 0.0)
                                vy = float(ent.get("vel_y") or 0.0)
                                moved_pos = (
                                    prev_x is not None and prev_z is not None and "x" in ent and "z" in ent
                                    and (abs(ent["x"] - prev_x) > 0.02 or abs(ent["z"] - prev_z) > 0.02)
                                )
                                ent["isMoving"] = (abs(vx) + abs(vy) > 4.0) or moved_pos
                                if "health" in ent:
                                    ent["hp"] = max(0, int(ent["health"]))
                                if int(ent.get("anim") or 0) in (71, 72, 73, 74, 75, 116, 118):
                                    ent["hp"] = 0
                                if "full_health" in ent:
                                    raw_fh = int(ent["full_health"])
                                    if 0 < raw_fh <= 100000:
                                        ent["maxHp"] = raw_fh
                                    else:
                                        ent["maxHp"] = max(250, ent.get("hp", 250))
                                elif "hp" in ent and "maxHp" not in ent:
                                    ent["maxHp"] = max(100, ent["hp"])
                                active_ents[obj_id] = ent
                                pkt_counts["entities"] += 1

                        if cur_frame_num > 0:
                            if fragmented:
                                if unrel_op == 0x05:
                                    pending_frame_num[0] = cur_frame_num
                                    pending_chunk[0] = 1
                                    pending_ents = active_ents
                            else:
                                slot = cur_frame_num & 0x1FF
                                frames_ring[slot] = active_ents
                                frame_id_at_slot[slot] = cur_frame_num
                                entities_by_id = active_ents
                                self.last_srv_frame = cur_frame_num

                    force_emit_now = bool(self._force_snapshot_emit)
                    if not fragmented and (
                        updated_any
                        or force_emit_now
                        or (now - last_snapshot_emit >= 0.25 and (entities_by_id or self.client_state_strings))
                    ):
                        self._force_snapshot_emit = False
                        unit_ents = sorted(
                            [
                                e for e in entities_by_id.values()
                                if "x" in e and "z" in e and e.get("isUnit") and not (int(e.get("exflags") or 0) & 0x40)
                            ],
                            key=lambda x: int(x.get("id", 0)),
                        )
                        building_ents = sorted(
                            [
                                e for e in entities_by_id.values()
                                if "x" in e and "z" in e and e.get("isBuilding")
                            ],
                            key=lambda x: int(x.get("id", 0)),
                        )
                        fresh_spawn_ids: dict[int, int] = {}
                        for tidx in (1, 2):
                            cc_raw = str(self._team_state_strings.get(tidx, {}).get("C") or "").strip()
                            if cc_raw.isdigit() and int(cc_raw) > 0:
                                fresh_spawn_ids[tidx] = int(cc_raw)
                        for b_ent in building_ents:
                            bt_low = str(b_ent.get("typeName") or "").lower()
                            b_team = int(b_ent.get("team") or 0)
                            if b_team in (1, 2) and any(
                                tok in bt_low
                                for tok in ("stronghold", "lair", "garrison", "sub_lair", "sublair", "outpost", "burrow", "spawnflag")
                            ):
                                is_hq_b = ("stronghold" in bt_low or "lair" in bt_low) and "sub" not in bt_low
                                if b_team not in fresh_spawn_ids or is_hq_b:
                                    fresh_spawn_ids[b_team] = int(b_ent["id"])
                        if fresh_spawn_ids:
                            self._team_spawn_ids.update(fresh_spawn_ids)
                        local_cinfo_team = self._sync_client_state_meta()

                        # Decode live local PLAYER_STATE1 into pov_state
                        pov_state: dict[str, object] | None = None
                        if "ps1_1" in cur_ps and "ps1_2" in cur_ps:
                            wh = float(world_half[0])
                            pvx = (float(cur_ps["ps1_1"]) * world_scale) - wh
                            pvz = wh - (float(cur_ps["ps1_2"]) * world_scale)
                            pvy = float(cur_ps.get("ps1_3", 0.0)) * world_scale
                            if -wh <= pvx <= wh and -wh <= pvz <= wh:
                                raw_pitch = float(cur_ps.get("ps1_4", 0.0))
                                if raw_pitch > 180.0:
                                    raw_pitch -= 360.0
                                raw_roll = float(cur_ps.get("ps1_5", 0.0))
                                if raw_roll > 180.0:
                                    raw_roll -= 360.0
                                raw_yaw = float(cur_ps.get("ps1_6", 0.0))
                                ps_vel_x = round(float(cur_ps.get("ps1_7") or 0.0), 3)
                                ps_vel_y = round(float(cur_ps.get("ps1_8") or 0.0), 3)
                                ps_vel_z = round(float(cur_ps.get("ps1_9") or 0.0), 3)
                                ps_hp = max(0, int(cur_ps["ps1_16"])) if "ps1_16" in cur_ps else 0
                                ps_max_hp = int(cur_ps.get("ps1_90") or 0)
                                ps_type_id = int(cur_ps.get("ps1_89") or 0)
                                ps_type_name = (
                                    self.object_types.get(ps_type_id)
                                    or self.state_strings.get(str(ps_type_id), "")
                                ) if ps_type_id else ""
                                ps_status = int(cur_ps.get("ps1_96") or 0)
                                ps_respawn_time_ms = int(cur_ps.get("ps1_30") or 0)
                                ps_respawn_flag = int(cur_ps.get("ps1_97") or 0)
                                ps_respawn_rem_sec = (
                                    round(max(0.0, (ps_respawn_time_ms - int(self._last_srv_time_ms or 0)) / 1000.0), 3)
                                    if ps_respawn_time_ms > int(self._last_srv_time_ms or 0)
                                    else 0.0
                                )
                                ps_flags = int(cur_ps.get("ps1_17") or 0)
                                ps_wpn_state = int(cur_ps.get("ps1_28") or 0)
                                ps_slot_34 = int(cur_ps.get("ps1_34") or 0)
                                ps_slot_38 = int(cur_ps.get("ps1_38") or 0)
                                # Official Silverback ps1_28 holds the active inventory slot index (0..15)
                                if "ps1_28" in cur_ps and 0 <= ps_wpn_state < 16:
                                    ps_slot = ps_wpn_state
                                else:
                                    ps_slot = ps_slot_34 if "ps1_34" in cur_ps else ps_slot_38
                                ps_states = [
                                    int(cur_ps.get(f"ps1_{si}") or 0)
                                    for si in range(98, 106)
                                    if int(cur_ps.get(f"ps1_{si}") or 0) > 0
                                ]
                                ps_inventory: list[dict[str, object]] = []
                                ps_inv_by_slot: dict[int, dict[str, object]] = {}
                                for inv_idx in range(16):
                                    inv_tid = int(cur_ps.get(f"ps1_{73 + inv_idx}") or 0)
                                    if inv_tid > 0:
                                        inv_ammo_raw = cur_ps.get(f"ps1_{57 + inv_idx}")
                                        inv_entry = {
                                            "slot": inv_idx,
                                            "id": inv_tid,
                                            "name": self.object_types.get(inv_tid, ""),
                                            "ammo": int(inv_ammo_raw) if inv_ammo_raw is not None else -1,
                                        }
                                        ps_inventory.append(inv_entry)
                                        ps_inv_by_slot[inv_idx] = inv_entry
                                active_inv = ps_inv_by_slot.get(ps_slot)
                                if active_inv is not None:
                                    ps_wep_id = int(active_inv["id"])
                                    ps_wep_name = str(active_inv["name"])
                                    ps_ammo = int(active_inv["ammo"])
                                else:
                                    ps_wep_id = int(cur_ps.get("ps1_74") or cur_ps.get("ps1_73") or 0)
                                    ps_wep_name = self.object_types.get(ps_wep_id, "") if ps_wep_id else ""
                                    ps_ammo = int(cur_ps["ps1_58"]) if "ps1_58" in cur_ps and cur_ps["ps1_58"] is not None else -1
                                ps_mana = int(cur_ps.get("ps1_40") or 0)
                                ps_xp = int(cur_ps.get("ps1_35") or 0)
                                self._last_pov_status = ps_status
                                self._last_pov_hp = ps_hp
                                self._last_pov_respawn_flag = ps_respawn_flag
                                self._last_pov_respawn_time_ms = ps_respawn_time_ms
                                if ps_status in (1, 2):
                                    pending_buys = getattr(self, "_pending_loadout_purchases", None)
                                    if pending_buys:
                                        missing_buys = [
                                            (tid, sl)
                                            for (tid, sl) in pending_buys
                                            if ps_inv_by_slot.get(sl, {}).get("id") != tid
                                        ]
                                        if missing_buys and (time.monotonic() - getattr(self, "_last_buy_retry_at", 0.0)) >= 0.4:
                                            self._last_buy_retry_at = time.monotonic()
                                            for tid, sl in missing_buys:
                                                self.send_reliable_cmd(f"give {tid} {sl}")
                                elif ps_status == 4 and ps_hp > 0:
                                    self._last_deploy_cmd = None
                                    self._pending_loadout_purchases = []
                                ps_input_seq = int(cur_ps.get("ps1_0") or 0)
                                if ps_input_seq == 0:
                                    self._last_acked_client_seq = 0
                                    acked_client_seq = 0
                                else:
                                    acked_client_seq = self._last_acked_client_seq
                                    if self._client_seq_by_srv_seq:
                                        if ps_input_seq in self._client_seq_by_srv_seq:
                                            acked_client_seq = self._client_seq_by_srv_seq[ps_input_seq]
                                        else:
                                            best_srv = 0
                                            for s_seq, c_seq in self._client_seq_by_srv_seq.items():
                                                if s_seq <= ps_input_seq and s_seq > best_srv:
                                                    best_srv = s_seq
                                                    acked_client_seq = c_seq
                                        if acked_client_seq > self._last_acked_client_seq:
                                            self._last_acked_client_seq = acked_client_seq
                                        if len(self._client_seq_by_srv_seq) > 256:
                                            cutoff = ps_input_seq - 128
                                            self._client_seq_by_srv_seq = {
                                                k: v for k, v in self._client_seq_by_srv_seq.items() if k >= cutoff
                                            }
                                pov_state = {
                                    "x": round(pvx, 3),
                                    "y": round(pvy, 3),
                                    "z": round(pvz, 3),
                                    "vel_x": ps_vel_x,
                                    "vel_y": ps_vel_y,
                                    "vel_z": ps_vel_z,
                                    "pitch": round(math.radians(raw_pitch), 4),
                                    "roll": round(math.radians(raw_roll), 4),
                                    "yaw": round(math.radians(raw_yaw) + math.pi, 4),
                                    "anim": int(cur_ps.get("ps1_11") or 0),
                                    "anim2": int(cur_ps.get("ps1_12") or 0),
                                    "anim3": int(cur_ps.get("ps1_13") or 0),
                                    "wpState": int(cur_ps.get("ps1_13") or 0),
                                    "wpStateFlags": int(cur_ps.get("ps1_20") or 0),
                                    "wpStateTime": int(cur_ps.get("ps1_25") or 0),
                                    "inputSequence": ps_input_seq,
                                    "ackedClientSeq": acked_client_seq,
                                    "serverTimeMs": int(self._last_srv_time_ms),
                                    "flags": ps_flags,
                                    "weaponState": ps_wpn_state,
                                    "physMode": int(cur_ps.get("ps1_15") or 0),
                                    "slot": ps_slot,
                                    "ammo": ps_ammo,
                                    "stamina": int(cur_ps.get("ps1_14") or 0),
                                    "maxStamina": int(cur_ps.get("ps1_91") or 0),
                                    "hp": ps_hp,
                                    "maxHp": ps_max_hp if ps_max_hp > 0 else max(250, ps_hp),
                                    "typeName": ps_type_name,
                                    "status": ps_status,
                                    "respawnTimeMs": ps_respawn_time_ms,
                                    "respawnFlag": ps_respawn_flag,
                                    "respawnRemainingSec": ps_respawn_rem_sec,
                                    "level": int(cur_ps.get("ps1_36") or 1),
                                    "xp": ps_xp,
                                    "mana": ps_mana,
                                    "gold": int(cur_ps.get("ps1_37") or 0),
                                    "weapon": ps_wep_id,
                                    "weaponName": ps_wep_name,
                                    "inventory": ps_inventory,
                                    "states": ps_states,
                                    "clientNum": self.local_client_num,
                                }
                                if cur_ps2:
                                    ps2_compact = {k: v for k, v in cur_ps2.items() if v not in (0, 0.0, None)}
                                    if ps2_compact:
                                        pov_state["ps2"] = ps2_compact
                        if ps_evs:
                            ps_eid = self.local_client_num if self.local_client_num is not None else int(cur_ps.get("ps1_114") or 0)
                            for ev_t, ev_p1, ev_p2 in ps_evs:
                                if len(pending_events) < 64:
                                    pending_events.append({
                                        "entId": ps_eid,
                                        "type": ev_t,
                                        "p1": ev_p1,
                                        "p2": ev_p2,
                                        "x": pov_state["x"] if pov_state else None,
                                        "y": pov_state["y"] if pov_state else 0.0,
                                        "z": pov_state["z"] if pov_state else None,
                                        "fromPlayerState": True,
                                    })

                        # Map players 1-to-1 by obj_id == client_num (state strings 14 + client_num)
                        score_by_name = {
                            str(p.get("name", "")): int(p.get("score") or 0)
                            for p in self.last_players
                            if p.get("name")
                        }
                        synced_players: list[dict[str, object]] = []
                        if self.client_state_strings:
                            for cid, cinfo in sorted(self.client_state_strings.items()):
                                raw_cname = str(cinfo.get("n") or "").strip()
                                cname = re.sub(r"\^(?:clan \d+\^|\d+|[a-zA-Z])", "", raw_cname).strip() or raw_cname
                                if not cname:
                                    continue
                                c_team_val = self._parse_team_str(cinfo.get("t"), default=0)
                                t_info = self._team_state_strings.get(c_team_val, {}) if c_team_val in (1, 2) else {}
                                is_cmdr = (
                                    c_team_val in (1, 2)
                                    and str(t_info.get("c") or "-1") == str(cid)
                                ) or (cid == self.local_client_num and bool(self._is_commander))
                                ut_id = int(cinfo["ut"]) if str(cinfo.get("ut") or "").isdigit() else 0
                                ut_name = (
                                    self.object_types.get(ut_id)
                                    or self.state_strings.get(str(ut_id), "")
                                ) if ut_id > 0 else ""
                                p_rec: dict[str, object] = {
                                    "name": cname,
                                    "score": score_by_name.get(cname, 0),
                                    "client_num": cid,
                                    "team": c_team_val,
                                    "isSpectator": bool(c_team_val == 0),
                                    "isOfficer": str(cinfo.get("o") or "0") == "1",
                                    "isCommander": bool(is_cmdr),
                                    "squad": int(cinfo["sq"]) if str(cinfo.get("sq") or "").isdigit() else 0,
                                    "gold": int(cinfo["g"]) if str(cinfo.get("g") or "").isdigit() else 0,
                                    "uid": int(cinfo["u"]) if str(cinfo.get("u") or "").isdigit() else 0,
                                    "clanId": int(cinfo["c"]) if str(cinfo.get("c") or "").isdigit() else 0,
                                    "typeName": ut_name,
                                    "entity_id": cid,
                                }
                                matched_ent = entities_by_id.get(cid)
                                if (
                                    matched_ent
                                    and matched_ent.get("isUnit")
                                    and matched_ent.get("typeName")
                                    and "x" in matched_ent
                                    and "z" in matched_ent
                                ):
                                    p_rec["x"] = matched_ent["x"]
                                    p_rec["z"] = matched_ent["z"]
                                    p_rec["y"] = matched_ent.get("y", 0.0)
                                    p_rec["yaw"] = matched_ent.get("yaw", 0.0)
                                    p_rec["pitch"] = matched_ent.get("pitch", 0.0)
                                    p_rec["vel_x"] = float(matched_ent.get("vel_x") or 0.0)
                                    p_rec["vel_y"] = float(matched_ent.get("vel_y") or 0.0)
                                    p_rec["vel_z"] = float(matched_ent.get("vel_z") or 0.0)
                                    p_rec["isMoving"] = bool(matched_ent.get("isMoving"))
                                    p_rec["typeName"] = matched_ent.get("typeName", "")
                                    p_rec["anim"] = int(matched_ent.get("anim") or 0)
                                    p_rec["anim2"] = int(matched_ent.get("anim2") or 0)
                                    p_rec["weapon"] = int(matched_ent.get("weapon") or 0)
                                    p_rec["weaponName"] = str(matched_ent.get("weaponName") or "")
                                    p_rec["flags"] = int(matched_ent.get("exflags") or 0)
                                    p_rec["states"] = [int(matched_ent[f"state{si}"]) for si in range(8) if int(matched_ent.get(f"state{si}") or 0) > 0]
                                    p_rec["health"] = int(matched_ent.get("hp") if "hp" in matched_ent else (matched_ent.get("health") or 100))
                                    p_rec["full_health"] = int(matched_ent.get("maxHp") or max(100, p_rec["health"]))
                                    p_rec["team"] = c_team_val if c_team_val in (0, 1, 2) else int(matched_ent.get("team") or 1)
                                    p_rec["isSpectator"] = bool(p_rec["team"] == 0)
                                elif cid == self.local_client_num and pov_state and int(pov_state.get("hp") or 0) > 0 and pov_state.get("typeName"):
                                    p_rec.update({
                                        "x": pov_state["x"],
                                        "y": pov_state["y"],
                                        "z": pov_state["z"],
                                        "yaw": pov_state["yaw"],
                                        "pitch": pov_state["pitch"],
                                        "vel_x": float(pov_state.get("vel_x") or 0.0),
                                        "vel_y": float(pov_state.get("vel_y") or 0.0),
                                        "vel_z": float(pov_state.get("vel_z") or 0.0),
                                        "isMoving": (abs(float(pov_state.get("vel_x") or 0.0)) + abs(float(pov_state.get("vel_y") or 0.0)) > 4.0) or (int(pov_state.get("anim") or 0) in (18, 19, 20, 21, 22, 23, 26, 27, 28, 29)),
                                        "typeName": pov_state["typeName"],
                                        "anim": pov_state["anim"],
                                        "anim2": pov_state["anim2"],
                                        "weapon": pov_state["weapon"],
                                        "weaponName": pov_state["weaponName"],
                                        "flags": int(pov_state.get("flags") or 0),
                                        "states": list(pov_state.get("states") or []),
                                        "health": pov_state["hp"],
                                        "full_health": pov_state["maxHp"],
                                        "stamina": pov_state["stamina"],
                                        "level": pov_state["level"],
                                        "team": c_team_val,
                                        "isSpectator": bool(c_team_val == 0),
                                    })
                                synced_players.append(p_rec)
                        if synced_players:
                            self.last_players = synced_players

                        emit_interval = 0.015 if (entities_by_id or pov_state) else 0.20
                        if (
                            now - last_snapshot_emit >= emit_interval
                            or force_emit_now
                            or (ps_updated and now - last_snapshot_emit >= 0.012)
                        ):
                            last_snapshot_emit = now
                            def _ss_float(k: str, default: float) -> float:
                                try:
                                    return float(self.state_strings.get(k, default))
                                except (TypeError, ValueError):
                                    return default
                            drx_physics = {
                                "worldScale": round(float(world_scale), 6),
                                "p_speed": _ss_float("p_speed", 2.8),
                                "p_sprintSpeed": _ss_float("p_sprintSpeed", 1.4),
                                "p_autoRunSpeed": _ss_float("p_autoRunSpeed", 1.8),
                                "p_autoRunTime": _ss_float("p_autoRunTime", 4000.0),
                                "p_backwardsSpeed": _ss_float("p_backwardsSpeed", 0.5),
                                "p_strafeSpeed": _ss_float("p_strafeSpeed", 1.0),
                                "p_attackingSpeed": _ss_float("p_attackingSpeed", 0.8),
                                "p_blockSpeed": _ss_float("p_blockSpeed", 0.0),
                                "p_waterspeed": _ss_float("p_waterspeed", 0.95),
                                "p_groundfriction": _ss_float("p_groundfriction", 10.0),
                                "p_aircontrol": _ss_float("p_aircontrol", 1.5),
                                "p_gravity": _ss_float("p_gravity", 1.0),
                                "p_jumpheight": _ss_float("p_jumpheight", 1.0),
                                "p_staminaDepleteSpeed": _ss_float("p_staminaDepleteSpeed", 1.2),
                                "p_sprintDeadZone": _ss_float("p_sprintDeadZone", 1000.0),
                                "p_jumpStaminaCost": _ss_float("p_jumpStaminaCost", 0.0),
                                "p_sprintRegainDelay": _ss_float("p_sprintRegainDelay", 200.0),
                                "p_sprintRegenFast": _ss_float("p_sprintRegenFast", 1.5),
                                "p_sprintRegenSlow": _ss_float("p_sprintRegenSlow", 0.75),
                                "svr_realfps": _ss_float("svr_realfps", 40.0),
                            }
                            proj_ents = sorted(
                                [
                                    e for e in entities_by_id.values()
                                    if "x" in e and "z" in e and e.get("isProjectile")
                                ],
                                key=lambda x: int(x.get("id", 0)),
                            )
                            def _compact(e: dict[str, object]) -> dict[str, object]:
                                out: dict[str, object] = {
                                    "id": e.get("id"),
                                    "x": e.get("x"),
                                    "y": e.get("y", 0.0),
                                    "z": e.get("z"),
                                    "yaw": e.get("yaw", 0.0),
                                    "pitch": e.get("pitch", 0.0),
                                    "typeName": e.get("typeName", ""),
                                    "weapon": int(e.get("weapon") or 0),
                                    "weaponName": str(e.get("weaponName") or ""),
                                    "team": e.get("team", 1),
                                    "hp": e.get("hp", 250),
                                    "maxHp": e.get("maxHp", 250),
                                    "isMoving": bool(e.get("isMoving")),
                                    "vel_x": float(e.get("vel_x") or 0.0),
                                    "vel_y": float(e.get("vel_y") or 0.0),
                                    "vel_z": float(e.get("vel_z") or 0.0),
                                    "anim": int(e.get("anim") or 0),
                                    "anim2": int(e.get("anim2") or 0),
                                    "flags": int(e.get("objflags") or 0),
                                    "exflags": int(e.get("exflags") or 0),
                                    "state": int(e.get("state") or 0),
                                }
                                if "bmin_x" in e or "bmin_y" in e or "bmin_z" in e:
                                    out["bmin"] = [
                                        round(float(e.get("bmin_x") or 0.0), 2),
                                        round(float(e.get("bmin_y") or 0.0), 2),
                                        round(float(e.get("bmin_z") or 0.0), 2),
                                    ]
                                o2_compact = {
                                    k: v for k, v in e.items()
                                    if k.startswith("o2_") and v not in (0, 0.0, None)
                                }
                                if o2_compact:
                                    out["obj2"] = o2_compact
                                return out
                            ev_batch = pending_events[:]
                            pending_events.clear()
                            dep_ents = [
                                e for e in entities_by_id.values()
                                if "x" in e and "z" in e and e.get("isDeployable")
                            ]
                            merged_team_stats: dict[str, dict[str, object]] = {}
                            for tidx in (1, 2):
                                merged_t: dict[str, object] = {}
                                if tidx in self._team_state_strings:
                                    merged_t.update(self._team_state_strings[tidx])
                                if tidx in self._team_stats:
                                    merged_t.update(self._team_stats[tidx])
                                if tidx in self._team_resources and self._team_resources[tidx]:
                                    # Live `tr` team resource updates are authoritative over ST_TEAM_STATS zeros
                                    merged_t.update(self._team_resources[tidx])
                                merged_team_stats[str(tidx)] = merged_t
                            peer.send_json({
                                "type": "drx_snapshot",
                                "addr": self.addr,
                                "players": self.last_players,
                                "entities": [_compact(e) for e in unit_ents],
                                "buildings": [_compact(b) for b in building_ents],
                                "deployables": [_compact(dp) for dp in dep_ents],
                                "projectiles": [_compact(pr) for pr in proj_ents],
                                "events": ev_batch,
                                "pov": pov_state,
                                "physics": drx_physics,
                                "localClientNum": self.local_client_num,
                                "localTeam": local_cinfo_team,
                                "requestedTeam": int(self.team),
                                "teamJoined": bool(self._team_joined),
                                "teamBlockedReason": self._team_join_blocked_reason,
                                "teamCooldownSec": round(max(0.0, self._team_join_cooldown_until - now), 1) if self._team_join_cooldown_until > now else 0.0,
                                "teamStats": merged_team_stats,
                                "researchCounts": dict(self._team_research_counts),
                                "allUnitsAvailable": str(self.state_strings.get("g_allunitsavailable") or self.state_strings.get("g_allUnitsAvailable") or "0").strip() == "1",
                                "allWeaponsAvailable": str(self.state_strings.get("g_allweaponsavailable") or self.state_strings.get("g_allWeaponsAvailable") or "0").strip() == "1",
                                "isCommander": bool(self._is_commander),
                                "voteActive": bool(self._vote_active),
                                "commanderPending": bool(self._pending_commander),
                                "serverTime": round(now, 2),
                            })

        t = threading.Thread(target=_loop, daemon=True)
        t.start()

    def send_input(self, inp: dict[str, object], from_user: bool = True) -> bool:
        if not self.connected or self.sock is None:
            return False
        try:
            now_mono = time.monotonic()
            if self._last_srv_time_ms > 0 and self._last_srv_time_recv_at > 0.0:
                elapsed_srv_ms = int(clamp(round((now_mono - self._last_srv_time_recv_at) * 1000.0), 0, 500))
                now_ms = (self._last_srv_time_ms + elapsed_srv_ms) & 0x7FFFFFFF
            else:
                now_ms = int(now_mono * 1000) & 0x7FFFFFFF
            if not from_user:
                self.unreliable_seq_out += 1
                self.input_seq_out += 1
                # Silverback BSDSock unreliable header magic is 0x00234C9E (flags=0); num_cmds=0 is valid frame-ACK keepalive.
                pkt = struct.pack(
                    "<IBhBiBii",
                    0x00234C9E,
                    0,
                    self.client_id,
                    0x03,
                    int(self.last_srv_frame),
                    0,
                    self.input_seq_out,
                    now_ms,
                )
                self.sock.sendto(pkt, (self.host, self.port))
                return True
            self._last_user_input_at = now_mono
            raw_delta_ms = inp.get("deltaMs")
            if raw_delta_ms is not None:
                try:
                    delta_ms = int(round(float(raw_delta_ms)))
                except (TypeError, ValueError):
                    delta_ms = 48
            elif self._last_input_sent_mono > 0.0:
                delta_ms = int(round((now_mono - self._last_input_sent_mono) * 1000.0))
            else:
                delta_ms = 48
            # silverback.bin Server_CNET_INPUTSTATE (svr_stopabusivefps=1 @ 0x144b52) zeroes delta_msec <= 11!
            delta_ms = int(clamp(delta_ms, 12, 255))
            self._last_input_sent_mono = now_mono
            if "yaw" in inp and inp.get("yaw") is not None:
                raw_yaw = float(inp.get("yaw") or 0.0)
                self._last_sent_yaw = raw_yaw
            else:
                raw_yaw = float(getattr(self, "_last_sent_yaw", 0.0) or 0.0)
            # Client world yaw adds +pi to server ang_z (demo_replay.py), and SV_ProcessClientPhysics
            # decodes int16 via val * (360.0 / 65536.0) centered at 0.
            ang_z_deg = (math.degrees(raw_yaw) if abs(raw_yaw) <= 6.3 else raw_yaw) - 180.0
            yaw_wrapped = ((ang_z_deg + 180.0) % 360.0) - 180.0
            yaw_i16 = int(clamp(round(yaw_wrapped * (65536.0 / 360.0)), -32768, 32767))
            if "pitch" in inp and inp.get("pitch") is not None:
                raw_pitch_in = float(inp.get("pitch") or 0.0)
                self._last_sent_pitch = raw_pitch_in
            else:
                raw_pitch_in = float(getattr(self, "_last_sent_pitch", 0.0) or 0.0)
            pitch_deg = clamp(math.degrees(raw_pitch_in), -89.0, 89.0)
            pitch_i16 = int(clamp(round(pitch_deg * (65536.0 / 360.0)), -32768, 32767))
            if "buttons" in inp and inp.get("buttons") is not None:
                raw_buttons = int(inp.get("buttons") or 0) & 0xFF
                self._last_sent_buttons = raw_buttons
            else:
                raw_buttons = int(getattr(self, "_last_sent_buttons", 0) or 0) & 0xFF
            if "fwd" in inp and inp.get("fwd") is not None:
                fwd = float(inp.get("fwd") or 0.0)
                self._last_sent_fwd = fwd
            else:
                fwd = float(getattr(self, "_last_sent_fwd", 0.0) or 0.0)
            if "strafe" in inp and inp.get("strafe") is not None:
                strafe = float(inp.get("strafe") or 0.0)
                self._last_sent_strafe = strafe
            else:
                strafe = float(getattr(self, "_last_sent_strafe", 0.0) or 0.0)
            movement = 0
            if fwd > 0.1:
                movement |= 0x01
            elif fwd < -0.1:
                movement |= 0x02
            if strafe < -0.1:
                movement |= 0x04
            elif strafe > 0.1:
                movement |= 0x08
            if raw_buttons & 4:
                movement |= 0x10  # move_up (jump)
            # Savage default_binds.cfg + Input_GetButtons: 0x01=button1(attack), 0x02=button2(block/leap),
            # 0x04=button3(use), 0x08=button4(shift sprint)
            buttons_u8 = (
                (raw_buttons & 0x03)
                | (0x08 if (raw_buttons & 8) else 0)
                | (0x04 if (raw_buttons & 16) else 0)
            )
            self.unreliable_seq_out += 1
            self.input_seq_out += 1
            raw_cseq = inp.get("clientSeq")
            if raw_cseq is not None:
                try:
                    cseq_int = int(raw_cseq)
                    if cseq_int > 0:
                        self._client_seq_by_srv_seq[self.input_seq_out] = cseq_int
                        if len(self._client_seq_by_srv_seq) > 320:
                            cutoff = self.input_seq_out - 256
                            self._client_seq_by_srv_seq = {
                                k: v for k, v in self._client_seq_by_srv_seq.items() if k >= cutoff
                            }
                except (TypeError, ValueError):
                    pass
            raw_slot = inp.get("slot")
            if raw_slot is not None:
                try:
                    slot_0 = max(0, min(15, int(raw_slot) - 1)) if int(raw_slot) >= 1 else max(0, min(15, int(raw_slot)))
                    self._last_sent_inv_slot = slot_0
                except (TypeError, ValueError):
                    slot_0 = int(getattr(self, "_last_sent_inv_slot", 0) or 0)
            else:
                slot_0 = int(getattr(self, "_last_sent_inv_slot", 0) or 0)
            # CNET_INPUTSTATE (0x03): <magic=0x00234C9E><rel=0><ack=-1><op=0x03><last_frame_received><num_cmds=1><input_seq><gametime_ms><mask=0x3F><delta_ms><pitch><yaw><movement><buttons><item>
            # Official Silverback64 bit 0x20 carries the 0-based active inventory slot (item uint8 0..15).
            pkt = struct.pack(
                "<IBhBiBiiBBhhBBB",
                0x00234C9E,
                0,
                self.client_id,
                0x03,
                int(self.last_srv_frame),
                1,
                self.input_seq_out,
                now_ms,
                0x3F,
                delta_ms,
                pitch_i16,
                yaw_i16,
                movement,
                buttons_u8,
                slot_0 & 0xFF,
            )
            self.sock.sendto(pkt, (self.host, self.port))
            return True
        except Exception:
            return False

    def send_chat(self, text: str) -> bool:
        if not self.connected or self.sock is None:
            return False
        clean = str(text or "").strip()[:140]
        if not clean:
            return False
        self.seq_out += 1
        low = clean.lower()
        if low.startswith("/team "):
            cmd = b"chat_team " + clean[6:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith("/squad "):
            cmd = b"chat_squad " + clean[7:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith("/all "):
            cmd = b"chat " + clean[5:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith("/say "):
            cmd = b"chat " + clean[5:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith("/chat "):
            cmd = b"chat " + clean[6:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith("say_team "):
            cmd = b"chat_team " + clean[9:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith("say "):
            cmd = b"chat " + clean[4:].encode("latin-1", errors="replace") + b"\x00"
        elif low.startswith(("chat ", "chat_team ", "chat_squad ", "chat_selected ", "tchat ")):
            cmd = clean.encode("latin-1", errors="replace") + b"\x00"
        else:
            cmd = b"chat " + clean.encode("latin-1", errors="replace") + b"\x00"
        # CNET_MESSAGE (0x02): <seq><rel=1><client_id><op=0x02><cmd>\0
        pkt = struct.pack("<IBhB", self.seq_out, 1, self.client_id, 0x02) + cmd
        try:
            self.sock.sendto(pkt, (self.host, self.port))
            return True
        except OSError:
            return False

    @staticmethod
    def _parse_team_str(raw_t: object, default: int | None = 0) -> int | None:
        if raw_t is None:
            return default
        s = str(raw_t).strip()
        if not s:
            return default
        if s.isdigit():
            return int(s)
        if len(s) == 1 and "A" <= s <= "I":
            return ord(s) - ord("A")
        return default

    def _sync_client_state_meta(self) -> int | None:
        """Resolve local_client_num and confirm whether the server placed us on the requested team."""
        if self._authoritative_client_num is not None:
            # Always trust authoritative SNET_FINISHED_STATE_STRINGS (0x0E) client_num even when
            # the server appends a suffix like "Name(23)" due to a stale slot with the same display name.
            self.local_client_num = self._authoritative_client_num
        elif self.client_state_strings:
            local_name_low = re.sub(r"\^.", "", str(self.player_name or "")).strip().lower()
            matched_cid: int | None = None
            for cid, cinfo in sorted(self.client_state_strings.items()):
                cname_low = re.sub(r"\^.", "", str(cinfo.get("n") or "")).strip().lower()
                if local_name_low and cname_low == local_name_low:
                    matched_cid = cid
                    break
            if matched_cid is None and local_name_low:
                for cid, cinfo in sorted(self.client_state_strings.items()):
                    cname_low = re.sub(r"\^.", "", str(cinfo.get("n") or "")).strip().lower()
                    if cname_low.startswith(f"{local_name_low}("):
                        matched_cid = cid
                        break
            if matched_cid is not None:
                self.local_client_num = matched_cid
        local_team: int | None = None
        if self.local_client_num is not None and self.local_client_num in self.client_state_strings:
            cinfo = self.client_state_strings[self.local_client_num]
            srv_name = str(cinfo.get("n") or "").strip()
            if srv_name:
                self.player_name = srv_name[:40]
            local_team = self._parse_team_str(cinfo.get("t"), default=None)
            if local_team is not None:
                if local_team in (1, 2) and not self._team_requested:
                    # Server auto-restored us to our previous team on reconnect
                    self.team = local_team
                    self._team_joined = True
                    self._team_join_blocked_reason = ""
                    self._team_join_cooldown_until = 0.0
                elif local_team == int(self.team):
                    if local_team in (1, 2):
                        self._team_joined = True
                        self._team_join_blocked_reason = ""
                        self._team_join_cooldown_until = 0.0
                    elif not self._team_join_blocked_reason:
                        self._team_joined = True
                        self._team_join_cooldown_until = 0.0
                elif self._team_joined and local_team == 0 and int(self.team) in (1, 2):
                    # Server still has us as spectator despite prior optimistic flag
                    self._team_joined = False
        return local_team

    def set_team(self, team: int) -> bool:
        if not self.connected or self.sock is None:
            return False
        new_team = int(team)
        if new_team != int(self.team):
            self._team_joined = False
            self._team_join_retries = 0
            self._team_join_cooldown_until = 0.0
            self._team_join_blocked_reason = ""
            self._pending_deploy = None
            self._last_deploy_cmd = None
            self._team_research_counts.clear()
        else:
            self._team_join_blocked_reason = ""
            self._team_join_cooldown_until = 0.0
        self.team = new_team
        self._team_requested = True
        self._team_join_sent_at = time.monotonic()
        self.send_reliable_cmd("tsm 1.000000")
        ok = self.send_reliable_cmd(f"team_join {self.team}")
        self._sync_client_state_meta()
        return ok

    def send_reliable_cmd(self, cmd: str) -> bool:
        if not self.connected or self.sock is None:
            return False
        clean = str(cmd or "").strip()
        if not clean:
            return False
        self.seq_out += 1
        pkt = struct.pack("<IBhB", self.seq_out, 1, self.client_id, 0x02) + clean.encode("latin-1", errors="replace") + b"\x00"
        try:
            self.sock.sendto(pkt, (self.host, self.port))
            return True
        except OSError:
            return False

    def _resolve_object_type_id(self, object_key: str | int) -> int | None:
        if isinstance(object_key, int) or (isinstance(object_key, str) and object_key.isdigit()):
            return int(object_key)
        target = str(object_key or "").strip().lower()
        if not target:
            return None
        for oid, oname in self.object_types.items():
            if str(oname or "").strip().lower() == target:
                return int(oid)
        for k, v in self.state_strings.items():
            if str(k).isdigit() and str(v or "").strip().lower() == target:
                return int(k)
        return None

    def _drx_to_sb(self, wx: float, wy: float, wz: float) -> tuple[float, float, float]:
        wh = float(self.world_half or 160.0)
        ws = float(self.world_scale or 0.05)
        sb_x = (float(wx) + wh) / ws
        sb_y = (wh - float(wz)) / ws
        sb_z = float(wy) / ws
        return sb_x, sb_y, sb_z

    def request_commander(self, team: int | None = None) -> bool:
        if team in (1, 2):
            if not self._team_joined:
                self.team = int(team)
                self._pending_commander = True
                self._commander_retries = 0
                return True
            if int(team) != self.team:
                self.set_team(int(team))
        if self._is_commander:
            self._pending_commander = False
            return True
        self._pending_commander = True
        self._commander_retries = 0
        self._commander_retry_at = time.monotonic() + 2.0
        if not self._team_joined or self._vote_active:
            return True
        clean_name = re.sub(r"\^.", "", str(self.player_name or "")).strip()
        if self._last_pov_status == 4 and clean_name:
            return self.send_reliable_cmd(f"callvote elect {clean_name}")
        return self.send_reliable_cmd("request_commander")

    def resign_commander(self) -> bool:
        self._pending_commander = False
        self._is_commander = False
        return self.send_reliable_cmd("request_player")

    def commander_spawn_building(self, object_key: str | int, wx: float, wy: float, wz: float, yaw_rad: float = 0.0) -> dict[str, object]:
        type_id = self._resolve_object_type_id(object_key)
        if type_id is None:
            return {"ok": False, "error": f"Unknown DRX objectType: {object_key}"}
        if (self._pending_commander or self._vote_active) and not self._is_commander:
            self._pending_buildings.append({
                "objectKey": object_key,
                "x": float(wx),
                "y": float(wy),
                "z": float(wz),
                "yaw": float(yaw_rad or 0.0),
            })
            return {"ok": True, "queued": True, "cmd": "queued_spawn_bld", "typeId": type_id}
        sb_x, sb_y, sb_z = self._drx_to_sb(wx, wy, wz)
        ix, iy, iz = int(round(sb_x)), int(round(sb_y)), int(round(sb_z))
        # Client world yaw adds +pi (+180 deg) to server ang_z; subtract 180 deg when sending spawn_bld back.
        yaw_deg = int(round((math.degrees(float(yaw_rad or 0.0)) - 180.0) / 90.0) * 90) % 360
        cmd = f"spawn_bld {type_id} {ix} {iy} {iz} 0 0 {yaw_deg}"
        ok = self.send_reliable_cmd(cmd)
        if ok and iz != 0:
            self._unconfirmed_spawn_bld = {
                "typeId": type_id,
                "sb_x": ix,
                "sb_y": iy,
                "sb_z": iz,
                "yaw_deg": yaw_deg,
                "wx": float(wx),
                "wz": float(wz),
                "sent_at": time.monotonic(),
            }
        return {"ok": ok, "cmd": cmd, "typeId": type_id}

    def commander_loc_goal(self, unit_id: int, wx: float, wy: float, wz: float, queue: bool = False, goal: int = 6) -> dict[str, object]:
        sb_x, sb_y, sb_z = self._drx_to_sb(wx, wy, wz)
        verb = "qloc_goal" if queue else "loc_goal"
        self.send_reliable_cmd(f"selection 1 {int(unit_id)}")
        cmd = f"{verb} {int(goal)} {int(round(sb_x))} {int(round(sb_y))} {int(round(sb_z))}"
        ok = self.send_reliable_cmd(cmd)
        return {"ok": ok, "cmd": cmd}

    def commander_obj_goal(self, unit_id: int, target_id: int, queue: bool = False, goal: int = 7) -> dict[str, object]:
        verb = "qobj_goal" if queue else "obj_goal"
        self.send_reliable_cmd(f"selection 1 {int(unit_id)}")
        cmd = f"{verb} {int(goal)} {int(target_id)}"
        ok = self.send_reliable_cmd(cmd)
        return {"ok": ok, "cmd": cmd}

    def commander_purchase(self, object_key: str | int, target_id: int = 0) -> dict[str, object]:
        type_id = self._resolve_object_type_id(object_key)
        if type_id is None:
            return {"ok": False, "error": f"Unknown DRX objectType: {object_key}"}
        cmd = f"purchase {type_id} {int(target_id)}"
        ok = self.send_reliable_cmd(cmd)
        return {"ok": ok, "cmd": cmd, "typeId": type_id}

    def deploy_unit(
        self,
        unit_key: str,
        weapon_key: str = "",
        spawn_id: int = -1,
        item_keys: list[object] | None = None,
        is_retry: bool = False,
    ) -> dict[str, object]:
        """Select player class (`unit`), optional ranged weapon + Slot 3-5 items (`purchase`), and spawn (`spawnfrom`)."""
        clean_unit = re.sub(r"[^A-Za-z0-9_]", "", str(unit_key or "").strip())
        if not clean_unit:
            return {"ok": False, "error": "Missing unitObjectKey"}
        clean_items: list[dict[str, object]] = []
        if isinstance(item_keys, list):
            for idx, raw_it in enumerate(item_keys[:3]):
                if isinstance(raw_it, dict):
                    ok_key = re.sub(r"[^A-Za-z0-9_]", "", str(raw_it.get("objectKey") or raw_it.get("key") or "").strip())
                    try:
                        slot_num = int(raw_it.get("slot", 2 + idx))
                    except (TypeError, ValueError):
                        slot_num = 2 + idx
                else:
                    ok_key = re.sub(r"[^A-Za-z0-9_]", "", str(raw_it or "").strip())
                    slot_num = 2 + idx
                if ok_key and 2 <= slot_num <= 4:
                    clean_items.append({"slot": slot_num, "objectKey": ok_key})
        actual_team = self._sync_client_state_meta()
        if actual_team == 0 and self._team_join_blocked_reason:
            return {"ok": False, "blocked": True, "error": self._team_join_blocked_reason}
        if actual_team == 0 and int(self.team) == 0:
            return {"ok": False, "blocked": True, "error": "Still in Spectators — join a team before spawning"}
        if not self._team_joined and (actual_team in (1, 2) or self._last_pov_status == 1):
            if actual_team in (1, 2):
                self.team = actual_team
            self._team_joined = True
        if not self._team_joined:
            self._pending_deploy = {
                "unitObjectKey": clean_unit,
                "weaponObjectKey": str(weapon_key or "").strip(),
                "spawnId": int(spawn_id if spawn_id is not None else -1),
                "items": clean_items,
            }
            return {"ok": True, "queued": True, "unit": clean_unit}
        cmds: list[str] = []
        ok_u = self.send_reliable_cmd(f"unit {clean_unit}")
        cmds.append(f"unit {clean_unit}")
        clean_wep = str(weapon_key or "").strip()
        pending_buys: list[tuple[int, int]] = []
        if clean_wep:
            wep_tid = self._resolve_object_type_id(clean_wep)
            if wep_tid is not None:
                # Official Silverback64 wire protocol (verified live on 144.76.201.216:11236): `give <type_id> <slot>`
                g_cmd = f"give {wep_tid} 1"
                self.send_reliable_cmd(g_cmd)
                cmds.append(g_cmd)
                pending_buys.append((wep_tid, 1))
        for it in clean_items:
            it_key = str(it["objectKey"]).strip()
            it_tid = self._resolve_object_type_id(it_key)
            if it_tid is not None:
                sl_idx = int(it["slot"])
                it_cmd = f"give {it_tid} {sl_idx}"
                self.send_reliable_cmd(it_cmd)
                cmds.append(it_cmd)
                pending_buys.append((it_tid, sl_idx))
        self._pending_loadout_purchases = pending_buys
        sp_id = int(spawn_id if spawn_id is not None else -1)
        if sp_id < 0:
            t_idx = int(self.team or 1)
            sp_id = int(self._team_spawn_ids.get(t_idx, -1))
            if sp_id < 0:
                cc_raw = str(self._team_state_strings.get(t_idx, {}).get("C") or "").strip()
                if cc_raw.isdigit() and int(cc_raw) > 0:
                    sp_id = int(cc_raw)
        self._last_deploy_cmd = {
            "unitObjectKey": clean_unit,
            "weaponObjectKey": clean_wep,
            "spawnId": sp_id,
            "items": clean_items,
        }
        self._last_deploy_sent_at = time.monotonic()
        if not is_retry:
            self._last_deploy_retries = 0
        # If player is currently a dead corpse (status=4, hp=0), respect server respawn timer
        # and pulse IN_ATTACK once timer expires so SV_CheckRespawnTimer transitions corpse -> STATUS_UNITSELECT (1)
        if self._last_pov_status == 4 and self._last_pov_hp <= 0 and not is_retry:
            respawn_waiting = (
                self._last_pov_respawn_flag == 1
                or (self._last_pov_respawn_time_ms > 0 and self._last_srv_time_ms < self._last_pov_respawn_time_ms)
            )
            if respawn_waiting:
                return {"ok": True, "queued": True, "waitingRespawnTimer": True, "spawnId": sp_id}
            self._last_relinquish_pulse_at = time.monotonic()
            self.send_input({"buttons": 1, "deltaMs": 50}, from_user=True)
        sp_cmd = f"spawnfrom {sp_id}"
        ok_sp = self.send_reliable_cmd(sp_cmd)
        cmds.append(sp_cmd)
        return {"ok": bool(ok_u and ok_sp), "cmds": cmds, "spawnId": sp_id}

    def close(self) -> None:
        self._stream_running = False
        if self.connected and self.sock is not None:
            try:
                self.seq_out += 1
                pkt = struct.pack("<IBhB", self.seq_out, 1, self.client_id, 0x04)
                self.sock.sendto(pkt, (self.host, self.port))
                self.sock.sendto(pkt, (self.host, self.port))
            except OSError:
                pass
        self.connected = False
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
            self.sock = None


def _pick_s2z_member(
    zf: zipfile.ZipFile,
    clean_map: str,
    ext: str,
    *,
    prefer_dir: str | None = None,
    exclude_basenames: tuple[str, ...] = (),
) -> str | None:
    """Pick the canonical .s2z member for <clean_map>, strongly preferring standard world/<map>/ over -hd/."""
    ml = clean_map.lower()
    el = ext.lower()
    excl = {b.lower() for b in exclude_basenames}
    entries: list[tuple[str, str, str, str]] = []
    for raw in zf.namelist():
        norm = raw.replace("\\", "/")
        low = norm.lower()
        if not low.endswith(el):
            continue
        base = low.rsplit("/", 1)[-1]
        if base in excl:
            continue
        dir_part = low.rsplit("/", 1)[0] + "/" if "/" in low else ""
        entries.append((raw, low, dir_part, base))
    if not entries:
        return None

    def _is_hd(dir_part: str) -> bool:
        segs = [s for s in dir_part.split("/") if s]
        return any(s.endswith("-hd") or s.endswith("_hd") for s in segs)

    pref = prefer_dir.replace("\\", "/").lower() if prefer_dir else ""
    if pref and not pref.endswith("/"):
        pref += "/"
    target_base = f"{ml}{el}"
    std_dir = f"world/{ml}/"

    def _rank(item: tuple[str, str, str, str]) -> tuple[int, int, str]:
        _, low, dir_part, base = item
        hd = _is_hd(dir_part)
        if pref and dir_part == pref and base == target_base:
            tier = 0
        elif pref and dir_part == pref:
            tier = 1
        elif dir_part == std_dir and base == target_base:
            tier = 2
        elif dir_part == std_dir:
            tier = 3
        elif not hd and base == target_base:
            tier = 4
        elif not hd:
            tier = 5
        elif base == target_base:
            tier = 6
        else:
            tier = 7
        return (tier, len(low), low)

    entries.sort(key=_rank)
    return entries[0][0]


def _bake_drx_map_splat_pngs(
    zf: zipfile.ZipFile, clean_map: str, gw: int, gh: int, prefer_dir: str | None = None
) -> tuple[str | None, str | None]:
    """Generate/reuse gw*gh RGBA8 GPU splat control (R=sm1,G=sm2) and colormap+alpha (RGB=cm,A=am) PNGs."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    maps_dir = os.path.join(base_dir, "public", "assets", "maps")
    bundled_sp = os.path.join(maps_dir, f"{clean_map}_splat.png")
    bundled_cm = os.path.join(maps_dir, f"{clean_map}_cm.png")
    if os.path.isfile(bundled_sp) and os.path.isfile(bundled_cm):
        return f"/assets/maps/{clean_map}_splat.png", f"/assets/maps/{clean_map}_cm.png"

    cache_sp = os.path.join(maps_dir, f"_cache_{clean_map}_splat_v2.png")
    cache_cm = os.path.join(maps_dir, f"_cache_{clean_map}_cm_v2.png")
    if (
        os.path.isfile(cache_sp)
        and os.path.getsize(cache_sp) > 64
        and os.path.isfile(cache_cm)
        and os.path.getsize(cache_cm) > 64
    ):
        return f"/assets/maps/_cache_{clean_map}_splat_v2.png", f"/assets/maps/_cache_{clean_map}_cm_v2.png"

    manifest_path = os.path.join(base_dir, "public", "assets", "terrain_tiles", "splat_manifest.json")
    if not os.path.isfile(manifest_path):
        return None, None
    try:
        tile_map = json.loads(open(manifest_path, "r", encoding="utf-8").read()).get("tiles") or {}
    except Exception:
        return None, None

    cm_name = _pick_s2z_member(zf, clean_map, ".cm", prefer_dir=prefer_dir)
    sm_name = _pick_s2z_member(zf, clean_map, ".sm", prefer_dir=prefer_dir)
    sm2_name = _pick_s2z_member(zf, clean_map, ".sm2", prefer_dir=prefer_dir)
    am_name = _pick_s2z_member(zf, clean_map, ".am", prefer_dir=prefer_dir)
    shd_name = _pick_s2z_member(zf, clean_map, ".shdref", prefer_dir=prefer_dir)
    if not (cm_name and sm_name and shd_name):
        return None, None
    cm_raw = zf.read(cm_name)[8:]
    sm_raw = zf.read(sm_name)[8:]
    sm2_raw = zf.read(sm2_name)[8:] if sm2_name else b""
    am_raw = zf.read(am_name)[8:] if am_name else b""
    shd_txt = zf.read(shd_name).decode("latin1", errors="replace")
    if len(cm_raw) < gw * gh * 3 or len(sm_raw) < gw * gh:
        return None, None

    shd_to_layer: dict[int, int] = {}
    default_layer = 0
    matched_any = False
    for ln in shd_txt.splitlines():
        if "=" not in ln:
            continue
        ks, vs = ln.split("=", 1)
        try:
            si = int(ks.strip())
        except ValueError:
            continue
        v_clean = vs.strip().replace("\\", "/")
        if not v_clean or "null.tga" in v_clean.lower():
            shd_to_layer[si] = 255
            continue
        base = v_clean.rsplit("/", 1)[-1].lower()
        base = (base.rsplit(".", 1)[0] if "." in base else base) + ".s2g"
        if base in tile_map:
            idx = int(tile_map[base])
            shd_to_layer[si] = idx
            if not matched_any:
                default_layer = idx
                matched_any = True
        else:
            shd_to_layer[si] = 255
    if not matched_any:
        return None, None

    def _enc_rgba_png(w: int, h: int, buf: bytearray) -> bytes:
        def _ch(tag: bytes, data: bytes) -> bytes:
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        rows = bytearray()
        st = w * 4
        for yy in range(h):
            rows.append(0)
            rows.extend(buf[yy * st : (yy + 1) * st])
        ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
        return b"\x89PNG\r\n\x1a\n" + _ch(b"IHDR", ihdr) + _ch(b"IDAT", zlib.compress(bytes(rows), 6)) + _ch(b"IEND", b"")

    sp_rgba = bytearray(gw * gh * 4)
    cm_rgba = bytearray(gw * gh * 4)
    has_sm2 = len(sm2_raw) >= gw * gh
    has_am = len(am_raw) >= gw * gh
    for py in range(gh):
        gy = gh - 1 - py
        for px in range(gw):
            si = gy * gw + px
            di = (py * gw + px) * 4
            l1 = shd_to_layer.get(sm_raw[si], default_layer)
            if l1 == 255:
                l1 = default_layer
            l2 = shd_to_layer.get(sm2_raw[si], 255) if has_sm2 else 255
            sp_rgba[di] = l1
            sp_rgba[di + 1] = l2
            sp_rgba[di + 2] = 0
            sp_rgba[di + 3] = 255
            cm_rgba[di] = cm_raw[si * 3]
            cm_rgba[di + 1] = cm_raw[si * 3 + 1]
            cm_rgba[di + 2] = cm_raw[si * 3 + 2]
            cm_rgba[di + 3] = am_raw[si] if has_am else 0
    try:
        os.makedirs(maps_dir, exist_ok=True)
        with open(cache_sp, "wb") as fh:
            fh.write(_enc_rgba_png(gw, gh, sp_rgba))
        with open(cache_cm, "wb") as fh:
            fh.write(_enc_rgba_png(gw, gh, cm_rgba))
        return f"/assets/maps/_cache_{clean_map}_splat_v2.png", f"/assets/maps/_cache_{clean_map}_cm_v2.png"
    except OSError:
        return None, None


def _bake_drx_map_terrain_png(
    zf: zipfile.ZipFile, clean_map: str, gw: int, gh: int, prefer_dir: str | None = None
) -> str | None:
    """Bake .s2z colormap (.cm) + shadermaps (.sm/.sm2/.am/.shdref) to a cached terrain PNG (or reuse extracted <map>_terrain.png)."""
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "assets", "maps")
    extracted_path = os.path.join(out_dir, f"{clean_map}_terrain.png")
    if os.path.isfile(extracted_path) and os.path.getsize(extracted_path) > 4096:
        return f"/assets/maps/{clean_map}_terrain.png"
    out_path = os.path.join(out_dir, f"_cache_{clean_map}_terrain_v8.png")
    out_url = f"/assets/maps/_cache_{clean_map}_terrain_v8.png"
    if os.path.isfile(out_path) and os.path.getsize(out_path) > 256:
        return out_url

    cm_name = _pick_s2z_member(zf, clean_map, ".cm", prefer_dir=prefer_dir)
    if not cm_name:
        return None
    cm_raw = zf.read(cm_name)[8:]
    if len(cm_raw) < gw * gh * 3:
        return None

    sm_name = _pick_s2z_member(zf, clean_map, ".sm", prefer_dir=prefer_dir)
    sm2_name = _pick_s2z_member(zf, clean_map, ".sm2", prefer_dir=prefer_dir)
    am_name = _pick_s2z_member(zf, clean_map, ".am", prefer_dir=prefer_dir)
    shd_name = _pick_s2z_member(zf, clean_map, ".shdref", prefer_dir=prefer_dir)
    sm_raw = zf.read(sm_name)[8:] if sm_name else b""
    sm2_raw = zf.read(sm2_name)[8:] if sm2_name else b""
    am_raw = zf.read(am_name)[8:] if am_name else b""
    shd_txt = zf.read(shd_name).decode("latin1", errors="replace") if shd_name else ""

    def _tile_rgb(path_str: str) -> tuple[int, int, int]:
        # Match ONLY filename (never directory names like "tiledgrassroads/" which wrongly tripped "road")
        fn = os.path.basename(path_str.replace("\\", "/").strip()).lower()
        if "snow" in fn and "cliff" in fn:
            return (176, 174, 172)
        if "cliff" in fn:
            return (98, 102, 106)
        if "snow" in fn or "ice" in fn:
            if "dirt" in fn:
                return (104, 98, 92)
            if "rock" in fn:
                return (112, 116, 122)
            return (228, 232, 238)
        if "lava" in fn or "magma" in fn:
            return (182, 74, 38)
        if "wheat" in fn or "azw" in fn:
            if "pine" in fn:
                return (102, 112, 66)
            return (146, 138, 92)
        if "sand" in fn or "desert" in fn:
            return (164, 140, 100)
        if "moss" in fn or "swamp" in fn or "marsh" in fn:
            return (68, 104, 44)
        if "handgrassroad" in fn or ("grass" in fn and ("road" in fn or "dirt" in fn or "tshape" in fn or "corner" in fn)):
            return (92, 114, 62)
        if "tropicalgrass" in fn:
            return (60, 92, 42)
        if "grass" in fn or "meadow" in fn or "clover" in fn:
            return (78, 118, 48)
        if "dirt" in fn or "mud" in fn or "road" in fn or "soil" in fn or "clay" in fn:
            return (112, 88, 58)
        if "canyon" in fn:
            if "rock" in fn:
                return (94, 93, 92)
            return (118, 90, 64)
        if "rock" in fn or "stone" in fn or "ash" in fn or "char" in fn or "slate" in fn or "cracked" in fn:
            return (98, 96, 92)
        if "white" in fn:
            return (124, 126, 122)
        return (96, 98, 84)

    palette: dict[int, tuple[int, int, int] | None] = {}
    default_col = (92, 98, 74)
    for ln in shd_txt.splitlines():
        if "=" not in ln:
            continue
        ks, vs = ln.split("=", 1)
        try:
            idx = int(ks.strip())
        except ValueError:
            continue
        if "null.tga" in vs.lower():
            palette[idx] = None
        else:
            c = _tile_rgb(vs)
            palette[idx] = c
            if default_col == (92, 98, 74):
                default_col = c

    SIZE = 256
    rows = bytearray()
    has_sm = len(sm_raw) >= gw * gh
    has_sm2 = len(sm2_raw) >= gw * gh
    has_am = len(am_raw) >= gw * gh
    for py in range(SIZE):
        rows.append(0)  # PNG filter type 0
        v_norm = 1.0 - (py + 0.5) / SIZE
        fg_y = v_norm * (gh - 1)
        gy0 = max(0, min(gh - 1, int(fg_y)))
        gy1 = min(gh - 1, gy0 + 1)
        wy = fg_y - gy0
        cy = max(0, min(gh - 1, int(v_norm * gh)))
        for px in range(SIZE):
            u_norm = (px + 0.5) / SIZE
            fg_x = u_norm * (gw - 1)
            gx0 = max(0, min(gw - 1, int(fg_x)))
            gx1 = min(gw - 1, gx0 + 1)
            wx_f = fg_x - gx0
            cx = max(0, min(gw - 1, int(u_norm * gw)))

            i00 = gy0 * gw + gx0
            i10 = gy0 * gw + gx1
            i01 = gy1 * gw + gx0
            i11 = gy1 * gw + gx1
            w00 = (1.0 - wx_f) * (1.0 - wy)
            w10 = wx_f * (1.0 - wy)
            w01 = (1.0 - wx_f) * wy
            w11 = wx_f * wy

            # Authentic Silverback GL_RGB_SCALE terrain curve: lift dark valleys (nohope) while keeping cm=255 maps un-washed
            cm_r_raw = (cm_raw[i00 * 3] * w00 + cm_raw[i10 * 3] * w10 + cm_raw[i01 * 3] * w01 + cm_raw[i11 * 3] * w11) / 255.0
            cm_g_raw = (cm_raw[i00 * 3 + 1] * w00 + cm_raw[i10 * 3 + 1] * w10 + cm_raw[i01 * 3 + 1] * w01 + cm_raw[i11 * 3 + 1] * w11) / 255.0
            cm_b_raw = (cm_raw[i00 * 3 + 2] * w00 + cm_raw[i10 * 3 + 2] * w10 + cm_raw[i01 * 3 + 2] * w01 + cm_raw[i11 * 3 + 2] * w11) / 255.0
            cm_r = min(1.06, 0.12 + 0.90 * (max(0.02, cm_r_raw) ** 0.78))
            cm_g = min(1.06, 0.12 + 0.90 * (max(0.02, cm_g_raw) ** 0.78))
            cm_b = min(1.06, 0.12 + 0.90 * (max(0.02, cm_b_raw) ** 0.78))

            cidx = cy * gw + cx
            t1 = palette.get(sm_raw[cidx], default_col) if has_sm else default_col
            if t1 is None:
                t1 = default_col
            r1, g1, b1 = t1
            if has_sm2 and has_am:
                t2 = palette.get(sm2_raw[cidx])
                if t2 is not None:
                    al = (am_raw[i00] * w00 + am_raw[i10] * w10 + am_raw[i01] * w01 + am_raw[i11] * w11) / 255.0
                    ia = 1.0 - al
                    r1 = r1 * ia + t2[0] * al
                    g1 = g1 * ia + t2[1] * al
                    b1 = b1 * ia + t2[2] * al

            # Subtle deterministic micro-grain so flat terrain reads natural
            grain = 0.94 + 0.12 * (((px * 73856093 ^ py * 19349663) & 255) / 255.0)
            rows.append(max(0, min(255, int(r1 * cm_r * grain))))
            rows.append(max(0, min(255, int(g1 * cm_g * grain))))
            rows.append(max(0, min(255, int(b1 * cm_b * grain))))
            rows.append(255)

    def _chunk(ctype: bytes, cdata: bytes) -> bytes:
        return struct.pack(">I", len(cdata)) + ctype + cdata + struct.pack(">I", zlib.crc32(ctype + cdata) & 0xFFFFFFFF)

    png = (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
        + _chunk(b"IDAT", zlib.compress(bytes(rows), 6))
        + _chunk(b"IEND", b"")
    )
    try:
        os.makedirs(out_dir, exist_ok=True)
        with open(out_path, "wb") as fh:
            fh.write(png)
        return out_url
    except OSError:
        return None


def _bake_drx_map_overhead_png(
    zf: zipfile.ZipFile,
    clean_map: str,
    gw: int,
    gh: int,
    prefer_dir: str | None = None,
    world_scale: float = 1.0,
) -> str | None:
    """Bake a crisp Silverback-style orthographic top-down minimap (.cm + .sm + .objpos canopy/rocks) when .s2z lacks overhead.tga/jpg."""
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "assets", "maps")
    out_path = os.path.join(out_dir, f"_cache_{clean_map}_auto_overhead_v5.png")
    out_url = f"/assets/maps/_cache_{clean_map}_auto_overhead_v5.png"
    if os.path.isfile(out_path) and os.path.getsize(out_path) > 512:
        return out_url

    cm_name = _pick_s2z_member(zf, clean_map, ".cm", prefer_dir=prefer_dir)
    if not cm_name:
        return None
    cm_raw = zf.read(cm_name)[8:]
    if len(cm_raw) < gw * gh * 3:
        return None

    sm_name = _pick_s2z_member(zf, clean_map, ".sm", prefer_dir=prefer_dir)
    shd_name = _pick_s2z_member(zf, clean_map, ".shdref", prefer_dir=prefer_dir)
    sm_raw = zf.read(sm_name)[8:] if sm_name else b""
    shd_txt = zf.read(shd_name).decode("latin1", errors="replace") if shd_name else ""

    def _ov_tile_rgb(path_str: str) -> tuple[int, int, int]:
        fn = os.path.basename(path_str.replace("\\", "/").strip()).lower()
        if "snow" in fn or "ice" in fn:
            return (164, 168, 172)
        if "sand" in fn or "desert" in fn:
            return (156, 136, 100)
        if "lava" in fn or "magma" in fn:
            return (164, 72, 40)
        if "moss" in fn or "swamp" in fn or "marsh" in fn:
            # Silverback nm_moss_grass base is warm khaki-olive; dark green valleys come from .cm modulation
            return (127, 120, 90)
        if "dirt" in fn or "mud" in fn or "road" in fn or "soil" in fn:
            return (124, 106, 78)
        if "rock" in fn or "cliff" in fn or "stone" in fn or "slate" in fn:
            return (110, 106, 92)
        return (118, 120, 86)

    palette: dict[int, tuple[int, int, int] | None] = {}
    default_col = (124, 118, 88)
    for ln in shd_txt.splitlines():
        if "=" not in ln:
            continue
        ks, vs = ln.split("=", 1)
        try:
            idx = int(ks.strip())
        except ValueError:
            continue
        if "null.tga" in vs.lower():
            palette[idx] = None
        else:
            c = _ov_tile_rgb(vs)
            palette[idx] = c
            if default_col == (124, 118, 88):
                default_col = c

    SIZE = 128
    buf = [[0.0, 0.0, 0.0] for _ in range(SIZE * SIZE)]
    has_sm = len(sm_raw) >= gw * gh
    for py in range(SIZE):
        v_norm = 1.0 - (py + 0.5) / SIZE
        fg_y = v_norm * (gh - 1)
        gy0 = max(0, min(gh - 1, int(fg_y)))
        gy1 = min(gh - 1, gy0 + 1)
        wy = fg_y - gy0
        cy = max(0, min(gh - 1, int(v_norm * gh)))
        for px in range(SIZE):
            u_norm = (px + 0.5) / SIZE
            fg_x = u_norm * (gw - 1)
            gx0 = max(0, min(gw - 1, int(fg_x)))
            gx1 = min(gw - 1, gx0 + 1)
            wx_f = fg_x - gx0
            cx = max(0, min(gw - 1, int(u_norm * gw)))

            i00, i10, i01, i11 = gy0 * gw + gx0, gy0 * gw + gx1, gy1 * gw + gx0, gy1 * gw + gx1
            w00 = (1.0 - wx_f) * (1.0 - wy)
            w10 = wx_f * (1.0 - wy)
            w01 = (1.0 - wx_f) * wy
            w11 = wx_f * wy
            cr = (cm_raw[i00 * 3] * w00 + cm_raw[i10 * 3] * w10 + cm_raw[i01 * 3] * w01 + cm_raw[i11 * 3] * w11) / 255.0
            cg = (cm_raw[i00 * 3 + 1] * w00 + cm_raw[i10 * 3 + 1] * w10 + cm_raw[i01 * 3 + 1] * w01 + cm_raw[i11 * 3 + 1] * w11) / 255.0
            cb = (cm_raw[i00 * 3 + 2] * w00 + cm_raw[i10 * 3 + 2] * w10 + cm_raw[i01 * 3 + 2] * w01 + cm_raw[i11 * 3 + 2] * w11) / 255.0

            t1 = (palette.get(sm_raw[cy * gw + cx]) if has_sm else None) or default_col
            buf[py * SIZE + px] = [
                t1[0] * (0.22 + 0.78 * (max(0.01, cr) ** 0.78)),
                t1[1] * (0.28 + 0.72 * (max(0.01, cg) ** 0.78)),
                t1[2] * (0.22 + 0.78 * (max(0.01, cb) ** 0.78)),
            ]

    # Stamp soft radial tree canopies and rock formations from .objpos onto the overhead map
    obj_name = _pick_s2z_member(zf, clean_map, ".objpos", prefer_dir=prefer_dir)
    if obj_name:
        obj_txt = zf.read(obj_name).decode("latin1", errors="replace")
        span_x = max(100.0, (gw - 1) * 100.0 * world_scale)
        span_y = max(100.0, (gh - 1) * 100.0 * world_scale)
        for ln in obj_txt.splitlines():
            toks = ln.split()
            if len(toks) < 7 or toks[0].lower() != "createobject":
                continue
            try:
                oname = toks[1].lower()
                ox, oy, osc = float(toks[2]), float(toks[3]), float(toks[6])
            except ValueError:
                continue
            is_tree = any(k in oname for k in ("tree", "pine", "bush", "foliage", "leaf", "oak", "birch", "fern"))
            is_rock = any(k in oname for k in ("rock", "cliff", "stone", "boulder", "arch", "ruin", "pillar", "statue"))
            if not (is_tree or is_rock):
                continue
            cx = int((ox / span_x) * SIZE)
            cy = int((1.0 - oy / span_y) * SIZE)
            rad = max(2, min(9, int(osc * (2.5 if is_tree else 2.2))))
            col = (28.0, 39.0, 22.0) if is_tree else (53.0, 51.0, 42.0)
            r2 = float(rad * rad + 1)
            for dy in range(-rad, rad + 1):
                ny = cy + dy
                if 0 <= ny < SIZE:
                    row_off = ny * SIZE
                    dy2 = dy * dy
                    for dx in range(-rad, rad + 1):
                        nx = cx + dx
                        d2 = dx * dx + dy2
                        if 0 <= nx < SIZE and d2 <= rad * rad:
                            fall = (1.0 - (d2 / r2) ** 0.7) * 0.40
                            inv_f = 1.0 - fall
                            p = buf[row_off + nx]
                            p[0] = p[0] * inv_f + col[0] * fall
                            p[1] = p[1] * inv_f + col[1] * fall
                            p[2] = p[2] * inv_f + col[2] * fall

    # Light 2-pass separable 3x3 box blur preserving crisp trees, trails, and cliffs
    for _ in range(2):
        tmp = [[0.0, 0.0, 0.0] for _ in range(SIZE * SIZE)]
        for py in range(SIZE):
            row_off = py * SIZE
            for px in range(SIZE):
                p0 = buf[row_off + (px - 1 if px > 0 else 0)]
                p1 = buf[row_off + px]
                p2 = buf[row_off + (px + 1 if px + 1 < SIZE else SIZE - 1)]
                tmp[row_off + px] = [(p0[0] + p1[0] + p2[0]) / 3.0, (p0[1] + p1[1] + p2[1]) / 3.0, (p0[2] + p1[2] + p2[2]) / 3.0]
        for py in range(SIZE):
            y0 = (py - 1 if py > 0 else 0) * SIZE
            y1 = py * SIZE
            y2 = (py + 1 if py + 1 < SIZE else SIZE - 1) * SIZE
            for px in range(SIZE):
                p0, p1, p2 = tmp[y0 + px], tmp[y1 + px], tmp[y2 + px]
                buf[y1 + px] = [(p0[0] + p1[0] + p2[0]) / 3.0, (p0[1] + p1[1] + p2[1]) / 3.0, (p0[2] + p1[2] + p2[2]) / 3.0]

    # Normalize dark auto-baked .cm overheads (e.g. moss) toward Silverback's orthographic ~108 luma
    total_luma = sum(0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2] for p in buf) / max(1, len(buf))
    if 20.0 < total_luma < 104.0:
        luma_gain = min(1.52, 108.0 / total_luma)
        for p in buf:
            p[0] = min(235.0, p[0] * luma_gain + 6.0)
            p[1] = min(235.0, p[1] * luma_gain + 6.0)
            p[2] = min(235.0, p[2] * luma_gain + 8.0)

    rows = bytearray()
    for py in range(SIZE):
        rows.append(0)
        row_off = py * SIZE
        for px in range(SIZE):
            r, g, b = buf[row_off + px]
            rows.append(max(0, min(255, int(r))))
            rows.append(max(0, min(255, int(g))))
            rows.append(max(0, min(255, int(b))))
            rows.append(255)

    def _chunk(ctype: bytes, cdata: bytes) -> bytes:
        return struct.pack(">I", len(cdata)) + ctype + cdata + struct.pack(">I", zlib.crc32(ctype + cdata) & 0xFFFFFFFF)

    png = (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
        + _chunk(b"IDAT", zlib.compress(bytes(rows), 6))
        + _chunk(b"IEND", b"")
    )
    try:
        os.makedirs(out_dir, exist_ok=True)
        with open(out_path, "wb") as fh:
            fh.write(png)
        return out_url
    except OSError:
        return None


def _tga_bytes_to_png(tga: bytes) -> bytes | None:
    """Decode uncompressed (type 2) or RLE (type 10) 24/32-bit TGA into RGBA PNG bytes."""
    if len(tga) < 18:
        return None
    id_len, cmap_type, img_type, _, _, _, _, _, w, h, bpp, desc = struct.unpack_from("<BBBHHBHHHHBB", tga, 0)
    if cmap_type != 0 or img_type not in (2, 10) or bpp not in (24, 32) or w < 2 or h < 2 or w > 2048 or h > 2048:
        return None
    bpp_bytes = bpp // 8
    pos = 18 + id_len
    total_px = w * h
    rgba = bytearray(total_px * 4)
    if img_type == 2:
        need = total_px * bpp_bytes
        if pos + need > len(tga):
            return None
        mv = memoryview(tga)
        di = 0
        si = pos
        if bpp_bytes == 3:
            for _ in range(total_px):
                rgba[di] = mv[si + 2]
                rgba[di + 1] = mv[si + 1]
                rgba[di + 2] = mv[si]
                rgba[di + 3] = 255
                si += 3
                di += 4
        else:
            for _ in range(total_px):
                rgba[di] = mv[si + 2]
                rgba[di + 1] = mv[si + 1]
                rgba[di + 2] = mv[si]
                rgba[di + 3] = mv[si + 3]
                si += 4
                di += 4
    else:
        # RLE truecolor (type 10)
        n = len(tga)
        px = 0
        di = 0
        while px < total_px and pos < n:
            hdr = tga[pos]
            pos += 1
            count = (hdr & 0x7F) + 1
            if hdr & 0x80:
                if pos + bpp_bytes > n:
                    break
                b_v, g_v, r_v = tga[pos], tga[pos + 1], tga[pos + 2]
                a_v = tga[pos + 3] if bpp_bytes == 4 else 255
                pos += bpp_bytes
                end_px = min(total_px, px + count)
                while px < end_px:
                    rgba[di] = r_v
                    rgba[di + 1] = g_v
                    rgba[di + 2] = b_v
                    rgba[di + 3] = a_v
                    di += 4
                    px += 1
            else:
                end_px = min(total_px, px + count)
                while px < end_px and pos + bpp_bytes <= n:
                    rgba[di] = tga[pos + 2]
                    rgba[di + 1] = tga[pos + 1]
                    rgba[di + 2] = tga[pos]
                    rgba[di + 3] = tga[pos + 3] if bpp_bytes == 4 else 255
                    pos += bpp_bytes
                    di += 4
                    px += 1

    top_down = bool(desc & 0x20)
    stride = w * 4
    rows = bytearray()
    for y in range(h):
        src_y = y if top_down else (h - 1 - y)
        off = src_y * stride
        rows.append(0)
        rows.extend(rgba[off : off + stride])

    def _chunk(ctype: bytes, cdata: bytes) -> bytes:
        return struct.pack(">I", len(cdata)) + ctype + cdata + struct.pack(">I", zlib.crc32(ctype + cdata) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + _chunk(b"IDAT", zlib.compress(bytes(rows), 6))
        + _chunk(b"IEND", b"")
    )


def fetch_and_parse_drx_map(
    map_id: str,
    map_url: str = "https://sav1maps.savagedrx.com",
    progress_cb=None,
) -> dict[str, object]:
    """Download <svr_mapurl>/<map>.s2z (allowlisted hosts only) and parse world/<map>/<map>.hm."""
    def _notify(phase: str, got: int = 0, total: int = 0) -> None:
        if callable(progress_cb):
            try:
                progress_cb(phase, got, total)
            except Exception:
                pass

    clean_map = str(map_id or "").strip()
    if not SAFE_ID_RE.match(clean_map):
        return {"ok": False, "error": "Invalid map identifier"}

    clean_base = str(map_url or "https://sav1maps.savagedrx.com").strip().rstrip("/")
    parsed = urllib.parse.urlparse(clean_base)
    if parsed.scheme != "https" or (parsed.hostname or "").lower() not in _DRX_MAP_ALLOWED_HOSTS:
        clean_base = "https://sav1maps.savagedrx.com"

    cache_key = f"{clean_base}/{clean_map}"
    cached = _DRX_MAP_CACHE.get(cache_key)
    if cached is not None:
        _notify("cached", 1, 1)
        return cached

    # Deduplicate concurrent downloads of the exact same .s2z map archive
    wait_ev: threading.Event | None = None
    own_ev: threading.Event | None = None
    with _DRX_MAP_INFLIGHT_LOCK:
        cached = _DRX_MAP_CACHE.get(cache_key)
        if cached is not None:
            _notify("cached", 1, 1)
            return cached
        existing_ev = _DRX_MAP_INFLIGHT.get(cache_key)
        if existing_ev is not None:
            wait_ev = existing_ev
        else:
            own_ev = threading.Event()
            _DRX_MAP_INFLIGHT[cache_key] = own_ev

    if wait_ev is not None:
        wait_ev.wait(timeout=12.0)
        cached = _DRX_MAP_CACHE.get(cache_key)
        if cached is not None:
            _notify("cached", 1, 1)
            return cached
        return _fetch_and_parse_drx_map_uncached(clean_map, clean_base, cache_key, _notify)

    try:
        return _fetch_and_parse_drx_map_uncached(clean_map, clean_base, cache_key, _notify)
    finally:
        with _DRX_MAP_INFLIGHT_LOCK:
            if _DRX_MAP_INFLIGHT.get(cache_key) is own_ev:
                _DRX_MAP_INFLIGHT.pop(cache_key, None)
        if own_ev is not None:
            own_ev.set()


def _fetch_and_parse_drx_map_uncached(
    clean_map: str,
    clean_base: str,
    cache_key: str,
    _notify,
) -> dict[str, object]:
    s2z_url = f"{clean_base}/{clean_map}.s2z"
    max_bytes = 16 * 1024 * 1024
    try:
        req = urllib.request.Request(s2z_url, headers={"User-Agent": "SavageDRX-WebGL2-Bridge/1.0"})
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            raw_cl = resp.headers.get("Content-Length") if getattr(resp, "headers", None) else None
            total_bytes = int(raw_cl) if raw_cl and str(raw_cl).strip().isdigit() else 0
            buf = bytearray()
            last_emit_at = 0.0
            last_emit_bytes = 0
            while len(buf) < max_bytes:
                chunk = resp.read(min(65536, max_bytes - len(buf)))
                if not chunk:
                    break
                buf.extend(chunk)
                now = time.monotonic()
                if len(buf) - last_emit_bytes >= 131072 or (now - last_emit_at) >= 0.08:
                    last_emit_at = now
                    last_emit_bytes = len(buf)
                    _notify("downloading", len(buf), total_bytes)
            raw_bytes = bytes(buf)
            _notify("parsing", len(raw_bytes), total_bytes or len(raw_bytes))
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "map": clean_map, "error": f"Unable to download {s2z_url}: {exc}"}

    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            hm_member = _pick_s2z_member(zf, clean_map, ".hm")
            if not hm_member:
                return {"ok": False, "map": clean_map, "error": "No .hm heightmap found inside .s2z"}
            hm_norm = hm_member.replace("\\", "/")
            hm_dir = hm_norm.rsplit("/", 1)[0] + "/" if "/" in hm_norm else None
            hm_bytes = zf.read(hm_member)
            if len(hm_bytes) < 8:
                return {"ok": False, "map": clean_map, "error": "Truncated .hm header"}
            gw, gh = struct.unpack_from("<II", hm_bytes, 0)
            count = gw * gh
            if gw < 2 or gh < 2 or len(hm_bytes) < 8 + count * 4:
                return {"ok": False, "map": clean_map, "error": "Invalid .hm dimensions"}
            floats = struct.unpack_from(f"<{count}f", hm_bytes, 8)
            cfg_member = _pick_s2z_member(
                zf,
                clean_map,
                ".cfg",
                prefer_dir=hm_dir,
                exclude_basenames=("config_server.cfg", "config_client.cfg", "tod.cfg"),
            )
            cfg_txt = zf.read(cfg_member).decode("latin1", errors="replace") if cfg_member else ""
            world_scale = 1.0
            world_heightscale = 1.0
            if cfg_txt:
                m_ws = re.search(r'\bset\s+world_scale\s+"?([-+]?\d*\.?\d+)"?', cfg_txt)
                if m_ws:
                    try:
                        ws_val = float(m_ws.group(1))
                        if 0.01 <= ws_val <= 16.0:
                            world_scale = ws_val
                    except ValueError:
                        pass
                m_whs = re.search(r'\bset\s+world_heightscale\s+"?([-+]?\d*\.?\d+)"?', cfg_txt)
                if m_whs:
                    try:
                        whs_val = float(m_whs.group(1))
                        if 0.01 <= whs_val <= 16.0:
                            world_heightscale = whs_val
                    except ValueError:
                        pass
            # Downsample grids > 128 so JSON payload stays compact & fast for WebGL2
            step = max(1, (max(gw, gh) + 127) // 128)
            out_w = (gw + step - 1) // step
            out_h = (gh + step - 1) // step
            grid = [
                round(floats[r * gw + c] * 50.0 * world_heightscale, 2)
                for r in range(0, gh, step)
                for c in range(0, gw, step)
            ]
            world_w_sb = gw * 100.0 * world_scale
            world_h_sb = gh * 100.0 * world_scale
            world_half = round(world_w_sb * 0.5 * 0.05, 2)
            # Parse .objpos (createReference / createObject) with exact Silverback sb_to_world transform
            command_centers: list[dict[str, object]] = []
            mines: list[dict[str, object]] = []
            props: list[dict[str, object]] = []
            npcs: list[dict[str, object]] = []
            prop_alias = {
                "pinetree": "pinetree",
                "pinetree2": "pinetree",
                "pinetree_old": "pinetree",
                "snowpinetree": "pinetree",
                "snowpinetree2": "pinetree",
                "snowpinetree3": "pinetree",
                "oak_tree": "oak_tree",
                "oak_tree_anim": "oak_tree",
                "full_tree": "full_tree",
                "redwood_tree": "redwood_tree",
                "tallforesttree": "tallforesttree",
                "tallforesttree_xr": "tallforesttree",
                "dense_tree_green_xr": "tallforesttree",
                "mosstree_giant": "mosstree_giant",
                "mosstree_giant2": "mosstree_giant",
                "mosstree_platform": "mosstree_platform",
                "birch_tree": "birch_tree",
                "birch_tree_maroon": "birch_tree_maroon",
                "birch_tree_fall": "birch_tree_fall",
                "birch_tree_green_xr": "birch_tree",
                "riverbirch_tree": "birch_tree",
                "palmtree1": "palmtree1",
                "palmtree2": "palmtree2",
                "mini_palm": "palmtree1",
                "mosstree": "mosstree",
                "mosstree_dead": "mosstree_dead",
                "mosstree_dead_2": "mosstree_dead_2",
                "bush": "xr_bush",
                "bush2": "xr_bush",
                "bush3": "xr_bush",
                "bamboo_bushy_xr": "xr_bush",
                "yucca_xr": "xr_bush",
                "hawaiintree": "hawaiintree",
                "hawaiintreebrownleaves": "hawaiintree",
                "rope_bridge02": "rope_bridge02",
                "stone_bridge": "stone_bridge",
                "moss_bridge": "moss_bridge",
                "wood_bridge": "wood_bridge",
                "mossrock": "mossrock",
                "mossrock_flat": "mossrock_flat",
                "mossrock_dark": "mossrock_dark",
                "monolith_rock1": "mossrock_dark",
                "rock_group_02_v1": "mossrock",
                "large_rock_02_v1": "mossrock_dark",
                "snowrock": "mossrock_dark",
                "snowrock2": "mossrock_dark",
                "snowrock_flat": "mossrock_dark",
                "rock_1": "rock_1",
                "rockambientmonkitsound": "rock_ambient",
                "rockambientoschoresound": "rock_ambient",
                "rockambientwindsound": "rock_ambient",
                "rockambientwaterfallsound": "rock_ambient",
                "rockambientswampsound": "rock_ambient",
                "rockambientcreeksound": "rock_ambient",
                "rockambientbirdsound": "rock_ambient",
                "stairs": "stairs",
                "ruins_ramp": "ruins_ramp",
                "fence": "fence",
                "fence_segment": "fence_segment",
                "stone_fence_straight": "stone_fence_straight",
                "stone_fence_post": "stone_fence_post",
                "ruins_wall": "ruins_wall",
                "ruins_frontgate": "ruins_frontgate",
                "mountain_wall_connector": "ruins_wall",
                "small_stonearch": "small_stonearch",
                "aztec_wall": "aztec_wall",
                "cave": "cave",
                "ladder": "ladder",
                "ladder2": "ladder2",
                "moss_ladder": "moss_ladder",
                "wooden_ladder": "ladder",
                "waterfall": "waterfall",
                "waterfallsound": "waterfall",
                "waterfallsteam": "waterfallsteam",
                "waterfallrapids": "waterfallrapids",
                "waterfallsplitstream": "waterfallsplitstream",
                "waterfallskinny": "waterfallskinny",
                "riverleftarc": "riverleftarc",
                "riverrightarc": "riverrightarc",
                "hutfence": "hutfence",
                "ruins_tower": "ruins_tower",
                "stone_watchtower": "stone_watchtower",
                "ruins_village": "ruins_village",
                "ruins_bunker": "ruins_bunker",
                "ruins_building": "ruins_building",
                "stone_house_large2": "ruins_building",
                "stone_house_large3": "ruins_building",
                "stone_house_round": "ruins_building",
                "brickhouse": "ruins_building",
                "hut1": "hut1",
                "hut2": "hut2",
                "hut3": "hut3",
                "xr_hut5": "hut3",
                "blocker_square": "blocker_square",
                "blocker_long": "blocker_long",
            }
            objpos_member = _pick_s2z_member(zf, clean_map, ".objpos", prefer_dir=hm_dir)
            if objpos_member:
                objpos_txt = zf.read(objpos_member).decode("latin-1", errors="ignore")
                for line in objpos_txt.splitlines():
                    parts = line.strip().split()
                    if len(parts) < 7:
                        continue
                    cmd = parts[0].lower()
                    if cmd not in ("createreference", "createobject"):
                        continue
                    olow = parts[1].lower()
                    try:
                        sx, sy, sz = float(parts[2]), float(parts[3]), float(parts[4])
                        yaw_deg = float(parts[5])
                        oscale = float(parts[6])
                    except ValueError:
                        continue
                    wx = round((sx - world_w_sb * 0.5) * 0.05, 2)
                    wz = round((world_h_sb * 0.5 - sy) * 0.05, 2)
                    wy = round(sz * 0.05, 2)
                    wyaw = round(math.radians(yaw_deg) + math.pi, 4)
                    if cmd == "createreference":
                        if olow == "command_center":
                            command_centers.append({"x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale})
                        elif olow in ("gold_mine", "redstone_mine", "redstone_mine_small"):
                            mtype = "gold" if "gold" in olow else "redstone"
                            mines.append({"type": mtype, "isSmall": olow == "redstone_mine_small", "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale, "amount": 14000 if mtype == "gold" else 12000})
                        elif olow.startswith("npc_"):
                            ntype = olow[4:]
                            if ntype in ("monkit", "chiprel", "oschore", "kongor", "bearloth"):
                                npcs.append({"type": ntype, "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": oscale})
                    elif olow in prop_alias and len(props) < 1200:
                        props.append({"kind": prop_alias[olow], "x": wx, "y": wy, "z": wz, "yaw": wyaw, "scale": round(oscale, 3)})

            _notify("baking", len(raw_bytes), len(raw_bytes))
            terrain_tex_url = _bake_drx_map_terrain_png(zf, clean_map, gw, gh, prefer_dir=hm_dir)
            splat_tex_url, cm_tex_url = _bake_drx_map_splat_pngs(zf, clean_map, gw, gh, prefer_dir=hm_dir)
            # Extract official overhead/radar minimap image if bundled in public/assets/maps or inside the .s2z
            overhead_url: str | None = None
            maps_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "assets", "maps")
            bundled_ov = os.path.join(maps_dir, f"{clean_map}_overhead.jpg")
            if os.path.isfile(bundled_ov) and os.path.getsize(bundled_ov) > 1024:
                overhead_url = f"/assets/maps/{clean_map}_overhead.jpg"
            else:
                zf_names_low = {n.lower(): n for n in zf.namelist()}
                ov_member = next(
                    (
                        v
                        for k, v in zf_names_low.items()
                        if ("overhead" in k or "radar" in k or "minimap" in k)
                        and (k.endswith(".jpg") or k.endswith(".jpeg") or k.endswith(".png") or k.endswith(".tga"))
                    ),
                    None,
                )
                if ov_member:
                    is_tga = ov_member.lower().endswith(".tga")
                    ext = ".png" if (ov_member.lower().endswith(".png") or is_tga) else ".jpg"
                    ov_cache = os.path.join(maps_dir, f"_cache_{clean_map}_overhead{ext}")
                    try:
                        if not os.path.isfile(ov_cache) or os.path.getsize(ov_cache) < 512:
                            os.makedirs(maps_dir, exist_ok=True)
                            ov_bytes = zf.read(ov_member)
                            if is_tga:
                                ov_bytes = _tga_bytes_to_png(ov_bytes) or b""
                            if ov_bytes:
                                with open(ov_cache, "wb") as ov_fh:
                                    ov_fh.write(ov_bytes)
                        if os.path.isfile(ov_cache) and os.path.getsize(ov_cache) >= 512:
                            overhead_url = f"/assets/maps/_cache_{clean_map}_overhead{ext}"
                    except OSError:
                        overhead_url = None
                if not overhead_url:
                    overhead_url = _bake_drx_map_overhead_png(
                        zf, clean_map, gw, gh, prefer_dir=hm_dir, world_scale=world_scale
                    )
            cfg_env: dict[str, object] = {}
            cvars: dict[str, float] = {}
            ter_light0_off = False
            ter_light1_off = False
            ter_light0_is_sun = False
            skyskin = ""
            if cfg_txt:
                if re.search(r"\bset\s+ter_light0\s+off\b", cfg_txt):
                    ter_light0_off = True
                if re.search(r"\bset\s+ter_light1\s+off\b", cfg_txt):
                    ter_light1_off = True
                if re.search(r"\bset\s+ter_light0\s+sun\b", cfg_txt):
                    ter_light0_is_sun = True
                m_skin = re.search(r"\bset\s+tl_skyskin\s+([A-Za-z0-9_]+)", cfg_txt)
                if m_skin:
                    skyskin = m_skin.group(1).lower()
                for k_cvar in (
                    "gfx_fogr", "gfx_fogg", "gfx_fogb", "gfx_fog_near", "gfx_fog_far",
                    "tl_skya", "tl_skyr", "tl_skyg", "tl_skyb", "tl_backgroundr", "tl_backgroundg", "tl_backgroundb",
                    "obj_ambient_r", "obj_ambient_g", "obj_ambient_b",
                    "ter_ambient_r", "ter_ambient_g", "ter_ambient_b",
                    "ter_light0_r", "ter_light0_g", "ter_light0_b",
                    "ter_light0_x", "ter_light0_y", "ter_light0_z",
                    "ter_light1_r", "ter_light1_g", "ter_light1_b",
                    "ter_light1_x", "ter_light1_y", "ter_light1_z",
                    "tl_sunr", "tl_sung", "tl_sunb",
                    "gfx_waterlevel", "ogl_waterlevel",
                ):
                    m_cv = re.search(rf"\bset\s+{k_cvar}\s+([-+]?\d*\.?\d+)", cfg_txt)
                    if m_cv:
                        cvars[k_cvar] = float(m_cv.group(1))

            # Fallback/supplement from daytime *.tod keyframes (e.g. eden2, helm, moss store sky/fog/sun in *.tod!)
            tod_files: list[tuple[int, str]] = []
            for n in zf.namelist():
                base_n = n.rsplit("/", 1)[-1].lower()
                if base_n.endswith(".tod"):
                    stem_n = base_n[:-4]
                    if stem_n.isdigit():
                        tod_files.append((int(stem_n), n))
            tod_map: dict[str, float] = {}
            is_cfg_night = (cvars.get("gfx_fogr", 1.0) + cvars.get("gfx_fogg", 1.0) + cvars.get("gfx_fogb", 1.0)) < 0.9
            if tod_files:
                tod_files.sort()
                # Export sorted official .tod keyframes for live CL_Frame matchTime interpolation in renderer.js
                tod_keyframes_out: list[dict[str, object]] = []
                for kf_min, kf_path in tod_files:
                    kf_txt = zf.read(kf_path).decode("latin1", errors="replace")
                    kf_kv = dict(
                        (m_t.group(1), float(m_t.group(2)))
                        for m_t in re.finditer(r"\btod_set\s+([A-Za-z0-9_]+)\s+([-+]?\d*\.?\d+)", kf_txt)
                    )
                    kf_entry: dict[str, object] = {"m": kf_min}
                    if all(k in kf_kv for k in ("gfx_fogr", "gfx_fogg", "gfx_fogb")):
                        kf_entry["fog"] = [
                            round(max(0.05, min(1.0, kf_kv["gfx_fogr"])), 3),
                            round(max(0.05, min(1.0, kf_kv["gfx_fogg"])), 3),
                            round(max(0.05, min(1.0, kf_kv["gfx_fogb"])), 3),
                        ]
                    if all(k in kf_kv for k in ("tl_skyr", "tl_skyg", "tl_skyb")):
                        kf_entry["sky"] = [
                            round(max(0.05, min(1.0, kf_kv["tl_skyr"])), 3),
                            round(max(0.05, min(1.0, kf_kv["tl_skyg"])), 3),
                            round(max(0.05, min(1.0, kf_kv["tl_skyb"])), 3),
                        ]
                    if all(k in kf_kv for k in ("tl_sunr", "tl_sung", "tl_sunb")):
                        kf_entry["sun"] = [
                            round(max(0.35, min(1.4, kf_kv["tl_sunr"])), 3),
                            round(max(0.35, min(1.4, kf_kv["tl_sung"])), 3),
                            round(max(0.35, min(1.4, kf_kv["tl_sunb"])), 3),
                        ]
                    if "gfx_fog_near" in kf_kv:
                        kf_entry["fogNear"] = round(max(10.0, kf_kv["gfx_fog_near"] * 0.05), 2)
                    if "gfx_fog_far" in kf_kv:
                        kf_entry["fogFar"] = round(max(35.0, kf_kv["gfx_fog_far"] * 0.05), 2)
                    if len(kf_entry) > 1:
                        tod_keyframes_out.append(kf_entry)
                if len(tod_keyframes_out) >= 2:
                    cfg_env["todKeyframes"] = tod_keyframes_out
                day_cands = [t for t in tod_files if 350 <= t[0] <= 950]
                if clean_map.lower() == "oasis":
                    chosen_tod = min(tod_files, key=lambda t: abs(t[0] - 1045))[1]
                elif is_cfg_night:
                    # Official Silverback64 matches begin at sv_todStart = 500 (morning/dawn), not noon 740
                    chosen_tod = min(day_cands or tod_files, key=lambda t: abs(t[0] - 500))[1]
                else:
                    chosen_tod = min(day_cands or tod_files, key=lambda t: abs(t[0] - 740))[1]
                tod_txt = zf.read(chosen_tod).decode("latin1", errors="replace")
                is_cfg_editor_pink = (
                    abs(cvars.get("gfx_fogr", 0.0) - 0.943) < 0.02
                    and abs(cvars.get("gfx_fogg", 0.0) - 0.853) < 0.02
                    and abs(cvars.get("gfx_fogb", 0.0) - 0.907) < 0.02
                )
                tod_pairs = [(m_tod.group(1), float(m_tod.group(2))) for m_tod in re.finditer(r"\btod_set\s+([A-Za-z0-9_]+)\s+([-+]?\d*\.?\d+)", tod_txt)]
                tod_map = dict(tod_pairs)
                has_valid_tod_sky = (tod_map.get("tl_skyr", 0.0) + tod_map.get("tl_skyg", 0.0) + tod_map.get("tl_skyb", 0.0)) > 0.35
                for tk, tv in tod_pairs:
                    if is_cfg_night and tk in cvars and tk in ("gfx_fogr", "gfx_fogg", "gfx_fogb", "tl_backgroundr", "tl_backgroundg", "tl_backgroundb"):
                        # Pre-dawn interpolation: official night-cfg TOD maps (e.g. dryhills at 000:48) transition gradually from 0.tod toward dawn instead of snapping 100% to bright 420.tod cream fog.
                        cvars[tk] = round(cvars[tk] * 0.65 + tv * 0.35, 4)
                    elif clean_map.lower() == "oasis" or is_cfg_night or (is_cfg_editor_pink and has_valid_tod_sky) or tk not in cvars:
                        cvars[tk] = tv

            if cvars:
                if all(k in cvars for k in ("gfx_fogr", "gfx_fogg", "gfx_fogb")):
                    cfg_env["fogColor"] = [
                        round(max(0.08, min(1.0, cvars["gfx_fogr"])), 3),
                        round(max(0.08, min(1.0, cvars["gfx_fogg"])), 3),
                        round(max(0.08, min(1.0, cvars["gfx_fogb"])), 3),
                    ]
                if all(k in cfg_cvars for k in ("tl_skyr", "tl_skyg", "tl_skyb")) if False else all(k in cvars for k in ("tl_skyr", "tl_skyg", "tl_skyb")):
                    fc_chk = cfg_env.get("fogColor", [0.8, 0.8, 0.8])
                    fog_chroma = max(fc_chk) - min(fc_chk)
                    sky_alpha = cvars.get("tl_skya", 1.0)
                    if skyskin in ("blue_sky", "blue2") and sky_alpha >= 0.45 and fog_chroma < 0.18 and (cvars["tl_skyr"] + cvars["tl_skyg"] + cvars["tl_skyb"] > 2.2):
                        cfg_env["skyHorizon"] = [0.74, 0.85, 0.96]
                        cfg_env["skyZenith"] = [0.28, 0.56, 0.92]
                    elif (not tod_files) and sky_alpha < 0.45 and "fogColor" in cfg_env:
                        fc = cfg_env["fogColor"]
                        cfg_env["skyHorizon"] = fc
                        cfg_env["skyZenith"] = [round(max(0.18, c * 0.72), 3) for c in fc]
                    else:
                        sr = max(0.08, min(1.0, cvars["tl_skyr"] * 0.85))
                        sg = max(0.08, min(1.0, cvars["tl_skyg"] * 0.85))
                        sb = max(0.08, min(1.0, cvars["tl_skyb"] * 0.85))
                        if sr + sg + sb < 0.45 and "fogColor" in cfg_env:
                            fc = cfg_env["fogColor"]
                            cfg_env["skyHorizon"] = fc
                            cfg_env["skyZenith"] = [round(c * 0.62, 3) for c in fc]
                        else:
                            fc = cfg_env.get("fogColor", [sr, sg, sb])
                            cfg_env["skyHorizon"] = [round((fc[i] * 0.6 + [sr, sg, sb][i] * 0.4), 3) for i in range(3)]
                            cfg_env["skyZenith"] = [round(sr * 0.72, 3), round(sg * 0.78, 3), round(sb * 0.88, 3)]
                if (not ter_light0_off) and all(k in cvars for k in ("ter_light0_x", "ter_light0_y", "ter_light0_z")):
                    sx, sy, sz = -cvars["ter_light0_x"], -cvars["ter_light0_z"], -cvars["ter_light0_y"]
                    if sy < 0.25:
                        sy = max(0.25, abs(cvars["ter_light0_z"]))
                    slen = math.sqrt(sx * sx + sy * sy + sz * sz) or 1.0
                    cfg_env["sunDir"] = [round(sx / slen, 4), round(sy / slen, 4), round(sz / slen, 4)]
                use_tod_tl_sun = (not is_cfg_night) or ("tl_sunr" in tod_map)
                if use_tod_tl_sun and ter_light0_is_sun and (not ter_light0_off) and all(k in cvars for k in ("tl_sunr", "tl_sung", "tl_sunb")):
                    lr, lg, lb = cvars["tl_sunr"], cvars["tl_sung"], cvars["tl_sunb"]
                    if lr + lg + lb > 0.25:
                        lpeak = max(1.0, lr, lg, lb)
                        scale = min(1.38, lpeak) / lpeak
                        cfg_env["sunColor"] = [
                            round(max(0.75, min(1.42, lr * scale)), 3),
                            round(max(0.75, min(1.42, lg * scale)), 3),
                            round(max(0.75, min(1.42, lb * scale)), 3),
                        ]
                if "sunColor" not in cfg_env and (not ter_light0_off) and all(k in cvars for k in ("ter_light0_r", "ter_light0_g", "ter_light0_b")):
                    lr, lg, lb = cvars["ter_light0_r"], cvars["ter_light0_g"], cvars["ter_light0_b"]
                    if lr + lg + lb > 0.25:
                        # Blend compensating ter_ambient chromaticity so maps with green-heavy ter_light0 + blue-heavy ter_ambient (e.g. dryhills) don't tint arid terrain olive-green
                        if all(k in cvars for k in ("ter_ambient_r", "ter_ambient_g", "ter_ambient_b")):
                            ar, ag, ab = cvars["ter_ambient_r"], cvars["ter_ambient_g"], cvars["ter_ambient_b"]
                            if ab > ag * 1.35 and lg > lr * 1.05:
                                lr = lr * 0.72 + ar * 0.28 + 0.18
                                lg = lg * 0.60 + ag * 0.40 + 0.02
                                lb = lb * 0.60 + ab * 0.40
                        lpeak = max(1.0, lr, lg, lb)
                        scale = min(1.42, lpeak * 1.08) / lpeak
                        cfg_env["sunColor"] = [
                            round(max(0.62, min(1.42, lr * scale)), 3),
                            round(max(0.62, min(1.42, lg * scale)), 3),
                            round(max(0.62, min(1.42, lb * scale)), 3),
                        ]
                if "sunColor" not in cfg_env and ter_light0_off and all(k in cvars for k in ("ter_ambient_r", "ter_ambient_g", "ter_ambient_b")):
                    ar, ag, ab = cvars["ter_ambient_r"], cvars["ter_ambient_g"], cvars["ter_ambient_b"]
                    cfg_env["sunColor"] = [
                        round(max(0.45, min(0.95, ar * 1.35)), 3),
                        round(max(0.45, min(0.95, ag * 1.35)), 3),
                        round(max(0.45, min(0.95, ab * 1.35)), 3),
                    ]
                elif ter_light0_off and "sunColor" not in cfg_env:
                    cfg_env["sunColor"] = [0.68, 0.70, 0.74]
                if "sunColor" not in cfg_env and all(k in cvars for k in ("tl_sunr", "tl_sung", "tl_sunb")):
                    lr, lg, lb = cvars["tl_sunr"], cvars["tl_sung"], cvars["tl_sunb"]
                    if lr + lg + lb > 0.25:
                        lpeak = max(1.0, lr, lg, lb)
                        scale = min(1.38, lpeak) / lpeak
                        cfg_env["sunColor"] = [
                            round(max(0.75, min(1.42, lr * scale)), 3),
                            round(max(0.75, min(1.42, lg * scale)), 3),
                            round(max(0.75, min(1.42, lb * scale)), 3),
                        ]
                if all(k in cvars for k in ("ter_light1_r", "ter_light1_g", "ter_light1_b")):
                    b1r, b1g, b1b = cvars["ter_light1_r"], cvars["ter_light1_g"], cvars["ter_light1_b"]
                    if b1r + b1g + b1b > 0.15:
                        cfg_env["backFillColor"] = [
                            round(max(0.11, min(0.36, b1r * 0.28)), 3),
                            round(max(0.11, min(0.36, b1g * 0.28)), 3),
                            round(max(0.11, min(0.36, b1b * 0.28)), 3),
                        ]
                if ter_light0_off:
                    cfg_env["ambientBoost"] = 0.86
                elif all(k in cvars for k in ("obj_ambient_r", "obj_ambient_g", "obj_ambient_b")):
                    oa = (cvars["obj_ambient_r"] + cvars["obj_ambient_g"] + cvars["obj_ambient_b"]) / 3.0
                    if oa > 0.25:
                        cfg_env["ambientBoost"] = round(max(0.88, min(1.08, 0.86 + oa * 0.16)), 3)
                fog_near = cvars.get("gfx_fog_near", -1.0)
                fog_far = cvars.get("gfx_fog_far", 3000.0)
                if 400.0 <= fog_far <= 10000.0:
                    cfg_env["fogScale"] = round(max(0.65, min(2.4, 3000.0 / fog_far)), 3)
                    cfg_env["fogFar"] = round(fog_far * 0.05, 2)
                if fog_near >= 0.0:
                    cfg_env["fogNear"] = round(fog_near * 0.05, 2)
                # Official Silverback OpenGL 1.x per-map .cfg/.tod two-light terrain parameters (ter_light0/ter_light1/ter_ambient)
                if any(k in cvars for k in ("ter_light0_r", "ter_light1_r", "ter_ambient_r")):
                    def _sb_dir_to_yup(dx: float, dy: float, dz: float, fallback: list[float]) -> list[float]:
                        vx, vy, vz = -dx, -dz, -dy
                        ln = math.sqrt(vx * vx + vy * vy + vz * vz)
                        if ln < 1e-5:
                            return fallback
                        return [round(vx / ln, 4), round(vy / ln, 4), round(vz / ln, 4)]

                    tl_amb = [
                        round(max(0.0, min(2.0, cvars.get("ter_ambient_r", 0.0))), 4),
                        round(max(0.0, min(2.0, cvars.get("ter_ambient_g", 0.0))), 4),
                        round(max(0.0, min(2.0, cvars.get("ter_ambient_b", 0.0))), 4),
                    ]
                    tl_l0_col = [0.0, 0.0, 0.0] if ter_light0_off else [
                        round(max(0.0, min(3.0, cvars.get("ter_light0_r", 0.0))), 4),
                        round(max(0.0, min(3.0, cvars.get("ter_light0_g", 0.0))), 4),
                        round(max(0.0, min(3.0, cvars.get("ter_light0_b", 0.0))), 4),
                    ]
                    tl_l1_col = [0.0, 0.0, 0.0] if ter_light1_off else [
                        round(max(0.0, min(3.0, cvars.get("ter_light1_r", 0.0))), 4),
                        round(max(0.0, min(3.0, cvars.get("ter_light1_g", 0.0))), 4),
                        round(max(0.0, min(3.0, cvars.get("ter_light1_b", 0.0))), 4),
                    ]
                    tl_l0_dir = _sb_dir_to_yup(
                        cvars.get("ter_light0_x", 0.300706),
                        cvars.get("ter_light0_y", 0.0),
                        cvars.get("ter_light0_z", -0.953717),
                        [-0.3007, 0.9537, 0.0],
                    )
                    tl_l1_dir = _sb_dir_to_yup(
                        cvars.get("ter_light1_x", 0.0),
                        cvars.get("ter_light1_y", 0.0),
                        cvars.get("ter_light1_z", -1.0),
                        [0.0, 1.0, 0.0],
                    )
                    if sum(tl_amb) + sum(tl_l0_col) + sum(tl_l1_col) > 0.05:
                        cfg_env["terLight"] = {
                            "ambient": tl_amb,
                            "light0Color": tl_l0_col,
                            "light0Dir": tl_l0_dir,
                            "light1Color": tl_l1_col,
                            "light1Dir": tl_l1_dir,
                        }
                    wl_raw = cvars.get("gfx_waterlevel", cvars.get("ogl_waterlevel"))
                    if wl_raw is not None:
                        wl_m = 0.0 if 0.0 <= wl_raw <= 2.0 else wl_raw * 0.05
                        # Empirically verified on Cloudtop duel_garden_beta11 (loopb_duel_water_ladder.demo):
                        # wading floor sits at waterlevel - 1.18m (-1.18m at waterlevel=0.0).
                        cfg_env["physicsWaterFloorY"] = round(wl_m - 1.18, 3)
            result: dict[str, object] = {
                "ok": True,
                "map": clean_map,
                "sourceUrl": s2z_url,
                "sha1Hex": hashlib.sha1(raw_bytes).hexdigest(),
                "gw": out_w,
                "gh": out_h,
                "origGw": gw,
                "origGh": gh,
                "worldScale": world_scale,
                "worldHeightScale": world_heightscale,
                "mapSpanSb": round(world_w_sb, 2),
                "worldHalf": world_half,
                "heightGrid": grid,
                "terrainTex": terrain_tex_url,
                "splatTex": splat_tex_url,
                "cmTex": cm_tex_url,
                "overheadUrl": overhead_url,
                "commandCenters": command_centers,
                "mines": mines,
                "props": props,
                "npcs": npcs,
                **cfg_env,
            }
            _DRX_MAP_CACHE[cache_key] = result
            return result
    except (zipfile.BadZipFile, OSError, struct.error) as exc:
        return {"ok": False, "map": clean_map, "error": f"Failed to parse .s2z: {exc}"}


def _strip_sb_colors(raw: str) -> str:
    txt = re.sub(r"\^clan\s*\d+\^?", "", str(raw or ""))
    txt = re.sub(r"\^\d{3}", "", txt)
    txt = re.sub(r"\^.", "", txt)
    return " ".join(txt.split()).strip()


_DRX_SERVER_LIST_CACHE: tuple[float, dict[str, object]] | None = None


def _udp_ping_drx_server(addr: str, timeout: float = 0.55) -> tuple[bool, int]:
    """Stateless Silverback 0xC6 UDP ping (replies with 0xC7 without allocating a server slot)."""
    clean = str(addr or "").strip()
    if not clean or not DRX_ADDR_RE.match(clean):
        return False, -1
    host, _, port_str = clean.partition(":")
    port = int(port_str) if port_str else 11235
    if port < 1 or port > 65535:
        return False, -1
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    t0 = time.monotonic()
    try:
        sock.sendto(b"\x9e\x4c\x23\x00\x00\xc6", (host, port))
        data, _ = sock.recvfrom(512)
        if len(data) >= 6 and data[5] == 0xC7:
            return True, max(1, int(round((time.monotonic() - t0) * 1000.0)))
    except OSError:
        pass
    finally:
        try:
            sock.close()
        except OSError:
            pass
    return False, -1


def get_drx_server_list() -> dict[str, object]:
    """Fetch live Savage DRX server list from https://savagedrx.com/api/server/online with live parallel UDP ping."""
    global _DRX_SERVER_LIST_CACHE
    now_mono = time.monotonic()
    if _DRX_SERVER_LIST_CACHE is not None and (now_mono - _DRX_SERVER_LIST_CACHE[0]) < 8.0:
        return _DRX_SERVER_LIST_CACHE[1]

    live_servers: list[dict[str, object]] = []
    source = "savagedrx.com/api/server/online"
    try:
        req = urllib.request.Request(
            "https://savagedrx.com/api/server/online",
            headers={"User-Agent": "SavageDRX-WebGL2-Bridge/1.0"},
        )
        ctx = ssl.create_default_context()
        with urllib.request.urlopen(req, context=ctx, timeout=5.0) as resp:
            raw_list = json.loads(resp.read().decode("utf-8", errors="replace"))
        if isinstance(raw_list, list):
            for entry in raw_list:
                if not isinstance(entry, dict):
                    continue
                host = str(entry.get("host_name") or "").strip()
                port = int(entry.get("port") or 11235)
                if not host:
                    continue
                addr = f"{host}:{port}"
                name = _strip_sb_colors(str(entry.get("display_name") or addr)) or addr
                cur_map = str(entry.get("current_map") or "eden2").strip() or "eden2"
                cur_p = int(entry.get("current_player_count") or 0)
                max_p = int(entry.get("max_player_count") or 64)
                low_name = name.lower()
                low_map = cur_map.lower()
                if "duel" in low_name or low_map.startswith("duel_"):
                    mode = "Duel"
                elif "instagib" in low_name or low_map.startswith("ig_"):
                    mode = "Instagib"
                else:
                    mode = "RTS"
                live_servers.append({
                    "name": name,
                    "map": cur_map,
                    "mode": mode,
                    "players": f"{cur_p}/{max_p}",
                    "playerCount": cur_p,
                    "maxPlayers": max_p,
                    "ping": -1,
                    "reachable": True,
                    "addr": addr,
                    "protocol": DRX_SERVER_PROTOCOL,
                    "source": "savagedrx.com/servers",
                    "svr_world": cur_map,
                    "svr_maxclients": max_p,
                    "svr_mapurl": "https://sav1maps.savagedrx.com",
                    "version": str(entry.get("version") or ""),
                    "updated": str(entry.get("updated") or ""),
                })
    except Exception:
        live_servers = []

    filtered_offline = 0
    if not live_servers:
        source = "offline"
    else:
        try:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(16, max(1, len(live_servers)))) as ex:
                results = list(ex.map(lambda srv: _udp_ping_drx_server(str(srv.get("addr") or "")), live_servers))
            reachable_servers: list[dict[str, object]] = []
            for srv, (is_up, rtt) in zip(live_servers, results):
                if is_up:
                    srv["reachable"] = True
                    srv["ping"] = int(rtt)
                    reachable_servers.append(srv)
                else:
                    filtered_offline += 1
            live_servers = reachable_servers
        except Exception:
            live_servers = []

    live_servers.sort(
        key=lambda s: (
            -int(s.get("playerCount") or 0),
            int(s["ping"]) if isinstance(s.get("ping"), int) and int(s["ping"]) >= 0 else 9999,
            str(s.get("name") or ""),
        )
    )

    out: dict[str, object] = {
        "protocol": DRX_SERVER_PROTOCOL,
        "masterserver": "savagedrx.com/servers",
        "source": source,
        "filteredOffline": filtered_offline,
        "servers": live_servers,
    }
    if live_servers:
        _DRX_SERVER_LIST_CACHE = (time.monotonic(), out)
    return out


class MultiplayerHub:
    """In-memory localhost room & state relay hub for Savage DRX Multiplayer."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._peers: dict[str, WsPeerConnection] = {}
        self._rooms: dict[str, dict[str, object]] = {}

    def register_peer(self, peer: WsPeerConnection) -> None:
        with self._lock:
            self._peers[peer.peer_id] = peer

    def _clear_peer_commander_unlocked(self, room: dict[str, object], peer_id: str) -> None:
        commanders: dict[str, str | None] = room.setdefault("commanders", {"human": None, "beast": None})  # type: ignore[assignment]
        for fac_key in ("human", "beast"):
            if commanders.get(fac_key) == peer_id:
                commanders[fac_key] = None

    def _prune_empty_rooms_unlocked(self, max_empty_age: float = 1800.0) -> None:
        now = time.monotonic()
        stale_ids = [
            rid
            for rid, room in self._rooms.items()
            if not room.get("members")
            and room.get("emptySince") is not None
            and (now - float(room["emptySince"])) > max_empty_age  # type: ignore[arg-type]
        ]
        for rid in stale_ids:
            self._rooms.pop(rid, None)

    def unregister_peer(self, peer: WsPeerConnection) -> None:
        notify_targets: list[WsPeerConnection] = []
        room_pub: dict[str, object] | None = None
        left_peer_id = peer.peer_id
        with self._lock:
            self._peers.pop(peer.peer_id, None)
            rid = peer.room_id
            peer.room_id = None
            if rid and rid in self._rooms:
                room = self._rooms[rid]
                members: dict[str, str] = room["members"]  # type: ignore[assignment]
                members.pop(peer.peer_id, None)
                self._clear_peer_commander_unlocked(room, peer.peer_id)
                if not members:
                    if room.get("mode") == "duel" and not room.get("buildings"):
                        self._rooms.pop(rid, None)
                    else:
                        room["hostId"] = None
                        room["emptySince"] = time.monotonic()
                else:
                    if room.get("hostId") == peer.peer_id or not room.get("hostId"):
                        room["hostId"] = next(iter(members.keys()))
                    room_pub = self._serialize_room_unlocked(room)
                    for pid in members:
                        other = self._peers.get(pid)
                        if other is not None:
                            notify_targets.append(other)
        for target in notify_targets:
            target.send_json(
                {
                    "type": "peer_left",
                    "peerId": left_peer_id,
                    "room": room_pub,
                }
            )

    def _serialize_room_unlocked(self, room: dict[str, object]) -> dict[str, object]:
        members: dict[str, str] = room["members"]  # type: ignore[assignment]
        buildings: dict[str, dict[str, object]] = room.get("buildings", {})  # type: ignore[assignment]
        commanders: dict[str, str | None] = room.get("commanders", {"human": None, "beast": None})  # type: ignore[assignment]
        return {
            "id": room["id"],
            "name": room["name"],
            "mapId": room["mapId"],
            "mode": room["mode"],
            "hostId": room["hostId"],
            "playerCount": len(members),
            "maxPlayers": room["maxPlayers"],
            "members": [{"peerId": pid, "faction": fac} for pid, fac in members.items()],
            "buildings": list(buildings.values()),
            "commanders": {"human": commanders.get("human"), "beast": commanders.get("beast")},
        }

    def list_rooms(self) -> list[dict[str, object]]:
        with self._lock:
            self._prune_empty_rooms_unlocked()
            return [self._serialize_room_unlocked(r) for r in self._rooms.values()]

    def create_room(
        self, peer: WsPeerConnection, name: str, map_id: str, mode: str, faction: str
    ) -> dict[str, object] | None:
        self.leave_room(peer)
        with self._lock:
            self._prune_empty_rooms_unlocked()
            if len(self._rooms) >= 32:
                empty_rooms = sorted(
                    (
                        (float(r.get("emptySince") or 0.0), rid)  # type: ignore[arg-type]
                        for rid, r in self._rooms.items()
                        if not r.get("members")
                    ),
                    key=lambda item: item[0],
                )
                if empty_rooms:
                    self._rooms.pop(empty_rooms[0][1], None)
            if len(self._rooms) >= 32:
                return None
            rid = f"rm_{secrets.token_hex(4)}"
            max_players = 2 if mode == "duel" else 16
            room: dict[str, object] = {
                "id": rid,
                "name": name,
                "mapId": map_id,
                "mode": mode,
                "hostId": peer.peer_id,
                "maxPlayers": max_players,
                "members": {peer.peer_id: faction},
                "buildings": {},
                "commanders": {"human": None, "beast": None},
                "emptySince": None,
            }
            self._rooms[rid] = room
            peer.room_id = rid
            peer.faction = faction
            return self._serialize_room_unlocked(room)

    def join_room(
        self, peer: WsPeerConnection, room_id: str, faction: str
    ) -> tuple[dict[str, object] | None, str]:
        self.leave_room(peer)
        notify_targets: list[WsPeerConnection] = []
        with self._lock:
            self._prune_empty_rooms_unlocked()
            room = self._rooms.get(room_id)
            if room is None:
                return None, "Room not found"
            members: dict[str, str] = room["members"]  # type: ignore[assignment]
            max_players = int(room["maxPlayers"])  # type: ignore[arg-type]
            if len(members) >= max_players:
                return None, "Room is full"
            if faction in ALLOWED_FACTIONS and room.get("mode") != "duel":
                human_cnt = sum(1 for fac in members.values() if fac == "human")
                beast_cnt = sum(1 for fac in members.values() if fac == "beast")
                target_cnt = human_cnt if faction == "human" else beast_cnt
                other_cnt = beast_cnt if faction == "human" else human_cnt
                if target_cnt > other_cnt:
                    faction = "spectator"
            for pid in members:
                other = self._peers.get(pid)
                if other is not None:
                    notify_targets.append(other)
            members[peer.peer_id] = faction
            room["emptySince"] = None
            if not room.get("hostId") or room.get("hostId") not in members:
                room["hostId"] = peer.peer_id
            peer.room_id = room_id
            peer.faction = faction
            pub = self._serialize_room_unlocked(room)
        for target in notify_targets:
            target.send_json(
                {
                    "type": "peer_joined",
                    "peerId": peer.peer_id,
                    "faction": faction,
                    "room": pub,
                }
            )
        return pub, ""

    def request_team(
        self, peer: WsPeerConnection, requested_faction: str
    ) -> tuple[dict[str, object] | None, str]:
        if requested_faction not in ALLOWED_ROOM_ROLES:
            return None, "Invalid team selection"
        notify_targets: list[WsPeerConnection] = []
        with self._lock:
            rid = peer.room_id
            if not rid or rid not in self._rooms:
                return None, "Not in a multiplayer room"
            room = self._rooms[rid]
            members: dict[str, str] = room["members"]  # type: ignore[assignment]
            if peer.peer_id not in members:
                return None, "Peer is not a room member"
            if requested_faction in ALLOWED_FACTIONS:
                human_cnt = sum(
                    1 for pid, fac in members.items() if pid != peer.peer_id and fac == "human"
                )
                beast_cnt = sum(
                    1 for pid, fac in members.items() if pid != peer.peer_id and fac == "beast"
                )
                target_cnt = human_cnt if requested_faction == "human" else beast_cnt
                other_cnt = beast_cnt if requested_faction == "human" else human_cnt
                if target_cnt > other_cnt:
                    other_label = "Beast" if requested_faction == "human" else "Human"
                    return None, f"Teams must stay balanced — join {other_label} instead."
            prev_fac = members.get(peer.peer_id)
            if prev_fac != requested_faction:
                self._clear_peer_commander_unlocked(room, peer.peer_id)
            members[peer.peer_id] = requested_faction
            peer.faction = requested_faction
            pub = self._serialize_room_unlocked(room)
            for pid in members:
                if pid == peer.peer_id:
                    continue
                other = self._peers.get(pid)
                if other is not None:
                    notify_targets.append(other)
        for target in notify_targets:
            target.send_json(
                {
                    "type": "room_updated",
                    "peerId": peer.peer_id,
                    "faction": requested_faction,
                    "room": pub,
                }
            )
        return pub, ""

    def upsert_building(
        self, peer: WsPeerConnection, bld_payload: dict[str, object], event_type: str = "building_updated"
    ) -> dict[str, object] | None:
        notify_targets: list[WsPeerConnection] = []
        with self._lock:
            rid = peer.room_id
            if not rid or rid not in self._rooms:
                return None
            room = self._rooms[rid]
            buildings: dict[str, dict[str, object]] = room.setdefault("buildings", {})  # type: ignore[assignment]
            net_bld_id = str(bld_payload.get("netBldId") or "")
            if not net_bld_id:
                return None
            if len(buildings) >= 256 and net_bld_id not in buildings:
                return None
            buildings[net_bld_id] = bld_payload
            members: dict[str, str] = room["members"]  # type: ignore[assignment]
            for pid in members:
                if pid == peer.peer_id:
                    continue
                other = self._peers.get(pid)
                if other is not None:
                    notify_targets.append(other)
        for target in notify_targets:
            target.send_json(
                {
                    "type": event_type,
                    "peerId": peer.peer_id,
                    "building": bld_payload,
                }
            )
        return bld_payload

    def elect_commander(self, peer: WsPeerConnection) -> tuple[dict[str, object] | None, str]:
        notify_targets: list[WsPeerConnection] = []
        with self._lock:
            rid = peer.room_id
            if not rid or rid not in self._rooms:
                return None, "Not in a room"
            room = self._rooms[rid]
            members: dict[str, str] = room["members"]  # type: ignore[assignment]
            fac = members.get(peer.peer_id) or peer.faction
            if fac not in ALLOWED_FACTIONS:
                return None, "Join a team before becoming Commander"
            commanders: dict[str, str | None] = room.setdefault("commanders", {"human": None, "beast": None})  # type: ignore[assignment]
            commanders[fac] = peer.peer_id
            pub = self._serialize_room_unlocked(room)
            for pid in members:
                if pid == peer.peer_id:
                    continue
                other = self._peers.get(pid)
                if other is not None:
                    notify_targets.append(other)
        for target in notify_targets:
            target.send_json(
                {
                    "type": "commander_updated",
                    "peerId": peer.peer_id,
                    "faction": fac,
                    "room": pub,
                }
            )
        return pub, ""

    def leave_room(self, peer: WsPeerConnection) -> bool:
        notify_targets: list[WsPeerConnection] = []
        room_pub: dict[str, object] | None = None
        with self._lock:
            rid = peer.room_id
            if not rid or rid not in self._rooms:
                peer.room_id = None
                return False
            peer.room_id = None
            room = self._rooms[rid]
            members: dict[str, str] = room["members"]  # type: ignore[assignment]
            members.pop(peer.peer_id, None)
            self._clear_peer_commander_unlocked(room, peer.peer_id)
            if not members:
                if room.get("mode") == "duel" and not room.get("buildings"):
                    self._rooms.pop(rid, None)
                else:
                    room["hostId"] = None
                    room["emptySince"] = time.monotonic()
            else:
                if room.get("hostId") == peer.peer_id or not room.get("hostId"):
                    room["hostId"] = next(iter(members.keys()))
                room_pub = self._serialize_room_unlocked(room)
                for pid in members:
                    other = self._peers.get(pid)
                    if other is not None:
                        notify_targets.append(other)
        for target in notify_targets:
            target.send_json(
                {
                    "type": "peer_left",
                    "peerId": peer.peer_id,
                    "room": room_pub,
                }
            )
        return True

    def broadcast_to_room_others(
        self, sender: WsPeerConnection, payload: dict[str, object]
    ) -> int:
        targets: list[WsPeerConnection] = []
        with self._lock:
            rid = sender.room_id
            if not rid or rid not in self._rooms:
                return 0
            room = self._rooms[rid]
            members: dict[str, str] = room["members"]  # type: ignore[assignment]
            for pid in members:
                if pid == sender.peer_id:
                    continue
                other = self._peers.get(pid)
                if other is not None:
                    targets.append(other)
        sent = 0
        for target in targets:
            if target.send_json(payload):
                sent += 1
        return sent


MULTIPLAYER_HUB = MultiplayerHub()


def _sanitize_peer_state(peer: WsPeerConnection, raw_state: object) -> dict[str, object] | None:
    if not isinstance(raw_state, dict):
        return None
    if peer.faction not in ALLOWED_FACTIONS:
        return None
    faction = raw_state.get("faction")
    fac = faction if faction in ALLOWED_FACTIONS else peer.faction
    return {
        "peerId": peer.peer_id,
        "faction": fac,
        "classId": _sanitize_ident(raw_state.get("classId"), "nomad", 24),
        "x": round(_clamp_num(raw_state.get("x"), -512.0, 512.0, 0.0), 3),
        "y": round(_clamp_num(raw_state.get("y"), -64.0, 256.0, 0.0), 3),
        "z": round(_clamp_num(raw_state.get("z"), -512.0, 512.0, 0.0), 3),
        "yaw": round(_clamp_num(raw_state.get("yaw"), -100.0, 100.0, 0.0), 4),
        "pitch": round(_clamp_num(raw_state.get("pitch"), -2.0, 2.0, 0.0), 4),
        "hp": round(_clamp_num(raw_state.get("hp"), 0.0, 20000.0, 250.0), 1),
        "maxHp": round(_clamp_num(raw_state.get("maxHp"), 1.0, 20000.0, 250.0), 1),
        "activeSlot": int(_clamp_num(raw_state.get("activeSlot"), 1, 5, 1)),
        "weaponId": _sanitize_ident(raw_state.get("weaponId"), "crossbow", 24),
        "animClip": _sanitize_ident(raw_state.get("animClip"), "idle", 24),
        "animTime": round(_clamp_num(raw_state.get("animTime"), 0.0, 10000.0, 0.0), 3),
        "blocking": bool(raw_state.get("blocking")),
        "sprinting": bool(raw_state.get("sprinting")),
        "isMoving": bool(raw_state.get("isMoving")),
        "onGround": bool(raw_state.get("onGround", True)),
        "dead": bool(raw_state.get("dead")),
        "isOfficer": bool(raw_state.get("isOfficer")),
        "level": int(_clamp_num(raw_state.get("level"), 1, 20, 1)),
    }


def _sanitize_combat_event(peer: WsPeerConnection, raw_ev: object) -> dict[str, object] | None:
    if not isinstance(raw_ev, dict):
        return None
    kind = raw_ev.get("kind")
    if kind not in ALLOWED_COMBAT_EVENTS:
        return None
    return {
        "peerId": peer.peer_id,
        "kind": kind,
        "dx": round(_clamp_num(raw_ev.get("dx"), -2.0, 2.0, 0.0), 4),
        "dy": round(_clamp_num(raw_ev.get("dy"), -2.0, 2.0, 0.0), 4),
        "dz": round(_clamp_num(raw_ev.get("dz"), -2.0, 2.0, 1.0), 4),
        "weaponId": _sanitize_ident(raw_ev.get("weaponId"), "crossbow", 24),
    }


def _sanitize_building(peer: WsPeerConnection, raw_bld: object) -> dict[str, object] | None:
    if not isinstance(raw_bld, dict):
        return None
    if peer.faction not in ALLOWED_FACTIONS:
        return None
    net_bld_id = _sanitize_ident(raw_bld.get("netBldId"), "", 48)
    def_id = _sanitize_ident(raw_bld.get("defId"), "", 32)
    if not net_bld_id or not def_id:
        return None
    raw_fac = raw_bld.get("faction")
    faction = raw_fac if raw_fac in ALLOWED_FACTIONS else peer.faction
    build_time = round(_clamp_num(raw_bld.get("buildTime"), 1.0, 600.0, 10.0), 2)
    max_hp = round(_clamp_num(raw_bld.get("maxHp"), 1.0, 100000.0, 500.0), 1)
    hp = round(_clamp_num(raw_bld.get("hp"), 0.0, max_hp, max_hp), 1)
    built = bool(raw_bld.get("built", False))
    build_progress = round(
        _clamp_num(raw_bld.get("buildProgress"), 0.0, build_time, build_time if built else 0.0), 3
    )
    return {
        "netBldId": net_bld_id,
        "defId": def_id,
        "faction": faction,
        "x": round(_clamp_num(raw_bld.get("x"), -512.0, 512.0, 0.0), 2),
        "y": round(_clamp_num(raw_bld.get("y"), -64.0, 256.0, 0.0), 2),
        "z": round(_clamp_num(raw_bld.get("z"), -512.0, 512.0, 0.0), 2),
        "yaw": round(_clamp_num(raw_bld.get("yaw"), -100.0, 100.0, 0.0), 4),
        "hp": hp,
        "maxHp": max_hp,
        "built": built,
        "buildProgress": build_progress,
        "buildTime": build_time,
        "destroyed": bool(raw_bld.get("destroyed", False) or hp <= 0.0),
    }


class SavageDRXRequestHandler(http.server.BaseHTTPRequestHandler):
    """Secure static asset handler restricted to PUBLIC_ROOT."""

    server_version = "SavageDRXLocal/1.0"
    sys_version = ""

    def send_security_headers(self, port: int) -> None:
        self.send_header("Content-Security-Policy", CSP_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        )
        self.send_header("Cache-Control", "no-store, max-age=0")
        origin = (self.headers.get("Origin") or "").strip()
        allowed_origins = _get_allowed_origins(port)
        is_cross_origin_allowed = bool(origin and origin in allowed_origins and not origin.startswith(("http://127.0.0.1:", "http://localhost:")))
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header(
            "Cross-Origin-Resource-Policy",
            "cross-origin" if is_cross_origin_allowed else "same-origin",
        )
        if origin in allowed_origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Vary", "Origin")

    def _reject(self, status_code: int, message: str) -> None:
        body = message.encode("utf-8")
        self.send_response(status_code)
        self.send_security_headers(self.server.server_address[1])
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if status_code == 405:
            self.send_header("Allow", "GET, HEAD")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _handle_static(self, send_body: bool) -> None:
        client_ip = self.client_address[0] if self.client_address else "unknown"
        if not RATE_LIMITER.allow(client_ip):
            self._reject(429, "Too Many Requests")
            return

        if self.command not in ALLOWED_METHODS:
            self._reject(405, "Method Not Allowed")
            return

        parsed = urllib.parse.urlsplit(self.path)
        raw_path = urllib.parse.unquote(parsed.path)

        # Reject null bytes or backslashes explicitly
        if "\x00" in raw_path or "\\" in raw_path:
            self._reject(400, "Bad Request")
            return

        if raw_path == "/api/rooms":
            payload = json.dumps({"rooms": MULTIPLAYER_HUB.list_rooms()}, separators=(",", ":")).encode("utf-8")
            self.send_response(200)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        if raw_path == "/api/health":
            payload = json.dumps(
                {"ok": True, "mode": "cloud-bridge" if CLOUD_BRIDGE_MODE else "local"},
                separators=(",", ":"),
            ).encode("utf-8")
            self.send_response(200)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        if raw_path == "/api/drx_auth":
            auth_pub = (
                _cloud_auth_public(_parse_cookie_sid(self.headers.get("Cookie") or ""))
                if CLOUD_BRIDGE_MODE
                else get_drx_auth_public()
            )
            payload = json.dumps(auth_pub, separators=(",", ":")).encode("utf-8")
            self.send_response(200)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        if raw_path == "/api/demos":
            payload = json.dumps({"ok": True, "demos": demo_replay.list_native_demos()}, separators=(",", ":")).encode("utf-8")
            self.send_response(200)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        if raw_path == "/api/drx_servers":
            payload = json.dumps(get_drx_server_list(), separators=(",", ":")).encode("utf-8")
            self.send_response(200)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        if raw_path == "/api/drx_map":
            qs = urllib.parse.parse_qs(parsed.query)
            map_id = (qs.get("map") or [""])[0]
            map_url = (qs.get("url") or ["https://sav1maps.savagedrx.com"])[0]
            map_data = fetch_and_parse_drx_map(map_id, map_url)
            payload = json.dumps(map_data, separators=(",", ":")).encode("utf-8")
            self.send_response(200 if map_data.get("ok") else 404)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return

        if raw_path == "/ws":
            if not send_body:
                self._reject(405, "Method Not Allowed")
                return
            self._handle_websocket_upgrade()
            return

        if raw_path in ("", "/"):
            rel_path = "index.html"
        elif raw_path == "/favicon.ico":
            # Serve inline empty icon cleanly without 404 noise
            self.send_response(204)
            self.send_security_headers(self.server.server_address[1])
            self.end_headers()
            return
        else:
            rel_path = raw_path.lstrip("/")

        candidate = os.path.realpath(os.path.join(PUBLIC_ROOT, rel_path))
        # Strict directory boundary verification with trailing separator
        if not candidate.startswith(PUBLIC_ROOT + os.sep):
            self._reject(403, "Forbidden")
            return

        if not os.path.isfile(candidate):
            self._reject(404, "Not Found")
            return

        _, ext = os.path.splitext(candidate)
        ext = ext.lower()
        content_type = MIME_MAP.get(ext)
        if content_type is None:
            guessed, _ = mimetypes.guess_type(candidate)
            content_type = guessed or "application/octet-stream"

        try:
            file_size = os.path.getsize(candidate)
            range_hdr = self.headers.get("Range")
            start = 0
            end = max(0, file_size - 1)
            is_partial = False

            if range_hdr and range_hdr.startswith("bytes=") and file_size > 0:
                spec = range_hdr[6:].strip()
                if "," not in spec and "-" in spec:
                    left, right = spec.split("-", 1)
                    left = left.strip()
                    right = right.strip()
                    try:
                        if left == "" and right != "":
                            suffix_len = int(right)
                            if suffix_len <= 0:
                                raise ValueError("Invalid suffix")
                            start = max(0, file_size - suffix_len)
                            end = file_size - 1
                            is_partial = True
                        elif left != "":
                            start = int(left)
                            end = int(right) if right != "" else file_size - 1
                            if start < 0 or start >= file_size or end < start:
                                self.send_response(416)
                                self.send_security_headers(self.server.server_address[1])
                                self.send_header("Content-Range", f"bytes */{file_size}")
                                self.send_header("Content-Length", "0")
                                self.end_headers()
                                return
                            end = min(end, file_size - 1)
                            is_partial = True
                    except ValueError:
                        is_partial = False
                        start = 0
                        end = file_size - 1

            length = (end - start + 1) if file_size > 0 else 0
            with open(candidate, "rb") as fh:
                if start > 0:
                    fh.seek(start)
                data = fh.read(length)
        except OSError:
            self._reject(500, "Internal Server Error")
            return

        self.send_response(206 if is_partial else 200)
        self.send_security_headers(self.server.server_address[1])
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        if is_partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if send_body and data:
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _read_exact(self, n: int) -> bytes | None:
        buf = bytearray()
        while len(buf) < n:
            try:
                chunk = self.rfile.read(n - len(buf))
            except (OSError, TimeoutError):
                return None
            if not chunk:
                return None
            buf.extend(chunk)
        return bytes(buf)

    def _read_ws_frame(self, peer: WsPeerConnection) -> tuple[int, bytes] | None:
        hdr = self._read_exact(2)
        if hdr is None:
            return None
        b0, b1 = hdr[0], hdr[1]
        opcode = b0 & 0x0F
        masked = (b1 & 0x80) != 0
        if not masked:
            peer.send_close(1002, "Client frames must be masked")
            return None
        length = b1 & 0x7F
        if length == 126:
            ext = self._read_exact(2)
            if ext is None:
                return None
            length = struct.unpack("!H", ext)[0]
        elif length == 127:
            ext = self._read_exact(8)
            if ext is None:
                return None
            length = struct.unpack("!Q", ext)[0]

        if length > MAX_WS_FRAME_BYTES:
            peer.send_close(1009, "Frame too large")
            return None

        mask_key = self._read_exact(4)
        if mask_key is None:
            return None
        raw_payload = self._read_exact(length) if length > 0 else b""
        if raw_payload is None:
            return None

        unmasked = bytes(raw_payload[i] ^ mask_key[i & 3] for i in range(length))
        return opcode, unmasked

    def _handle_websocket_upgrade(self) -> None:
        port = self.server.server_address[1]
        origin = (self.headers.get("Origin") or "").strip()
        allowed_origins = _get_allowed_origins(port)
        if origin not in allowed_origins:
            self._reject(403, "Forbidden Origin")
            return

        upgrade_hdr = (self.headers.get("Upgrade") or "").lower()
        ws_version = (self.headers.get("Sec-WebSocket-Version") or "").strip()
        ws_key = (self.headers.get("Sec-WebSocket-Key") or "").strip()
        if upgrade_hdr != "websocket" or ws_version != "13" or not ws_key:
            self._reject(400, "Bad WebSocket Handshake")
            return
        try:
            decoded_key = base64.b64decode(ws_key, validate=True)
            if len(decoded_key) != 16:
                self._reject(400, "Invalid Sec-WebSocket-Key")
                return
        except Exception:
            self._reject(400, "Invalid Sec-WebSocket-Key")
            return

        accept_token = base64.b64encode(
            hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()
        ).decode("ascii")

        self.close_connection = True
        self.send_response(101, "Switching Protocols")
        self.send_security_headers(port)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept_token)
        self.end_headers()
        try:
            self.wfile.flush()
        except OSError:
            return

        self.request.settimeout(WS_IDLE_TIMEOUT_SEC)
        peer_id = f"p_{secrets.token_hex(6)}"
        session_token = secrets.token_urlsafe(24)
        peer = WsPeerConnection(peer_id, session_token, self.request)
        if CLOUD_BRIDGE_MODE:
            peer.drx_auth = _cloud_auth_raw(_parse_cookie_sid(self.headers.get("Cookie") or ""))
        else:
            peer.drx_auth = None
        MULTIPLAYER_HUB.register_peer(peer)

        try:
            peer.send_json(
                {
                    "type": "welcome",
                    "peerId": peer_id,
                    "sessionToken": session_token,
                    "rooms": MULTIPLAYER_HUB.list_rooms(),
                }
            )
            while not peer.closed:
                frame = self._read_ws_frame(peer)
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x8:
                    peer.send_close(1000, "Normal Closure")
                    break
                if opcode == 0x9:
                    peer.send_frame(0xA, payload[:125])
                    continue
                if opcode == 0xA:
                    continue
                if opcode != 0x1:
                    peer.send_close(1003, "Unsupported frame type")
                    break
                if not peer.allow_message():
                    peer.send_close(1008, "Rate limit exceeded")
                    break
                try:
                    msg = json.loads(payload.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    peer.send_json({"type": "error", "message": "Malformed JSON payload"})
                    continue
                if not isinstance(msg, dict):
                    continue
                self._dispatch_ws_message(peer, msg)
        finally:
            peer.closed = True
            with _DRX_SESSIONS_LOCK:
                _DRX_CONNECT_SEQ[peer.peer_id] = _DRX_CONNECT_SEQ.get(peer.peer_id, 0) + 1
                prev_drx = _DRX_SESSIONS.pop(peer.peer_id, None)
            if prev_drx is not None:
                prev_drx.close()
            prev_demo = _DEMO_SESSIONS.pop(peer.peer_id, None)
            if prev_demo is not None:
                prev_demo.stop()
            MULTIPLAYER_HUB.unregister_peer(peer)

    def _dispatch_ws_message(self, peer: WsPeerConnection, msg: dict[str, object]) -> None:
        tok = msg.get("token")
        if not isinstance(tok, str) or not secrets.compare_digest(tok, peer.session_token):
            peer.send_close(1008, "Invalid session token")
            return

        msg_type = msg.get("type")
        if msg_type == "ping":
            peer.send_json({"type": "pong"})
            return

        if msg_type == "list_rooms":
            peer.send_json({"type": "rooms", "rooms": MULTIPLAYER_HUB.list_rooms()})
            return

        if msg_type == "create_room":
            raw_name = str(msg.get("name") or "Newerth Arena").strip()[:28]
            if not ROOM_NAME_RE.match(raw_name):
                raw_name = "Newerth Arena"
            map_id = str(msg.get("mapId") or "eden2")
            if map_id not in ALLOWED_MAP_IDS:
                map_id = "eden2"
            mode = str(msg.get("mode") or "rts")
            if mode not in ALLOWED_GAME_MODES:
                mode = "rts"
            default_fac = "human" if mode == "duel" else "spectator"
            faction = str(msg.get("faction") or default_fac)
            if faction not in ALLOWED_ROOM_ROLES:
                faction = default_fac
            room_pub = MULTIPLAYER_HUB.create_room(peer, raw_name, map_id, mode, faction)
            if room_pub is None:
                peer.send_json({"type": "error", "message": "Maximum room limit reached"})
            else:
                peer.send_json(
                    {
                        "type": "room_joined",
                        "roomId": room_pub["id"],
                        "room": room_pub,
                    }
                )
            return

        if msg_type == "join_room":
            room_id = _sanitize_ident(msg.get("roomId"), "", 32)
            faction = str(msg.get("faction") or "spectator")
            if faction not in ALLOWED_ROOM_ROLES:
                faction = "spectator"
            room_pub, err = MULTIPLAYER_HUB.join_room(peer, room_id, faction)
            if room_pub is None:
                peer.send_json({"type": "error", "message": err or "Unable to join room"})
            else:
                peer.send_json(
                    {
                        "type": "room_joined",
                        "roomId": room_pub["id"],
                        "room": room_pub,
                    }
                )
            return

        if msg_type == "request_team":
            faction = str(msg.get("faction") or "spectator")
            room_pub, err = MULTIPLAYER_HUB.request_team(peer, faction)
            if room_pub is None:
                peer.send_json(
                    {
                        "type": "team_ack",
                        "accepted": False,
                        "faction": peer.faction,
                        "message": err or "Team change rejected",
                    }
                )
            else:
                peer.send_json(
                    {
                        "type": "team_ack",
                        "accepted": True,
                        "faction": peer.faction,
                        "room": room_pub,
                    }
                )
            return

        if msg_type == "elect_commander":
            room_pub, err = MULTIPLAYER_HUB.elect_commander(peer)
            if room_pub is None:
                peer.send_json({"type": "error", "message": err or "Cannot become commander"})
            else:
                peer.send_json(
                    {
                        "type": "commander_updated",
                        "peerId": peer.peer_id,
                        "faction": peer.faction,
                        "room": room_pub,
                    }
                )
            return

        if msg_type in ("place_building", "update_building"):
            clean_bld = _sanitize_building(peer, msg.get("building"))
            if clean_bld is not None:
                ev_name = "building_placed" if msg_type == "place_building" else "building_updated"
                MULTIPLAYER_HUB.upsert_building(peer, clean_bld, ev_name)
            return

        if msg_type == "leave_room":
            MULTIPLAYER_HUB.leave_room(peer)
            peer.send_json({"type": "room_left"})
            return

        if msg_type == "state":
            clean_state = _sanitize_peer_state(peer, msg.get("state"))
            if clean_state is not None:
                MULTIPLAYER_HUB.broadcast_to_room_others(
                    peer, {"type": "peer_state", "state": clean_state}
                )
            return

        if msg_type == "combat_event":
            clean_ev = _sanitize_combat_event(peer, msg.get("event"))
            if clean_ev is not None:
                MULTIPLAYER_HUB.broadcast_to_room_others(
                    peer, {"type": "peer_event", "event": clean_ev}
                )
            return

        if msg_type == "demo_play":
            filename = demo_replay.sanitize_demo_filename(str(msg.get("filename") or ""))
            with _DRX_SESSIONS_LOCK:
                _DRX_CONNECT_SEQ[peer.peer_id] = _DRX_CONNECT_SEQ.get(peer.peer_id, 0) + 1
                prev_drx = _DRX_SESSIONS.pop(peer.peer_id, None)
            if prev_drx is not None:
                prev_drx.close()
            prev_demo = _DEMO_SESSIONS.pop(peer.peer_id, None)
            if prev_demo is not None:
                prev_demo.stop()
            demo_path = demo_replay.DEMOS_DIR / filename
            if not demo_path.is_file():
                peer.send_json({"type": "demo_error", "error": f"Demo file not found: {filename}"})
                return

            peer.send_json({
                "type": "demo_loading",
                "filename": filename,
                "stage": "decode",
                "progress": 20,
                "message": f"Decoding native replay {filename}...",
            })

            def _load_and_start_demo() -> None:
                try:
                    mtime = demo_path.stat().st_mtime
                    cache_key = f"{filename}:{mtime}"
                    decoded = _DEMO_DECODE_CACHE.get(cache_key)
                    if decoded is None:
                        decoded = demo_replay.decode_native_demo(
                            demo_path, SilverbackNetDecoder, map_fetcher=fetch_and_parse_drx_map
                        )
                        if len(_DEMO_DECODE_CACHE) >= 6:
                            _DEMO_DECODE_CACHE.clear()
                        _DEMO_DECODE_CACHE[cache_key] = decoded
                    if peer.closed:
                        return
                    demo_map = str(decoded.get("map") or "eden2")
                    peer.send_json({
                        "type": "demo_loading",
                        "filename": filename,
                        "map": demo_map,
                        "stage": "map_download",
                        "progress": 65,
                        "message": f"Loading map archive {demo_map}.s2z for replay...",
                    })
                    dsess = demo_replay.NativeDemoReplaySession(decoded, peer, fetch_and_parse_drx_map)
                    _DEMO_SESSIONS[peer.peer_id] = dsess
                    dsess.start()
                except Exception as exc:
                    if not peer.closed:
                        peer.send_json({"type": "demo_error", "error": f"Failed to decode demo: {exc}"})

            threading.Thread(target=_load_and_start_demo, daemon=True).start()
            return

        if msg_type == "demo_control":
            dsess = _DEMO_SESSIONS.get(peer.peer_id)
            action = str(msg.get("action") or "").strip().lower()
            if dsess is not None:
                if action == "pause":
                    dsess.set_paused(True)
                elif action == "resume":
                    dsess.set_paused(False)
                elif action == "speed":
                    dsess.set_speed(float(msg.get("speed") or 1.0))
                elif action == "seek":
                    dsess.seek(float(msg.get("timeSec") or 0.0))
                elif action == "stop":
                    _DEMO_SESSIONS.pop(peer.peer_id, None)
                    dsess.stop()
                    peer.send_json({"type": "demo_stopped"})
            elif action == "stop":
                peer.send_json({"type": "demo_stopped"})
            return

        if msg_type == "connect_drx":
            prev_demo = _DEMO_SESSIONS.pop(peer.peer_id, None)
            if prev_demo is not None:
                prev_demo.stop()
            addr = str(msg.get("addr") or "").strip()[:64]
            hint_map = str(msg.get("map") or "").strip()[:64]
            raw_team = msg.get("team")
            team_id = int(raw_team) if raw_team is not None else None
            with _DRX_SESSIONS_LOCK:
                seq_num = _DRX_CONNECT_SEQ.get(peer.peer_id, 0) + 1
                _DRX_CONNECT_SEQ[peer.peer_id] = seq_num
                prev = _DRX_SESSIONS.pop(peer.peer_id, None)
            if prev is not None:
                prev.close()
            peer.send_json({
                "type": "drx_loading",
                "addr": addr,
                "stage": "auth",
                "progress": 8,
                "message": f"Initiating connection to {addr}...",
            })

            def _run_drx_connect() -> None:
                session = SilverbackSession(addr, hint_map=hint_map, auth_state=getattr(peer, "drx_auth", None))

                def _on_progress(stage: str, pct: int, message: str, extra: dict[str, object]) -> None:
                    with _DRX_SESSIONS_LOCK:
                        still_current = _DRX_CONNECT_SEQ.get(peer.peer_id) == seq_num
                    if not still_current or peer.closed:
                        return
                    payload: dict[str, object] = {
                        "type": "drx_loading",
                        "addr": addr,
                        "stage": stage,
                        "progress": max(0, min(100, int(pct))),
                        "message": message,
                    }
                    if extra:
                        payload.update(extra)
                    peer.send_json(payload)

                status = session.connect_and_handshake(progress_cb=_on_progress)
                with _DRX_SESSIONS_LOCK:
                    still_current = (not peer.closed) and (_DRX_CONNECT_SEQ.get(peer.peer_id) == seq_num)
                    if still_current and status.get("connected"):
                        _DRX_SESSIONS[peer.peer_id] = session
                if not still_current:
                    session.close()
                    return
                if status.get("connected"):
                    session.start_stream(peer, team=team_id)
                else:
                    peer.send_json({
                        "type": "drx_loading",
                        "addr": addr,
                        "stage": "error",
                        "error": True,
                        "progress": 0,
                        "message": str(status.get("message") or "Unable to connect to DRX server"),
                    })
                peer.send_json({"type": "drx_status", **status})
                if status.get("playerList"):
                    peer.send_json({"type": "drx_players", "addr": addr, "players": status["playerList"]})

            threading.Thread(target=_run_drx_connect, daemon=True).start()
            return

        if msg_type == "drx_set_team":
            session = _DRX_SESSIONS.get(peer.peer_id)
            target_team = int(msg.get("team", 0) if msg.get("team") is not None else 0)
            ok = session.set_team(target_team) if session is not None else False
            peer.send_json({"type": "drx_team_ack", "ok": ok, "team": target_team})
            return

        if msg_type == "drx_input":
            session = _DRX_SESSIONS.get(peer.peer_id)
            ok = session.send_input(msg.get("input") or {}) if session is not None else False
            peer.send_json({"type": "drx_input_ack", "ok": ok})
            return

        if msg_type == "drx_command":
            session = _DRX_SESSIONS.get(peer.peer_id)
            action = str(msg.get("action") or "").strip()
            res: dict[str, object] = {"ok": False, "action": action}
            if session is not None:
                if action == "request_commander":
                    t_arg = msg.get("team")
                    t_val = int(t_arg) if t_arg is not None else None
                    res = {"ok": session.request_commander(t_val), "action": action}
                elif action == "resign_commander":
                    res = {"ok": session.resign_commander(), "action": action}
                elif action == "vote":
                    v_cmd = "vote yes" if bool(msg.get("yes", True)) else "vote no"
                    res = {"ok": session.send_reliable_cmd(v_cmd), "action": action, "cmd": v_cmd}
                elif action == "enter_loadout":
                    res = {"ok": session.send_reliable_cmd("loadout"), "action": action}
                elif action == "deploy":
                    res = {
                        **session.deploy_unit(
                            str(msg.get("unitObjectKey") or msg.get("unit") or ""),
                            str(msg.get("weaponObjectKey") or msg.get("weapon") or ""),
                            int(msg.get("spawnId") if msg.get("spawnId") is not None else -1),
                            item_keys=msg.get("items") if isinstance(msg.get("items"), list) else None,
                        ),
                        "action": action,
                    }
                elif action == "inv_select":
                    slot_idx = max(0, min(15, int(msg.get("slot") or 0)))
                    session._last_sent_inv_slot = slot_idx
                    ok_sel = session.send_input({"slot": slot_idx + 1, "deltaMs": 20}, from_user=True)
                    res = {"ok": bool(ok_sel), "action": action, "slot": slot_idx}
                elif action == "giveback":
                    slot_idx = max(0, min(15, int(msg.get("slot") or 0)))
                    res = {"ok": session.send_reliable_cmd(f"giveback {slot_idx}"), "action": action, "slot": slot_idx}
                elif action == "purchase_item":
                    raw_slot = int(msg.get("slot") if msg.get("slot") is not None else 2)
                    if 1 <= raw_slot <= 4:
                        res = {
                            **session.commander_purchase(
                                str(msg.get("objectKey") or ""),
                                raw_slot,
                            ),
                            "action": action,
                        }
                    else:
                        res = {"ok": False, "error": "Invalid inventory slot (expected 1..4)", "action": action}
                elif action == "spawn_bld":
                    res = {
                        **session.commander_spawn_building(
                            msg.get("objectKey") or "",
                            float(msg.get("x") or 0.0),
                            float(msg.get("y") or 0.0),
                            float(msg.get("z") or 0.0),
                            float(msg.get("yaw") or 0.0),
                        ),
                        "action": action,
                    }
                elif action == "loc_goal":
                    res = {
                        **session.commander_loc_goal(
                            int(msg.get("unitId") or 0),
                            float(msg.get("x") or 0.0),
                            float(msg.get("y") or 0.0),
                            float(msg.get("z") or 0.0),
                            bool(msg.get("queue")),
                        ),
                        "action": action,
                    }
                elif action == "obj_goal":
                    res = {
                        **session.commander_obj_goal(
                            int(msg.get("unitId") or 0),
                            int(msg.get("targetId") or 0),
                            bool(msg.get("queue")),
                        ),
                        "action": action,
                    }
                elif action == "purchase":
                    res = {
                        **session.commander_purchase(
                            msg.get("objectKey") or "",
                            int(msg.get("targetId") or 0),
                        ),
                        "action": action,
                    }
                elif action == "raw":
                    res = {"ok": session.send_reliable_cmd(str(msg.get("cmd") or "")), "action": action}
            peer.send_json({"type": "drx_command_ack", **res})
            return

        if msg_type == "drx_disconnect":
            with _DRX_SESSIONS_LOCK:
                _DRX_CONNECT_SEQ[peer.peer_id] = _DRX_CONNECT_SEQ.get(peer.peer_id, 0) + 1
                prev = _DRX_SESSIONS.pop(peer.peer_id, None)
            if prev is not None:
                prev.close()
            peer.send_json({"type": "drx_status", "connected": False, "message": "Disconnected from DRX server"})
            return

        if msg_type == "drx_chat":
            clean_txt = str(msg.get("text") or "").strip()[:140]
            if clean_txt:
                session = _DRX_SESSIONS.get(peer.peer_id)
                if session is not None:
                    session.send_chat(clean_txt)
                MULTIPLAYER_HUB.broadcast_to_room_others(
                    peer,
                    {
                        "type": "drx_chat",
                        "sender": peer.peer_id,
                        "text": clean_txt,
                    },
                )
            return

    def do_GET(self) -> None:
        self._handle_static(send_body=True)

    def do_HEAD(self) -> None:
        self._handle_static(send_body=False)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        raw_path = parsed.path
        if raw_path == "/api/demos/upload":
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 50 * 1024 * 1024:
                self._reject(400, "Bad Request")
                return
            raw_bytes = self.rfile.read(length)
            fname = self.headers.get("X-Demo-Filename") or "uploaded.demo"
            res = demo_replay.save_uploaded_demo(fname, raw_bytes)
            payload = json.dumps(res, separators=(",", ":")).encode("utf-8")
            self.send_response(200 if res.get("ok") else 400)
            self.send_security_headers(self.server.server_address[1])
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if raw_path not in ("/api/drx_login", "/api/drx_logout"):
            self._reject(405, "Method Not Allowed")
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length < 0 or length > 8192:
            self._reject(400, "Bad Request")
            return
        body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            msg = json.loads(body.decode("utf-8", errors="replace")) if body else {}
        except ValueError:
            msg = {}
        set_cookie_hdr: str | None = None
        if raw_path == "/api/drx_login":
            if CLOUD_BRIDGE_MODE:
                res, new_sid = _cloud_auth_login(
                    str(msg.get("username") or ""),
                    str(msg.get("password") or ""),
                )
                if new_sid:
                    is_https = (self.headers.get("X-Forwarded-Proto") or "").lower() == "https" or (
                        (self.headers.get("Origin") or "").startswith("https://")
                    )
                    if is_https:
                        set_cookie_hdr = f"__Secure-drx_sid={new_sid}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age={int(CLOUD_AUTH_TTL_SEC)}"
                    else:
                        set_cookie_hdr = f"drx_sid={new_sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age={int(CLOUD_AUTH_TTL_SEC)}"
            else:
                res = drx_metaserver_login(
                    str(msg.get("username") or ""),
                    str(msg.get("password") or ""),
                    remember=bool(msg.get("remember", True)),
                )
        else:
            if CLOUD_BRIDGE_MODE:
                old_sid = _parse_cookie_sid(self.headers.get("Cookie") or "")
                res = _cloud_auth_logout(old_sid)
                set_cookie_hdr = "__Secure-drx_sid=; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=0"
            else:
                res = drx_metaserver_logout()
        payload = json.dumps(res, separators=(",", ":")).encode("utf-8")
        self.send_response(200 if res.get("ok") else 401)
        self.send_security_headers(self.server.server_address[1])
        if set_cookie_hdr:
            self.send_header("Set-Cookie", set_cookie_hdr)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_PUT(self) -> None:
        self._reject(405, "Method Not Allowed")

    def do_DELETE(self) -> None:
        self._reject(405, "Method Not Allowed")

    def do_PATCH(self) -> None:
        self._reject(405, "Method Not Allowed")

    def do_OPTIONS(self) -> None:
        port = self.server.server_address[1]
        origin = (self.headers.get("Origin") or "").strip()
        if os.environ.get("SAVAGE_ALLOWED_ORIGIN", "").strip() and origin in _get_allowed_origins(port):
            self.send_response(204)
            self.send_security_headers(port)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._reject(405, "Method Not Allowed")

    def do_TRACE(self) -> None:
        self._reject(405, "Method Not Allowed")

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write(f"[SavageDRX] {self.address_string()} - {fmt % args}\n")


class ThreadedHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True


def find_available_port(preferred: int) -> int:
    for port in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((HOST, port))
                return port
            except OSError:
                continue
    raise RuntimeError("No available local port in range.")


def open_macos_browser(port: int) -> None:
    if not (1024 <= port <= 65535):
        return
    url = f"http://127.0.0.1:{port}/"
    open_bin = "/usr/bin/open"
    if sys.platform == "darwin" and os.path.isfile(open_bin):
        subprocess.Popen([open_bin, url], close_fds=True)


def main() -> int:
    env_port = int(os.environ.get("PORT") or DEFAULT_PORT)
    parser = argparse.ArgumentParser(description="Savage DRX Local Client & Cloud UDP Bridge Server")
    parser.add_argument("--port", type=int, default=env_port, help="Port (1024-65535)")
    parser.add_argument("--open", action="store_true", help="Open macOS default browser automatically")
    args = parser.parse_args()

    if not (1024 <= args.port <= 65535):
        sys.stderr.write("Port must be between 1024 and 65535.\n")
        return 1

    # Local dev/testing strictly binds to 127.0.0.1; cloud container bridge mode binds to container interface via SAVAGE_CLOUD_BRIDGE=1
    bind_host = "0.0.0.0" if CLOUD_BRIDGE_MODE else HOST
    port = args.port if CLOUD_BRIDGE_MODE else find_available_port(args.port)
    server = ThreadedHTTPServer((bind_host, port), SavageDRXRequestHandler)
    url = f"http://{bind_host}:{port}/"
    print("==========================================================")
    print("  SAVAGE DRX — Cloud UDP Bridge" if CLOUD_BRIDGE_MODE else "  SAVAGE DRX — macOS Standalone RTSS Client")
    print(f"  Listening on: {url}")
    print("  Press Ctrl+C to stop the server.")
    print("==========================================================", flush=True)

    if args.open and not CLOUD_BRIDGE_MODE:
        threading.Timer(0.35, open_macos_browser, args=(port,)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Savage DRX server...")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
