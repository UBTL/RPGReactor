#!/usr/bin/env node
/**
 * Bring Jolt Physics (the official WebAssembly build, npm `jolt-physics`) into the runtime.
 *
 *   npm pack jolt-physics && tar xzf jolt-physics-*.tgz
 *   node editor/build-scripts/vendor-jolt.cjs <path to the unpacked package folder>
 *
 * The package is an ES module that switches to Node's file loading when it sees
 * `process`, which NW.js has. The game loads it as a plain script instead, like
 * three.js, and hands it the .wasm bytes itself (`Module.instantiateWasm`), so:
 * the Node test becomes `false`, `import.meta.url` (only read on those paths) becomes
 * "", and `export default Jolt` becomes a global. Each change must match exactly once
 * in the source, or nothing is written: a new Jolt version is checked by hand.
 *
 * Writes runtime/libs/jolt-physics.js, runtime/libs/jolt-physics.wasm and
 * runtime/libs/jolt-physics.LICENSE.md.
 */
const fs = require('fs');
const path = require('path');

const from = process.argv[2];
if (!from) { console.error('usage: vendor-jolt.cjs <unpacked jolt-physics package folder>'); process.exit(2); }
const dist = path.join(from, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
const libs = path.resolve(__dirname, '..', '..', 'runtime', 'libs');

let source = fs.readFileSync(path.join(dist, 'jolt-physics.wasm.js'), 'utf8');
const once = (find, replace) => {
    const count = source.split(find).length - 1;
    if (count !== 1) throw new Error(`expected "${find}" once in jolt-physics.wasm.js, found ${count}`);
    source = source.replace(find, () => replace);
};
once('globalThis.process?.versions?.node&&globalThis.process?.type!="renderer"', 'false');
once('if(ba){let {createRequire:a}=await import("node:module");var ca=a(import.meta.url)}', '');
source = source.split('import.meta.url').join('""');
once('export default Jolt;', 'globalThis.Jolt=Jolt;');
if (/\bimport\.meta\b|^\s*export\s/m.test(source)) throw new Error('module syntax left in the converted file');

const header = `// Jolt Physics ${pkg.version} (npm jolt-physics, MIT, Jorrit Rouwe), the WebAssembly build,\n` +
    '// converted to a plain script by editor/build-scripts/vendor-jolt.cjs. Do not edit; run that again.\n';
fs.writeFileSync(path.join(libs, 'jolt-physics.js'), header + source);
fs.copyFileSync(path.join(dist, 'jolt-physics.wasm.wasm'), path.join(libs, 'jolt-physics.wasm'));
fs.writeFileSync(path.join(libs, 'jolt-physics.LICENSE.md'),
    `Jolt Physics ${pkg.version}: https://github.com/jrouwe/JoltPhysics and https://github.com/jrouwe/JoltPhysics.js\n\n` +
    fs.readFileSync(path.join(from, 'LICENSE'), 'utf8'));
console.log(`Jolt ${pkg.version}: wrote jolt-physics.js, jolt-physics.wasm and jolt-physics.LICENSE.md to runtime/libs`);
