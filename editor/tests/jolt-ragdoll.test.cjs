// Limp bodies run by Jolt Physics (runtime/reactor_jolt.js, reactorPhysics.ragdollEngine "jolt").
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..', '..');
const libs = path.join(repoRoot, 'runtime', 'libs');

require(path.join(libs, 'three.js'));
const THREE = global.THREE;
const Reactor3D = require(path.join(repoRoot, 'runtime', 'reactor_3d.js'));
const ReactorJolt = require(path.join(repoRoot, 'runtime', 'reactor_jolt.js'));

const load = () => ReactorJolt.ensureLoaded({
    script: async () => { require(path.join(libs, 'jolt-physics.js')); },
    wasm: async () => fs.readFileSync(path.join(libs, 'jolt-physics.wasm'))
});

/** The standing figure the runtime's own ragdoll test drops, facing +z. */
function figure() {
    const object = new THREE.Group();
    const joints = { Hips: [0, 1.5, 0], Spine: [0, 1.9, 0], Chest: [0, 2.2, 0], Neck: [0, 2.6, 0], Head: [0, 2.75, 0],
        LeftUpperArm: [0.35, 2.45, 0], LeftLowerArm: [0.45, 1.95, 0], LeftHand: [0.5, 1.5, 0],
        RightUpperArm: [-0.35, 2.45, 0], RightLowerArm: [-0.45, 1.95, 0], RightHand: [-0.5, 1.5, 0],
        LeftUpperLeg: [0.18, 1.45, 0], LeftLowerLeg: [0.18, 0.8, 0], LeftFoot: [0.18, 0.12, 0],
        RightUpperLeg: [-0.18, 1.45, 0], RightLowerLeg: [-0.18, 0.8, 0], RightFoot: [-0.18, 0.12, 0] };
    const meshes = [];
    for (const [name, at] of Object.entries(joints)) {
        const node = new THREE.Object3D();
        node.position.set(...at);
        object.add(node);
        meshes.push({ mesh: node, parts: [{ name }] });
    }
    return { object, binding: { meshes } };
}

/** A fall's lean and flings are random: each test draws them from its own seed, so it runs the same every time. */
function seeded(seed) {
    return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}

/**
 * Wants Jolt (a stand-in for ReactorPhysics with ragdollEngine "jolt"), runs `frames` frames, gives the doll.
 * `each(doll, frame)` looks at it every frame.
 */
function drop(character, frames, ground = () => 0, holder = figure(), seed = 1, each = null) {
    const random = Math.random;
    Math.random = seeded(seed);
    global.ReactorPhysics = { settings: () => ({ ragdoll: true, ragdollEngine: 'jolt' }), gravityPerFrame: () => 9.8 / 0.6 / 3600 };
    global.$dataMap = {};
    const groundHeightAt = Reactor3D.groundHeightAt;
    Reactor3D.groundHeightAt = (map, x, z) => ground(x, z);
    try {
        for (let frame = 0; frame < frames; frame++) {
            global.Graphics = { frameCount: frame };
            Reactor3D.stepRagdoll(holder, character);
            if (each) each(holder.ragdoll, frame);
        }
    } finally {
        Math.random = random;
        Reactor3D.groundHeightAt = groundHeightAt;
        delete global.Graphics; delete global.ReactorPhysics; delete global.$dataMap;
    }
    return holder.ragdoll;
}

test('the vendored Jolt is the plain-script build the game loads, with its licence', () => {
    const source = fs.readFileSync(path.join(libs, 'jolt-physics.js'), 'utf8');
    assert.doesNotMatch(source, /\bimport\.meta\b/, 'no module syntax: NW.js loads it with a script tag');
    assert.match(source, /globalThis\.Jolt=Jolt;\s*$/);
    assert.ok(fs.statSync(path.join(libs, 'jolt-physics.wasm')).size > 1e6);
    assert.match(fs.readFileSync(path.join(libs, 'jolt-physics.LICENSE.md'), 'utf8'), /MIT License/);
});

test('Jolt lays a standing figure down on the ground, whole, and puts it to sleep', async () => {
    assert.equal(await load(), true);
    for (const seed of [1, 2, 3, 4]) {
        const doll = drop({ _reactorRagdoll: { vx: 0.02, vz: 0, vy: -0.3 } }, 600, () => 0, figure(), seed);
        assert.ok(!doll.rigid, 'a full rig goes limp');
        assert.ok(doll.joltDone, `Jolt ran it to rest (seed ${seed})`);
        const ys = doll.points.map(point => point.p.y);
        assert.ok(ys.every(Number.isFinite), 'no point lost to NaN');
        // On its back or front, or on its side: then the upper shoulder is a shoulder's width (0.7) up.
        assert.ok(Math.max(...ys) < 0.85, `lying down (highest point ${Math.max(...ys).toFixed(2)})`);
        assert.ok(Math.min(...ys) > -0.05, `nothing through the ground (lowest ${Math.min(...ys).toFixed(2)})`);
        assert.equal(doll.asleep, true, 'and at rest');
        assert.equal(ReactorJolt.world().dolls.size, 0, 'its bodies left the world');
        for (const [a, b, length] of doll.constraints.slice(0, 16)) {
            const now = doll.points[a].p.distanceTo(doll.points[b].p);
            assert.ok(Math.abs(now - length) < 0.08, `the bones keep their lengths (${length.toFixed(2)} → ${now.toFixed(2)})`);
        }
    }
});

test('knees bend backward and elbows forward, never the other way', async () => {
    assert.equal(await load(), true);
    // Thrown hard backward and forward, so the limbs are flung both ways.
    for (const vz of [-0.12, 0.12]) {
        const holder = figure();
        // Once the landing's blow has passed (a second), each hinge's bend stays inside its limits
        // (Jolt's own angle). The blow itself may force one past them for a few frames, as flesh gives.
        let worst = 0, frames = 0;
        const doll = drop({ _reactorRagdoll: { vx: 0, vz, vy: -0.4 } }, 600, () => 0, holder, vz > 0 ? 5 : 6, (doll, frame) => {
            if (!doll.jolt) return;
            frames++;
            if (frame < 60) return;
            for (const hinge of ReactorJolt.hingeAngles(doll)) worst = Math.max(worst, hinge.min - hinge.angle, hinge.angle - hinge.max);
        });
        assert.ok(doll.joltDone && frames > 30, 'Jolt ran it');
        assert.ok(worst < 8 * Math.PI / 180, `no knee or elbow past its limits (worst by ${(worst * 180 / Math.PI).toFixed(1)}°)`);
        // And the limits are the right way round: the knee sticks out to the body's front. (The hip twists
        // little, so the hips' front is the thigh's; a shoulder twists too far for the same check on an elbow.)
        const at = name => doll.points[doll.drive.find(bone => bone.name === name).from].p;
        const hipsAcross = at('LeftUpperLeg').clone().sub(at('RightUpperLeg'));
        const spine = at('Chest').clone().sub(at('Hips'));
        const front = new THREE.Vector3().crossVectors(hipsAcross, spine).normalize();
        for (const side of ['Left', 'Right']) {
            const knee = at(side + 'LowerLeg'), hip = at(side + 'UpperLeg'), foot = at(side + 'Foot');
            const kneeOut = knee.clone().sub(hip.clone().add(foot).multiplyScalar(0.5));
            assert.ok(kneeOut.dot(front) > -0.08, `${side} knee does not bend forward (thrown ${vz > 0 ? 'forward' : 'back'}: ${kneeOut.dot(front).toFixed(2)})`);
        }
    }
});

test('a body thrown at a wall stops at its foot instead of going through or over it', async () => {
    assert.equal(await load(), true);
    // A wall two tiles high, a tile ahead of the figure (which faces +z).
    const wall = (x, z) => (z >= 1 && z < 2 ? 2 : 0);
    const doll = drop({ _reactorRagdoll: { vx: 0, vz: 0.15, vy: -0.1, combat: false } }, 600, wall);
    assert.ok(doll.joltDone, 'Jolt ran it');
    const zs = doll.points.map(point => point.p.z);
    assert.ok(Math.max(...zs) < 1.05, `nothing past the wall's face (furthest ${Math.max(...zs).toFixed(2)})`);
});

test('a body Jolt cannot have yet (still loading) falls with the runtime\'s own ragdoll', () => {
    const loaded = ReactorJolt.Jolt;
    ReactorJolt.Jolt = null;
    const loading = ReactorJolt._loading;
    ReactorJolt._loading = Promise.resolve(false);
    try {
        const doll = drop({ _reactorRagdoll: { vx: 0.02, vz: 0, vy: -0.3 } }, 300);
        assert.ok(!doll.rigid && !doll.jolt && !doll.joltDone, 'the runtime ran it');
        assert.ok(Math.max(...doll.points.map(point => point.p.y)) < 0.6, 'and it lies down');
    } finally {
        ReactorJolt.Jolt = loaded;
        ReactorJolt._loading = loading;
    }
});
