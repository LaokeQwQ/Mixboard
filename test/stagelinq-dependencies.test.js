const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const stagelinq = require('stagelinq');
const Database = require('better-sqlite3');
const { DbConnection } = require('stagelinq/dist/Databases/DbConnection');
const { NetworkDevice } = require('stagelinq/dist/network/NetworkDevice');
const { EAASDiscoverer } = require('stagelinq/dist/eaas/discoverer');
const { States } = require('stagelinq/dist/services/StateMap');
const { connect: tcpConnect, getIpv4BroadcastAddress } = require('stagelinq/dist/utils/tcp');

test('loads stagelinq CJS exports without the legacy ip package', () => {
    assert.equal(typeof stagelinq.StageLinqInstance, 'function');
    const manifest = require.resolve('stagelinq/package.json');
    const { dependencies } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    assert.equal(Object.hasOwn(dependencies, 'ip'), false);
    assert.throws(() => require.resolve('ip', { paths: [path.dirname(manifest)] }), { code: 'MODULE_NOT_FOUND' });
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

test('connects and writes over TCP with upgraded ESM promise-socket from CJS', async () => {
    const received = [];
    let resolvePayload;
    const payloadPromise = new Promise(resolve => { resolvePayload = resolve; });

    const server = net.createServer(socket => {
        socket.on('data', chunk => {
            received.push(chunk);
            if (Buffer.concat(received).length >= 5) {
                resolvePayload(Buffer.concat(received).toString('utf8'));
            }
        });
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    let promiseSocket;
    try {
        promiseSocket = await tcpConnect('127.0.0.1', port);
        assert.ok(promiseSocket.socket.localPort > 0);
        await promiseSocket.write(Buffer.from('hello'));
        const payload = await payloadPromise;
        assert.equal(payload, 'hello');
    } finally {
        if (promiseSocket) {
            promiseSocket.destroy();
        }
        await new Promise(resolve => server.close(resolve));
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
