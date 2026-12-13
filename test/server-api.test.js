const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');

const { createApp } = require('../server');

test('validates artwork deck parameter and missing JSON request bodies without crashing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixboard-server-'));
    const runtime = createApp({ dataDir: tmpDir, demo: true });

    await new Promise((resolve) => runtime.server.listen(0, '127.0.0.1', resolve));
    const { port } = runtime.server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        await runtime.manager.start();

        for (const badDeck of ['abc', '1abc', '0', '5']) {
            const res = await fetch(`${baseUrl}/api/artwork/${badDeck}`);
            assert.equal(res.status, 400);
            assert.deepEqual(await res.json(), { error: 'Invalid deck' });
        }

        const missingIpRes = await fetch(`${baseUrl}/api/connect`, { method: 'POST' });
        assert.equal(missingIpRes.status, 400);
        assert.deepEqual(await missingIpRes.json(), { ok: false, error: '缺少 IP 地址' });

        const badModeRes = await fetch(`${baseUrl}/api/mode`, { method: 'POST' });
        assert.equal(badModeRes.status, 400);
        assert.deepEqual(await badModeRes.json(), { ok: false, error: '无效的运行模式' });

        const badDeleteRes = await fetch(`${baseUrl}/api/history`, { method: 'DELETE' });
        assert.equal(badDeleteRes.status, 400);

        const stateRes = await fetch(`${baseUrl}/api/state`);
        assert.equal(stateRes.status, 200);
        const state = await stateRes.json();
        assert.equal(state.device.connectionState, 'connected');
        assert.equal(state.decks[1].trackName, 'Strobe');

        const wsFirstMsg = await new Promise((resolve, reject) => {
            const client = new WebSocket(`ws://127.0.0.1:${port}`);
            client.once('message', (data) => {
                client.close();
                resolve(JSON.parse(data.toString('utf8')));
            });
            client.once('error', reject);
        });
        assert.equal(wsFirstMsg.type, 'state');
        assert.equal(wsFirstMsg.data.device.name, 'Denon Prime 4 (Demo)');
    } finally {
        await runtime.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
