"""
Direct Headless Browser Playtest Runner via Chrome DevTools Protocol (CDP).
Uses standard library (urllib, json, socket, base64, os, struct) to interact with Chrome.
"""
import urllib.request
import json
import socket
import base64
import os
import struct
import time
import sys

class CDPClient:
    def __init__(self, port=9222):
        self.port = port
        self.sock = None
        self.req_id = 0
        self.events = []
        self.record_events = False

    def connect(self):
        targets = json.loads(urllib.request.urlopen(f'http://127.0.0.1:{self.port}/json').read().decode())
        page_targets = [t for t in targets if t.get('type') == 'page']
        if not page_targets:
            raise RuntimeError("No page target found in Chrome")
        target = page_targets[0]
        ws_url = target['webSocketDebuggerUrl']
        path = ws_url.split(f'127.0.0.1:{self.port}')[1]
        
        self.sock = socket.create_connection(('127.0.0.1', self.port), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode('ascii')
        req = (
            f'GET {path} HTTP/1.1\r\n'
            f'Host: 127.0.0.1:{self.port}\r\n'
            f'Upgrade: websocket\r\n'
            f'Connection: Upgrade\r\n'
            f'Sec-WebSocket-Key: {key}\r\n'
            f'Sec-WebSocket-Version: 13\r\n\r\n'
        )
        self.sock.sendall(req.encode('ascii'))
        resp = self.sock.recv(4096).decode('ascii', errors='ignore')
        if '101' not in resp:
            raise RuntimeError(f"WebSocket handshake failed: {resp}")
        return target

    def send_cmd(self, method, params=None):
        self.req_id += 1
        cid = self.req_id
        cmd = {'id': cid, 'method': method, 'params': params or {}}
        payload = json.dumps(cmd).encode('utf-8')
        mask = os.urandom(4)
        length = len(payload)
        if length <= 125:
            header = bytes([0x81, 0x80 | length])
        elif length <= 65535:
            header = bytes([0x81, 0x80 | 126]) + struct.pack('!H', length)
        else:
            header = bytes([0x81, 0x80 | 127]) + struct.pack('!Q', length)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(header + mask + masked)
        return cid

    def recv_msg(self):
        while True:
            h = self.sock.recv(2)
            if not h:
                return None
            b1, b2 = h[0], h[1]
            l = b2 & 0x7F
            if l == 126:
                l = struct.unpack('!H', self.sock.recv(2))[0]
            elif l == 127:
                l = struct.unpack('!Q', self.sock.recv(8))[0]
            data = b''
            while len(data) < l:
                chunk = self.sock.recv(l - len(data))
                if not chunk:
                    break
                data += chunk
            msg = json.loads(data.decode('utf-8'))
            return msg

    def call(self, method, params=None, timeout=10):
        cid = self.send_cmd(method, params)
        start = time.time()
        while time.time() - start < timeout:
            msg = self.recv_msg()
            if msg and msg.get('id') == cid:
                if 'error' in msg:
                    raise RuntimeError(f"CDP Error in {method}: {msg['error']}")
                return msg.get('result', {})
            if msg and self.record_events and 'method' in msg:
                meth = msg['method']
                if meth in ('Runtime.exceptionThrown', 'Log.entryAdded'):
                    self.events.append(msg)
                elif meth == 'Runtime.consoleAPICalled':
                    if (msg.get('params') or {}).get('type') in ('error', 'warning', 'assert'):
                        self.events.append(msg)
                elif meth == 'Network.responseReceived':
                    if int(((msg.get('params') or {}).get('response') or {}).get('status') or 200) >= 400:
                        self.events.append(msg)
        raise TimeoutError(f"Timeout calling {method}")

    def eval(self, expression, timeout=10):
        res = self.call('Runtime.evaluate', {
            'expression': expression,
            'returnByValue': True,
            'awaitPromise': True
        }, timeout=timeout)
        result = res.get('result', {})
        if result.get('subtype') == 'error':
            raise RuntimeError(f"JS Error: {result.get('description', result.get('value'))}")
        return result.get('value')

    def screenshot(self, path):
        res = self.call('Page.captureScreenshot', {'format': 'png'})
        data = base64.b64decode(res['data'])
        with open(path, 'wb') as f:
            f.write(data)
        return path

    def close(self):
        if self.sock:
            self.sock.close()
            self.sock = None
