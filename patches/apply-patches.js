#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parse a `<package>+<version>.patch` or `@scope+pkg+<version>.patch` filename.
 */
function parsePatchFilename(filename) {
    if (!filename.endsWith('.patch')) return null;
    const stem = filename.slice(0, -'.patch'.length);
    const sepIndex = stem.lastIndexOf('+');
    if (sepIndex <= 0 || sepIndex === stem.length - 1) {
        throw new Error(`Invalid patch filename '${filename}': expected '<package>+<version>.patch'`);
    }
    const pkgName = stem.slice(0, sepIndex).replace(/\+/g, '/');
    const version = stem.slice(sepIndex + 1);
    return { pkgName, version };
}

/**
 * Parse a unified diff into per-file hunk lists.
 */
function parseUnifiedDiff(patchText) {
    const lines = patchText.replace(/\r\n/g, '\n').split('\n');
    const files = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        if (!line.startsWith('diff --git ')) {
            i += 1;
            continue;
        }
        i += 1;

        let oldPath = null;
        let newPath = null;
        while (i < lines.length && !lines[i].startsWith('@@ ') && !lines[i].startsWith('diff --git ')) {
            if (lines[i].startsWith('--- ')) {
                oldPath = lines[i].slice(4).split('\t')[0];
            } else if (lines[i].startsWith('+++ ')) {
                newPath = lines[i].slice(4).split('\t')[0];
            }
            i += 1;
        }

        if (!oldPath || !newPath) {
            throw new Error(`Malformed diff header near line ${i + 1}`);
        }

        const relPath = (newPath !== '/dev/null' ? newPath : oldPath).replace(/^[ab]\//, '');
        const hunks = [];

        while (i < lines.length && lines[i].startsWith('@@ ')) {
            const match = HUNK_HEADER_RE.exec(lines[i]);
            if (!match) {
                throw new Error(`Invalid hunk header in ${relPath}: ${lines[i]}`);
            }
            const oldStart = Number(match[1]);
            const oldCount = match[2] === undefined ? 1 : Number(match[2]);
            const newStart = Number(match[3]);
            const newCount = match[4] === undefined ? 1 : Number(match[4]);
            i += 1;

            const hunkLines = [];
            let seenOld = 0;
            let seenNew = 0;

            while (i < lines.length && (seenOld < oldCount || seenNew < newCount)) {
                const raw = lines[i];
                if (raw === '\\ No newline at end of file') {
                    i += 1;
                    continue;
                }
                const prefix = raw[0];
                if (prefix !== ' ' && prefix !== '-' && prefix !== '+') {
                    throw new Error(`Unexpected hunk line in ${relPath}: ${JSON.stringify(raw)}`);
                }
                hunkLines.push({ type: prefix, text: raw.slice(1) });
                if (prefix === ' ' || prefix === '-') seenOld += 1;
                if (prefix === ' ' || prefix === '+') seenNew += 1;
                i += 1;
            }

            if (seenOld !== oldCount || seenNew !== newCount) {
                throw new Error(
                    `Hunk line count mismatch in ${relPath}: expected -${oldCount}/+${newCount}, got -${seenOld}/+${seenNew}`
                );
            }

            if (i < lines.length && lines[i] === '\\ No newline at end of file') {
                i += 1;
            }

            hunks.push({ oldStart, oldCount, newStart, newCount, lines: hunkLines });
        }

        files.push({ relPath, oldPath, newPath, hunks });
    }

    return files;
}

function splitFileLines(content) {
    const hasTrailingNewline = content.endsWith('\n');
    const normalized = content.replace(/\r\n/g, '\n');
    const body = hasTrailingNewline ? normalized.slice(0, -1) : normalized;
    const lines = body.length === 0 && !hasTrailingNewline ? [] : body.split('\n');
    return { lines, hasTrailingNewline };
}

function joinFileLines(lines, hasTrailingNewline) {
    if (lines.length === 0) return '';
    return lines.join('\n') + (hasTrailingNewline ? '\n' : '');
}

function resolveHunkStart(hunk, reverse) {
    const start = reverse ? hunk.newStart : hunk.oldStart;
    const count = reverse ? hunk.newCount : hunk.oldCount;
    if (count === 0) {
        return Math.max(0, start);
    }
    return Math.max(0, start - 1);
}

function tryApplyHunks(sourceLines, hunks, reverse) {
    const out = [];
    let cursor = 0;

    for (const hunk of hunks) {
        const expectedStart = resolveHunkStart(hunk, reverse);
        const expected = [];
        const replacement = [];

        for (const entry of hunk.lines) {
            if (entry.type === ' ') {
                expected.push(entry.text);
                replacement.push(entry.text);
            } else if ((!reverse && entry.type === '-') || (reverse && entry.type === '+')) {
                expected.push(entry.text);
            } else {
                replacement.push(entry.text);
            }
        }

        if (expectedStart < cursor || expectedStart + expected.length > sourceLines.length) {
            return null;
        }

        for (let k = 0; k < expected.length; k += 1) {
            if (sourceLines[expectedStart + k] !== expected[k]) {
                return null;
            }
        }

        for (let pos = cursor; pos < expectedStart; pos += 1) {
            out.push(sourceLines[pos]);
        }
        for (const line of replacement) {
            out.push(line);
        }
        cursor = expectedStart + expected.length;
    }

    for (let pos = cursor; pos < sourceLines.length; pos += 1) {
        out.push(sourceLines[pos]);
    }

    return out;
}

function applyFilePatch(rootDir, filePatch, pkgName, pkgDir) {
    const targetPath = path.resolve(rootDir, filePatch.relPath);
    const relativeToRoot = path.relative(rootDir, targetPath);
    if (
        !relativeToRoot ||
        relativeToRoot === '..' ||
        relativeToRoot.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeToRoot)
    ) {
        throw new Error(`Patch path escapes workspace root: ${filePatch.relPath}`);
    }

    const relativeToPkg = path.relative(pkgDir, targetPath);
    if (
        !relativeToPkg ||
        relativeToPkg === '..' ||
        relativeToPkg.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeToPkg)
    ) {
        throw new Error(`Patch target '${filePatch.relPath}' is outside package '${pkgName}'`);
    }

    if (!fs.existsSync(targetPath)) {
        throw new Error(`Patch target file not found: ${filePatch.relPath}`);
    }

    const original = fs.readFileSync(targetPath, 'utf8');
    const { lines, hasTrailingNewline } = splitFileLines(original);

    const applied = tryApplyHunks(lines, filePatch.hunks, false);
    if (applied !== null) {
        fs.writeFileSync(targetPath, joinFileLines(applied, hasTrailingNewline), 'utf8');
        return 'applied';
    }

    const alreadyApplied = tryApplyHunks(lines, filePatch.hunks, true);
    if (alreadyApplied !== null) {
        return 'already-applied';
    }

    throw new Error(`Failed to apply patch to ${filePatch.relPath}: context mismatch`);
}

/**
 * Validate package version and idempotently apply a single `.patch` file.
 */
function applyPatchFile(rootDir, patchPath) {
    const filename = path.basename(patchPath);
    const parsedName = parsePatchFilename(filename);
    if (!parsedName) return { filename, status: 'ignored', files: 0 };

    const pkgDir = path.resolve(rootDir, 'node_modules', ...parsedName.pkgName.split('/'));
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
        throw new Error(`Package '${parsedName.pkgName}' is not installed (expected ${pkgJsonPath})`);
    }

    const installedPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    if (installedPkg.version !== parsedName.version) {
        throw new Error(
            `Patch '${filename}' targets ${parsedName.pkgName}@${parsedName.version}, but found ${installedPkg.version}`
        );
    }

    const patchText = fs.readFileSync(patchPath, 'utf8');
    const filePatches = parseUnifiedDiff(patchText);
    if (filePatches.length === 0) {
        throw new Error(`Patch '${filename}' contains no file diffs`);
    }

    let appliedCount = 0;
    let alreadyCount = 0;
    for (const filePatch of filePatches) {
        const result = applyFilePatch(rootDir, filePatch, parsedName.pkgName, pkgDir);
        if (result === 'applied') appliedCount += 1;
        else alreadyCount += 1;
    }

    const status = appliedCount > 0 ? 'applied' : 'already-applied';
    return { filename, pkgName: parsedName.pkgName, version: parsedName.version, status, appliedCount, alreadyCount };
}

/**
 * Discover and apply all `.patch` files under `patchesDir`.
 */
function applyAllPatches(rootDir = path.resolve(__dirname, '..'), patchesDir = path.join(rootDir, 'patches')) {
    if (!fs.existsSync(patchesDir)) return [];
    const entries = fs.readdirSync(patchesDir)
        .filter((name) => name.endsWith('.patch'))
        .sort();

    return entries.map((name) => applyPatchFile(rootDir, path.join(patchesDir, name)));
}

if (require.main === module) {
    try {
        const results = applyAllPatches();
        for (const r of results) {
            if (r.status === 'applied') {
                console.log(`[apply-patches] Applied ${r.filename} (${r.appliedCount} updated, ${r.alreadyCount} already applied)`);
            } else if (r.status === 'already-applied') {
                console.log(`[apply-patches] Verified ${r.filename} (already applied)`);
            }
        }
    } catch (err) {
        console.error(`[apply-patches] Error: ${err instanceof Error ? err.message : err}`);
        process.exit(1);
    }
}

module.exports = {
    applyAllPatches,
    applyPatchFile,
    parsePatchFilename,
    parseUnifiedDiff,
};
