const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const WebSocket = require('ws');

async function startTestServer(t, app) {
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.close(); });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return { server, baseUrl: `http://127.0.0.1:${address.port}`, port: address.port };
}

test('Express parses JSON and route parameters with the upgraded HTTP dependencies', async t => {
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(express.json());
    app.post('/decks/:id', (req, res) => {
        res.cookie('deck', req.params.id, { httpOnly: true });
        res.json({ deck: req.params.id, mode: req.body.mode, ip: req.ip });
    });

    const { baseUrl } = await startTestServer(t, app);
    const response = await fetch(`${baseUrl}/decks/2`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Forwarded-For': '192.0.2.1',
        },
        body: JSON.stringify({ mode: 'demo' }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('set-cookie'), 'deck=2; Path=/; HttpOnly');
    assert.deepEqual(await response.json(), { deck: '2', mode: 'demo', ip: '192.0.2.1' });
});

test('Express serves static assets, ETags, ranges, headers, and 404s cleanly', async t => {
    const app = express();
    app.use(express.static(path.join(__dirname, '..', 'public')));
    app.get('/export', (req, res) => {
        res.vary('Origin');
        res.attachment('setlist.json');
        res.json({ ok: true });
    });

    const { baseUrl } = await startTestServer(t, app);

    const staticRes = await fetch(`${baseUrl}/index.html`);
    assert.equal(staticRes.status, 200);
    const etag = staticRes.headers.get('etag');
    assert.ok(etag);
    const body = await staticRes.text();
    assert.ok(body.includes('<title>'));

    const freshStatus = await new Promise((resolve, reject) => {
        const req = http.get(`${baseUrl}/index.html`, {
            headers: { 'If-None-Match': etag },
        }, res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
    });
    assert.equal(freshStatus, 304);

    const rangeRes = await fetch(`${baseUrl}/index.html`, {
        headers: { Range: 'bytes=0-14' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal((await rangeRes.text()).length, 15);

    const exportRes = await fetch(`${baseUrl}/export`);
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.headers.get('vary'), 'Origin');
    assert.equal(exportRes.headers.get('content-disposition'), 'attachment; filename=setlist.json');

    const notFoundRes = await fetch(`${baseUrl}/missing%20route`);
    assert.equal(notFoundRes.status, 404);
});

test('WebSocketServer exchanges JSON payloads without optional native addons', async t => {
    const app = express();
    const { server, port } = await startTestServer(t, app);
    const wss = new WebSocket.WebSocketServer({ server });
    t.after(() => { wss.close(); });

    wss.on('connection', ws => {
        ws.on('message', payload => {
            ws.send(JSON.stringify({ echo: JSON.parse(payload.toString()) }));
        });
    });

    const reply = await new Promise((resolve, reject) => {
        const client = new WebSocket(`ws://127.0.0.1:${port}`);
        client.on('open', () => {
            client.send(JSON.stringify({ type: 'ping' }));
        });
        client.on('message', data => {
            client.close();
            resolve(JSON.parse(data.toString()));
        });
        client.on('error', reject);
    });

    assert.deepEqual(reply, { echo: { type: 'ping' } });
});

test('patch-package transitive CJS and ESM dependencies load cleanly under Node >=22.12', () => {
    const ciInfo = require('ci-info');
    const fsExtra = require('fs-extra');
    const klawSync = require('klaw-sync');
    const crossSpawn = require('cross-spawn');
    const which = require('which');
    const open = require('open');
    const slash = require('slash');

    assert.equal(typeof ciInfo.isCI, 'boolean');
    assert.equal(typeof fsExtra.pathExists, 'function');
    assert.equal(typeof klawSync, 'function');
    assert.equal(typeof crossSpawn.sync, 'function');
    assert.equal(typeof which.sync, 'function');
    assert.equal(typeof open.default, 'function');
    assert.equal(slash('a\\b\\c'), 'a/b/c');

    const resolvedNode = which.sync(process.execPath);
    assert.ok(resolvedNode);
});
