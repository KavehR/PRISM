#!/usr/bin/env node
/**
 * relay.mjs — Bathymetric Flight state relay (Quest pilot → PC spectators).
 *
 * Dependency-free WebSocket server (RFC 6455, hand-rolled framing on
 * node:net + node:crypto).  Every message a client sends is forwarded
 * verbatim, same opcode, to every OTHER connected client — the pilot
 * (headset) publishes flight state, spectators (monitor PCs) consume it,
 * and anything a spectator sends goes back to the pilot.
 *
 * Reached from the Quest through `adb reverse tcp:8765 tcp:8765`, so the
 * page connects to ws://localhost:8765 over the USB (or wireless-adb)
 * tunnel.  Binary frames only carry state (see FlightBridge.js).
 *
 * Usage: node tools/flight-bridge/relay.mjs [port=8765]
 */

import net from 'node:net';
import crypto from 'node:crypto';

const PORT = Number(process.argv[2]) || 8765;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1 << 20;   // 1 MB: state packets are ~150 B

const clients = new Set();
let nextId = 1;

function frame(opcode, payload) {
    const n = payload.length;
    let head;
    if (n < 126) {
        head = Buffer.from([0x80 | opcode, n]);
    } else if (n < 65536) {
        head = Buffer.alloc(4);
        head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(n, 2);
    } else {
        head = Buffer.alloc(10);
        head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2);
    }
    return Buffer.concat([head, payload]);
}

function broadcast(from, opcode, payload) {
    const f = frame(opcode, payload);
    for (const c of clients) {
        if (c !== from && c.open) c.sock.write(f);
    }
}

function handleFrames(c) {
    // Parse as many complete frames as the buffer holds.
    for (;;) {
        const b = c.buf;
        if (b.length < 2) return;
        const fin = (b[0] & 0x80) !== 0;
        const opcode = b[0] & 0x0f;
        const masked = (b[1] & 0x80) !== 0;
        let len = b[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
        if (len > MAX_PAYLOAD || !masked) { c.sock.destroy(); return; }   // clients must mask
        if (b.length < off + 4 + len) return;
        const mask = b.subarray(off, off + 4);
        const data = Buffer.from(b.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
        c.buf = b.subarray(off + 4 + len);

        if (opcode === 0x8) { c.sock.end(frame(0x8, Buffer.alloc(0))); return; }   // close
        if (opcode === 0x9) { c.sock.write(frame(0xA, data)); continue; }         // ping → pong
        if (opcode === 0xA) continue;                                            // pong
        if (!fin || opcode === 0x0) continue;   // no fragmentation in this protocol
        if (opcode === 0x1 || opcode === 0x2) {
            c.msgs++;
            broadcast(c, opcode, data);
        }
    }
}

const server = net.createServer((sock) => {
    sock.setNoDelay(true);   // state packets must not wait for Nagle
    const c = { id: nextId++, sock, buf: Buffer.alloc(0), open: false, msgs: 0, role: '?' };

    sock.on('data', (chunk) => {
        c.buf = Buffer.concat([c.buf, chunk]);
        if (!c.open) {
            const end = c.buf.indexOf('\r\n\r\n');
            if (end < 0) { if (c.buf.length > 8192) sock.destroy(); return; }
            const head = c.buf.subarray(0, end).toString('latin1');
            c.buf = c.buf.subarray(end + 4);
            const key = /^sec-websocket-key:\s*(.+)$/im.exec(head)?.[1]?.trim();
            if (!key) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
            c.role = /[?&]role=(\w+)/.exec(head.split('\r\n')[0])?.[1] ?? '?';
            const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
            sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
                       `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
            c.open = true;
            clients.add(c);
            log(`+ #${c.id} ${c.role} (${sock.remoteAddress})`);
        }
        handleFrames(c);
    });
    const drop = () => {
        if (clients.delete(c)) log(`- #${c.id} ${c.role} after ${c.msgs} msgs`);
    };
    sock.on('close', drop);
    sock.on('error', drop);
});

function log(msg) {
    console.log(`[relay ${new Date().toISOString().slice(11, 19)}] ${msg}  (${clients.size} connected)`);
}

server.listen(PORT, () => log(`listening on ws://localhost:${PORT}`));

// Throughput heartbeat, every 10 s while anyone is connected.
setInterval(() => {
    if (!clients.size) return;
    log([...clients].map((c) => `#${c.id} ${c.role}: ${c.msgs} msgs`).join(', '));
}, 10000).unref();
