const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const StagelinqManager = require('../stagelinq-manager');

test('handles and detaches stagelinq logger error events', () => {
    const manager = new StagelinqManager();
    const logger = new EventEmitter();
    const originalConsoleError = console.error;
    const originalConsoleWarn = console.warn;
    const logged = [];
    console.error = (...args) => logged.push(args.join(' '));
    console.warn = (...args) => logged.push(args.join(' '));

    try {
        manager._attachStagelinqLogger(logger);
        assert.doesNotThrow(() => logger.emit('error', new Error('protocol parse failed')));
        logger.emit('warn', 'database download failed');
        assert.equal(logger.listenerCount('error'), 1);
        assert.equal(logger.listenerCount('warn'), 1);
        assert.match(logged[0], /protocol parse failed/);
        assert.match(logged[1], /database download failed/);

        manager._detachStagelinqLogger();
        assert.equal(logger.listenerCount('error'), 0);
        assert.equal(logger.listenerCount('warn'), 0);
    } finally {
        console.error = originalConsoleError;
        console.warn = originalConsoleWarn;
    }
});

test('creates a stagelinq 3.5 logger adapter that forwards warn and error', () => {
    const manager = new StagelinqManager();
    const originalConsoleError = console.error;
    const originalConsoleWarn = console.warn;
    const logged = [];
    console.error = (...args) => logged.push(args.join(' '));
    console.warn = (...args) => logged.push(args.join(' '));

    try {
        const logger = manager._createStagelinqLogger();
        logger.trace('ignored');
        logger.debug('ignored');
        logger.info('ignored');
        logger.warn('statemap retry');
        logger.error(new Error('framing failed'));

        assert.equal(logged.length, 2);
        assert.match(logged[0], /Library warning: statemap retry/);
        assert.match(logged[1], /Library error: .*framing failed/);
    } finally {
        console.error = originalConsoleError;
        console.warn = originalConsoleWarn;
    }
});

test('applies beatMessage payloads for both (info, data) and (data) signatures', () => {
    const manager = new StagelinqManager();
    manager.state.decks[1].sampleRate = 44100;
    let updates = 0;
    manager.on('stateUpdate', () => { updates += 1; });

    manager._applyBeatMessage(
        { address: '192.168.1.10', port: 50000 },
        { decks: [{ beat: 12.5, totalBeats: 256, samples: 88200 }] },
    );

    assert.equal(manager.state.decks[1].beatPosition, 12.5);
    assert.equal(manager.state.decks[1].totalBeats, 256);
    assert.equal(manager.state.decks[1].currentPosition, 2);
    assert.equal(updates, 1);

    manager._applyBeatMessage({ decks: [{ beat: 16, totalBeats: 256, samples: 132300 }] });
    assert.equal(manager.state.decks[1].beatPosition, 16);
    assert.equal(manager.state.decks[1].currentPosition, 3);
    assert.equal(updates, 2);
});

test('stop clears cached database paths and resets connection state', async () => {
    const manager = new StagelinqManager({ demo: true });
    await manager.start();
    manager._dbPaths.set('net://dev/USB', '/tmp/m.db');
    assert.equal(manager.connected, true);

    await manager.stop();
    assert.equal(manager.connected, false);
    assert.equal(manager._dbPaths.size, 0);
    assert.equal(manager.discoveredDevices.size, 0);
    assert.equal(manager.state.device.connectionState, 'disconnected');
});
