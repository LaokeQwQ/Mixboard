const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    applyAllPatches,
    applyPatchFile,
    parsePatchFilename,
} = require('../patches/apply-patches');

function createFixtureWorkspace(version = '1.2.3') {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixboard-patch-test-'));
    const pkgDir = path.join(rootDir, 'node_modules', 'demo-pkg');
    const patchesDir = path.join(rootDir, 'patches');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.mkdirSync(patchesDir, { recursive: true });
    fs.writeFileSync(
        path.join(pkgDir, 'package.json'),
        JSON.stringify({ name: 'demo-pkg', version }, null, 2) + '\n',
        'utf8',
    );
    fs.writeFileSync(
        path.join(pkgDir, 'index.js'),
        'const a = 1;\nconst b = 2;\nmodule.exports = a + b;\n',
        'utf8',
    );
    return { rootDir, pkgDir, patchesDir };
}

test('parses unscoped and scoped patch filenames', () => {
    assert.deepEqual(parsePatchFilename('stagelinq+3.5.7.patch'), {
        pkgName: 'stagelinq',
        version: '3.5.7',
    });
    assert.deepEqual(parsePatchFilename('@scope+pkg+2.0.1.patch'), {
        pkgName: '@scope/pkg',
        version: '2.0.1',
    });
    assert.throws(() => parsePatchFilename('invalid.patch'), /Invalid patch filename/);
});

test('applies unified diff patches and remains idempotent on repeat runs', () => {
    const { rootDir, pkgDir, patchesDir } = createFixtureWorkspace('1.2.3');
    try {
        const patchPath = path.join(patchesDir, 'demo-pkg+1.2.3.patch');
        fs.writeFileSync(patchPath, [
            'diff --git a/node_modules/demo-pkg/index.js b/node_modules/demo-pkg/index.js',
            'index 1111111..2222222 100644',
            '--- a/node_modules/demo-pkg/index.js',
            '+++ b/node_modules/demo-pkg/index.js',
            '@@ -1,3 +1,4 @@',
            ' const a = 1;',
            '-const b = 2;',
            '+const b = 20;',
            '+const c = 3;',
            ' module.exports = a + b;',
            '',
        ].join('\n'), 'utf8');

        const first = applyAllPatches(rootDir, patchesDir);
        assert.equal(first.length, 1);
        assert.equal(first[0].status, 'applied');
        assert.equal(first[0].appliedCount, 1);
        assert.equal(
            fs.readFileSync(path.join(pkgDir, 'index.js'), 'utf8'),
            'const a = 1;\nconst b = 20;\nconst c = 3;\nmodule.exports = a + b;\n',
        );

        const second = applyAllPatches(rootDir, patchesDir);
        assert.equal(second[0].status, 'already-applied');
        assert.equal(second[0].alreadyCount, 1);
    } finally {
        fs.rmSync(rootDir, { recursive: true, force: true });
    }
});

test('rejects version mismatches, context mismatches, path traversal, and cross-package targets', () => {
    const { rootDir, pkgDir, patchesDir } = createFixtureWorkspace('2.0.0');
    try {
        const wrongVerPatch = path.join(patchesDir, 'demo-pkg+1.2.3.patch');
        fs.writeFileSync(wrongVerPatch, 'diff --git a/node_modules/demo-pkg/index.js b/node_modules/demo-pkg/index.js\n', 'utf8');
        assert.throws(() => applyPatchFile(rootDir, wrongVerPatch), /targets demo-pkg@1\.2\.3, but found 2\.0\.0/);

        const badContextPatch = path.join(patchesDir, 'demo-pkg+2.0.0.patch');
        fs.writeFileSync(badContextPatch, [
            'diff --git a/node_modules/demo-pkg/index.js b/node_modules/demo-pkg/index.js',
            '--- a/node_modules/demo-pkg/index.js',
            '+++ b/node_modules/demo-pkg/index.js',
            '@@ -1,2 +1,2 @@',
            '-const a = 999;',
            '+const a = 1000;',
            ' const b = 2;',
            '',
        ].join('\n'), 'utf8');
        assert.throws(() => applyPatchFile(rootDir, badContextPatch), /context mismatch/);
        assert.equal(
            fs.readFileSync(path.join(pkgDir, 'index.js'), 'utf8'),
            'const a = 1;\nconst b = 2;\nmodule.exports = a + b;\n',
        );

        const traversalPatch = path.join(patchesDir, 'demo-pkg+2.0.0.patch');
        fs.writeFileSync(traversalPatch, [
            'diff --git a/../outside.js b/../outside.js',
            '--- a/../outside.js',
            '+++ b/../outside.js',
            '@@ -1,1 +1,1 @@',
            '-x',
            '+y',
            '',
        ].join('\n'), 'utf8');
        assert.throws(() => applyPatchFile(rootDir, traversalPatch), /escapes workspace root/);

        fs.writeFileSync(path.join(rootDir, 'server.js'), 'console.log(1);\n', 'utf8');
        const outsidePkgPatch = path.join(patchesDir, 'demo-pkg+2.0.0.patch');
        fs.writeFileSync(outsidePkgPatch, [
            'diff --git a/server.js b/server.js',
            '--- a/server.js',
            '+++ b/server.js',
            '@@ -1,1 +1,1 @@',
            '-console.log(1);',
            '+console.log(2);',
            '',
        ].join('\n'), 'utf8');
        assert.throws(() => applyPatchFile(rootDir, outsidePkgPatch), /outside package 'demo-pkg'/);
    } finally {
        fs.rmSync(rootDir, { recursive: true, force: true });
    }
});

test('verifies repository stagelinq patch is already cleanly applied', () => {
    const results = applyAllPatches();
    assert.equal(results.length, 1);
    assert.equal(results[0].filename, 'stagelinq+3.5.7.patch');
    assert.equal(results[0].status, 'already-applied');
});
