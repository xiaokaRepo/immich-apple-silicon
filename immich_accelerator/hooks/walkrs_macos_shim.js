// walkrs_macos_shim.js
//
// Runtime interposition for @immich/walkrs on macOS (immich-app/walkrs#96).
// On macOS, walkOrdered() calls opendir("/dev/fd/<n>") on every subdirectory
// below a library root, which fails with ENOTDIR (os error 20) under fdescfs.
// An external library scan then finds 0 files and marks existing assets
// offline/trashed.
//
// Preloaded via NODE_OPTIONS=--require so Immich's JS on disk stays untouched.
// Disable with IMMICH_ACCEL_WALKRS_SHIM=0 once upstream walkrs ships a fix.

'use strict';

const Module = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ENABLED =
    process.platform === 'darwin' &&
    process.env.IMMICH_ACCEL_WALKRS_SHIM !== '0';

if (ENABLED) {
    const WALKRS_BRIDGE = pathToFileURL(
        path.join(__dirname, 'walkrs_esm_bridge.mjs')
    );
    const WALKRS_REAL = 'immich-accelerator:walkrs-real';

    if (typeof Module.registerHooks === 'function') {
        Module.registerHooks({
            resolve(specifier, context, nextResolve) {
                if (specifier === WALKRS_REAL) {
                    const real = new URL(context.parentURL).searchParams.get('real');
                    return { url: real, shortCircuit: true };
                }
                if (specifier !== '@immich/walkrs') {
                    return nextResolve(specifier, context);
                }
                const resolved = nextResolve(specifier, context);
                const conditions = context.conditions || [];
                if (!conditions.includes('import')) return resolved;
                const url = new URL(WALKRS_BRIDGE);
                url.searchParams.set('real', resolved.url);
                return { url: url.href, format: 'module', shortCircuit: true };
            },
        });
        process.stderr.write(
            '[immich-accelerator] walkrs macOS walkOrdered shim active\n'
        );
    } else {
        process.stderr.write(
            '[immich-accelerator] warning: this Node has no module.registerHooks; ' +
            '@immich/walkrs walkOrdered workaround is inactive\n'
        );
    }
}
