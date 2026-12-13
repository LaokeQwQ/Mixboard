const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const express = require('express');
const proxyAddr = require('proxy-addr');
const { WebSocket, WebSocketServer } = require('ws');
const stagelinq = require('stagelinq');
const Database = require('better-sqlite3');
const { DbConnection } = require('stagelinq/dist/Databases/DbConnection');
const { NetworkDevice } = require('stagelinq/dist/network/NetworkDevice');
const { EAASDiscoverer } = require('stagelinq/dist/eaas/discoverer');
const { States } = require('stagelinq/dist/services/StateMap');
const { connect: tcpConnect, getIpv4BroadcastAddress } = require('stagelinq/dist/utils/tcp');

test('loads stagelinq CJS exports without legacy ip, console-stamp, or deprecated prebuild-install', () => {
    assert.equal(typeof stagelinq.StageLinqInstance, 'function');
    assert.throws(() => require.resolve('ip'), { code: 'MODULE_NOT_FOUND' });
    assert.throws(() => require.resolve('console-stamp'), { code: 'MODULE_NOT_FOUND' });
    assert.throws(() => require.resolve('prebuild-install'), { code: 'MODULE_NOT_FOUND' });

    const b3mcPkg = require('better-sqlite3-multiple-ciphers/package.json');
    const ipaddrPkg = require('ipaddr.js/package.json');
    const routerPkg = require('router/package.json');
    assert.ok(Number(b3mcPkg.version.split('.')[0]) >= 13);
    assert.ok(Number(ipaddrPkg.version.split('.')[0]) >= 2);
    assert.equal(routerPkg.version.startsWith('2.3.'), true);

    const stagelinqDist = path.dirname(require.resolve('stagelinq'));
    const walkJs = (dir) => {
        const files = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) files.push(...walkJs(full));
            else if (entry.name.endsWith('.js')) files.push(full);
        }
        return files;
    };
    for (const file of walkJs(stagelinqDist)) {
        const content = fs.readFileSync(file, 'utf8');
        assert.doesNotMatch(content, /require\(["'](?:ip|console-stamp)["']\)/, `Unexpected legacy require in ${file}`);
    }
});

test('computes IPv4 broadcast addresses accurately and validates octets', () => {
    assert.equal(getIpv4BroadcastAddress('192.168.1.42', '255.255.255.0'), '192.168.1.255');
    assert.equal(getIpv4BroadcastAddress('10.20.30.40', '255.255.0.0'), '10.20.255.255');
    assert.equal(getIpv4BroadcastAddress('192.168.1.1', '255.255.255.252'), '192.168.1.3');

    assert.throws(() => getIpv4BroadcastAddress('192.168..1', '255.255.255.0'), /Invalid IPv4 address/);
    assert.throws(() => getIpv4BroadcastAddress('999.0.0.1', '255.255.255.0'), /Invalid IPv4 address/);
    assert.throws(() => getIpv4BroadcastAddress('192.168.1.1', '255.255.255'), /Invalid IPv4 netmask/);

    const discoverer = new EAASDiscoverer();
    const targets = discoverer.getBroadcastTargets();
    assert.ok(Array.isArray(targets));
});

test('detects album art file types with upgraded ESM file-type from CJS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixboard-art-'));
    try {
        const pngHeader = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const jpegHeader = Buffer.from([
            0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
        ]);

        const device = new NetworkDevice({ address: '127.0.0.1', port: 50000, source: 'test' });
        device.connectedSources.USB = {
            db: null,
            albumArt: { path: tmpDir, extensions: {} },
        };
        device.querySource = () => [
            { id: 1, albumArt: pngHeader },
            { id: 2, albumArt: jpegHeader },
            { id: 3, albumArt: Buffer.from('plain-bytes') },
        ];

        await device.dumpAlbumArt('USB');

        assert.equal(fs.existsSync(path.join(tmpDir, '1.png')), true);
        assert.equal(fs.existsSync(path.join(tmpDir, '2.jpg')), true);
        assert.equal(fs.existsSync(path.join(tmpDir, '3')), true);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('exposes valid patched StateMap subscriptions and forwards DB and beat events', () => {
    assert.ok(States.length > 0);
    assert.equal(States.every(state => typeof state === 'string' && state.length > 0), true);
    assert.ok(States.includes('/GUI/Decks/Deck/'));
    assert.ok(States.includes('/Client/Librarian/'));
    assert.ok(States.includes('/Engine/Deck1/Pad/'));

    const instance = new stagelinq.StageLinqInstance();
    try {
        const events = [];
        instance.on('dbDownloaded', (sourceId, dbPath) => events.push(['dbDownloaded', sourceId, dbPath]));
        instance.on('dbProgress', (...args) => events.push(['dbProgress', ...args]));
        instance.on('beatMessage', (info, data) => events.push(['beatMessage', info, data]));

        instance.devices.databases.emit('dbDownloaded', 'net://dev/USB', '/tmp/m.db');
        instance.devices.databases.emit('dbProgress', 'net://dev/USB', 100, 50, 50);
        instance.devices.emit('beatMessage', { address: '127.0.0.1' }, { decks: [{ beat: 1 }] });

        assert.deepEqual(events, [
            ['dbDownloaded', 'net://dev/USB', '/tmp/m.db'],
            ['dbProgress', 'net://dev/USB', 100, 50, 50],
            ['beatMessage', { address: '127.0.0.1' }, { decks: [{ beat: 1 }] }],
        ]);
    } finally {
        instance.devices.disconnectAll();
    }
});

test('opens SQLite databases with both better-sqlite3 and stagelinq DbConnection', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixboard-sqlite-'));
    const dbPath = path.join(tmpDir, 'test.db');
    try {
        const writer = new Database(dbPath);
        writer.exec('CREATE TABLE Track (path TEXT, title TEXT)');
        writer.prepare('INSERT INTO Track VALUES (?, ?)').run('/music/a.flac', 'Track A');
        writer.close();

        const reader = new Database(dbPath, { readonly: true });
        assert.equal(reader.prepare('SELECT title FROM Track WHERE path = ?').get('/music/a.flac').title, 'Track A');
        reader.close();

        const conn = new DbConnection(dbPath);
        assert.equal(conn.getTrackInfo('/music/a.flac').title, 'Track A');
        conn.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('connects and exchanges TCP bytes using upgraded ESM promise-socket 8', async () => {
    const server = net.createServer((socket) => {
        socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])));
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    let conn;
    try {
        conn = await tcpConnect('127.0.0.1', port);
        assert.ok(conn.socket.localPort > 0);
        const replyPromise = new Promise((resolve) => {
            conn.socket.once('data', (buf) => resolve(buf.toString('utf8')));
        });
        await conn.write(Buffer.from('stagelinq-ping'));
        const reply = await replyPromise;
        assert.equal(reply, 'echo:stagelinq-ping');
    } finally {
        if (conn) conn.destroy();
        await new Promise((resolve) => server.close(resolve));
    }
});

test('handles proxy-addr with upgraded ipaddr.js 2.x and serves Express 5 + WebSocket traffic', async () => {
    const trustLocal = proxyAddr.compile(['loopback', 'uniquelocal', '192.168.10.0/255.255.255.0']);
    assert.equal(trustLocal('127.0.0.1', 0), true);
    assert.equal(trustLocal('::ffff:127.0.0.1', 0), true);
    assert.equal(trustLocal('192.168.10.42', 0), true);
    assert.equal(trustLocal('8.8.8.8', 0), false);

    const app = express();
    app.set('trust proxy', ['loopback', 'uniquelocal']);
    app.use(express.json());
    app.post('/echo/:deck', (req, res) => {
        res.json({ deck: req.params.deck, ip: req.ip, body: req.body });
    });

    const server = http.createServer(app);
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws) => {
        ws.send(JSON.stringify({ type: 'hello', ok: true }));
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
        const httpRes = await fetch(`http://127.0.0.1:${port}/echo/2`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-forwarded-for': '203.0.113.9, 10.0.0.5',
            },
            body: JSON.stringify({ bpm: 128 }),
        });
        assert.equal(httpRes.status, 200);
        const json = await httpRes.json();
        assert.deepEqual(json, { deck: '2', ip: '203.0.113.9', body: { bpm: 128 } });

        const wsMsg = await new Promise((resolve, reject) => {
            const client = new WebSocket(`ws://127.0.0.1:${port}`);
            client.once('message', (data) => {
                client.close();
                resolve(JSON.parse(data.toString('utf8')));
            });
            client.once('error', reject);
        });
        assert.deepEqual(wsMsg, { type: 'hello', ok: true });
    } finally {
        await new Promise((resolve) => wss.close(resolve));
        await new Promise((resolve) => server.close(resolve));
    }
});

test('adds SQLite album art source with upgraded better-sqlite3-multiple-ciphers and file-type', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixboard-source-'));
    const dbPath = path.join(tmpDir, 'm.db');
    try {
        const pngHeader = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const writer = new Database(dbPath);
        writer.exec('CREATE TABLE AlbumArt (id INTEGER PRIMARY KEY, albumArt BLOB)');
        writer.prepare('INSERT INTO AlbumArt (id, albumArt) VALUES (?, ?)').run(7, pngHeader);
        writer.close();

        const device = new NetworkDevice({ address: '127.0.0.1', port: 50000, source: 'test' });
        await device.addSource('USB', dbPath, tmpDir);
        try {
            assert.equal(device.connectedSources.USB.albumArt.extensions[7], 'png');
        } finally {
            device.connectedSources.USB.db.close();
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
