// ESM bridge for @immich/walkrs on macOS.
//
// @immich/walkrs <= 0.0.18 implements walkOrdered() by opening each
// subdirectory and listing `/dev/fd/<n>`. That works on Linux procfs, but on
// macOS fdescfs opendir("/dev/fd/<n>") fails with ENOTDIR (os error 20) for
// every directory below the scan root (immich-app/walkrs#96).
//
// Re-export Matcher and walk() untouched, and rebuild walkOrdered() on top of
// walk() + ascending UTF-8 path order + fs.stat().mtime.valueOf().
import fs from 'node:fs/promises';
import * as real from 'immich-accelerator:walkrs-real';

export { Matcher, walk } from 'immich-accelerator:walkrs-real';

const BATCH_SIZE = 1000;
const UTF16_SURROGATE_OR_ABOVE = /[\uD800-\uFFFF]/;

// Matches Immich's server/src/utils/ordered.ts compareUtf8 so diffLibrary()'s
// requireAscending() check accepts the exact same ordering as walkOrdered().
function compareUtf8(a, b) {
    if (a === b) return 0;
    if (!UTF16_SURROGATE_OR_ABOVE.test(a) || !UTF16_SURROGATE_OR_ABOVE.test(b)) {
        return a < b ? -1 : 1;
    }
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const ca = a.codePointAt(i);
        const cb = b.codePointAt(i);
        if (ca !== cb) return ca - cb;
    }
    return a.length - b.length;
}

export async function* walkOrdered(options) {
    if (process.platform !== 'darwin' || !options?.paths?.length) {
        yield* real.walkOrdered(options);
        return;
    }

    const seen = new Set();
    const collectedErrors = [];
    for await (const { files = [], errors = [] } of real.walk(options)) {
        for (const err of errors) collectedErrors.push(err);
        for (const file of files) seen.add(file);
    }

    if (seen.size === 0) {
        if (collectedErrors.length > 0) {
            yield { files: [], modified: [], errors: collectedErrors };
        }
        return;
    }

    const sorted = Array.from(seen).sort(compareUtf8);
    let firstBatch = true;
    for (let i = 0; i < sorted.length; i += BATCH_SIZE) {
        const slice = sorted.slice(i, i + BATCH_SIZE);
        const stats = await Promise.all(
            slice.map(async (file) => {
                try {
                    const st = await fs.stat(file);
                    return { file, mtime: st.mtime.valueOf() };
                } catch {
                    return null;
                }
            })
        );
        const files = [];
        const modified = [];
        for (const item of stats) {
            if (item) {
                files.push(item.file);
                modified.push(item.mtime);
            }
        }
        if (files.length > 0 || (firstBatch && collectedErrors.length > 0)) {
            yield {
                files,
                modified,
                errors: firstBatch ? collectedErrors : [],
            };
            firstBatch = false;
        }
    }
}
