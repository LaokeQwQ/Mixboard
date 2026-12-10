const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const stagelinq = require('stagelinq');
const { NetworkDevice } = require('stagelinq/dist/network/NetworkDevice');
const { EAASDiscoverer } = require('stagelinq/dist/eaas/discoverer');
const { getIpv4BroadcastAddress } = require('stagelinq/dist/utils/tcp');

test('loads stagelinq CJS exports without the legacy ip package', () => {
    assert.equal(typeof stagelinq.StageLinqInstance, 'function');
    assert.throws(() => require.resolve('ip'), { code: 'MODULE_NOT_FOUND' });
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
