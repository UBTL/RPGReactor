//=============================================================================
// reactor_jolt.js - RPG Reactor: Jolt Physics for limp bodies (experimental)
//=============================================================================
//
// A project may hand its limp bodies (a fatal fall, a body knocked down in a
// battle on the map) to Jolt Physics instead of the runtime's own point
// ragdoll: System.json `reactorPhysics.ragdollEngine` = "jolt" (a map may set
// its own in `MapNNN.r3d.json` › `physics`). Each bone becomes a rigid body:
// capsules for the limbs, the neck and the head, boxes for the hips, spine and
// chest. Knees and elbows are hinges that bend one way; the other joints turn
// within a cone and twist a little. The ground is a height field read from the
// map around the body, so walls and steps stand as they do for walkers.
//
// Jolt only moves the body. It writes the same joint points the runtime's own
// ragdoll keeps (`doll.points`), and Reactor3D.poseRagdoll turns the bones to
// follow them as before, so posing, the downed pose and everything that reads
// a doll work either way.
//
// The library (runtime/libs/jolt-physics.js and .wasm, about 3 MB) loads on
// demand, when a 3D map loads in a project that asked for it. A body that goes
// limp before it has loaded, or that Jolt cannot build, uses the runtime's own
// ragdoll.
//
// Units are tiles and seconds: gravity is ReactorPhysics' (tiles a frame,
// squared, times 3600), one Jolt step a game frame.
//=============================================================================

(function(root) {
    "use strict";

    const ReactorJolt = root.ReactorJolt = {};

    ReactorJolt.LIB_URL = "js/libs/jolt-physics.js";
    ReactorJolt.WASM_URL = "js/libs/jolt-physics.wasm";
    /** Seconds a step: the game runs its world once a frame. */
    ReactorJolt.STEP = 1 / 60;
    /** Collision steps a frame, and the solver's passes for a limp body's parts (Jolt's defaults: 1, 10 and 2). */
    ReactorJolt.SUBSTEPS = 1;
    ReactorJolt.VELOCITY_STEPS = 10;
    ReactorJolt.POSITION_STEPS = 2;
    /** Height samples a tile, and how many tiles out from the body the ground is read. */
    ReactorJolt.GROUND_SAMPLES_PER_TILE = 4;
    ReactorJolt.GROUND_REACH = 6;
    /** A body this far from the middle of its ground reads the ground again around where it is. */
    ReactorJolt.GROUND_RECENTER = 3.5;
    /** Frames a body may go unstepped (its model gone, the map left) before its bodies are taken out. */
    ReactorJolt.ABANDONED_FRAMES = 120;
    /**
     * How stiff a joint is against turning, as a share of the turn the weight of the limb it carries
     * gives at the joint: a limb balanced nearly upright stays where it is instead of toppling slowly
     * for seconds. Parts weigh JOLT's default 1000 a cubic tile.
     */
    ReactorJolt.JOINT_FRICTION = 0.08;
    /** Frames at rest before a body is put to sleep for good and its bodies taken out of the world. */
    ReactorJolt.REST_FRAMES = 45;

    const LAYER_STATIC = 0, LAYER_MOVING = 1;
    const DEG = Math.PI / 180;

    /**
     * How each joint may turn from where it was when the body went limp, in degrees.
     * cone: how far the bone swings from that line; twist: how far it turns about itself.
     * bend: a hinge (knee, elbow) bending toward the body's back (-1) or front (+1), up to `max`.
     * radius: a capsule's thickness, as a share of the body's height. A box's depth is `depth`
     * (half its thickness front to back); its edges are rounded, so a body rolls onto its back or front.
     */
    ReactorJolt.JOINTS = {
        Hips: { box: true, depth: 0.065 },
        Spine: { box: true, depth: 0.06, cone: 25, twist: 15 },
        Chest: { box: true, depth: 0.07, cone: 25, twist: 15 },
        Neck: { radius: 0.035, cone: 35, twist: 30 },
        Head: { radius: 0.065, cone: 40, twist: 45 },
        UpperArm: { radius: 0.035, cone: 85, twist: 50 },
        LowerArm: { radius: 0.03, bend: 1, max: 140 },
        Hand: { radius: 0.025, cone: 45, twist: 30 },
        UpperLeg: { radius: 0.05, cone: 60, twist: 20 },
        LowerLeg: { radius: 0.04, bend: -1, max: 140 },
        Foot: { radius: 0.03, cone: 30, twist: 10 }
    };
    ReactorJolt.jointOf = function(name) {
        return this.JOINTS[name] || this.JOINTS[name.replace(/^(Left|Right)/, "")] || { radius: 0.035, cone: 30, twist: 20 };
    };

    //-------------------------------------------------------------------------
    // Loading

    ReactorJolt.Jolt = null;
    ReactorJolt._loading = null;
    ReactorJolt._failed = false;

    /** Whether the project (or this map) asks for Jolt limp bodies. */
    ReactorJolt.wanted = function() {
        const physics = typeof ReactorPhysics !== "undefined" ? ReactorPhysics : null;
        if (!physics) return false;
        const settings = physics.settings();
        return !!settings.ragdoll && settings.ragdollEngine === "jolt";
    };

    ReactorJolt.ready = function() { return !!this.Jolt; };

    /** Start loading Jolt if this project wants it; nothing to wait on. */
    ReactorJolt.preload = function() {
        if (!this.Jolt && !this._failed && this.wanted()) this.ensureLoaded();
    };

    /**
     * Load the library and its WebAssembly. Resolves true when Jolt can be used.
     * `options.script` and `options.wasm` replace how the two files are read (tests read them from disk).
     */
    ReactorJolt.ensureLoaded = function(options = {}) {
        if (this.Jolt) return Promise.resolve(true);
        if (this._loading) return this._loading;
        const loadScript = options.script || (() => new Promise((resolve, reject) => {
            if (typeof root.Jolt === "function") { resolve(); return; }
            const script = document.createElement("script");
            script.type = "text/javascript";
            script.src = this.LIB_URL;
            script.async = false;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error(`could not load ${this.LIB_URL}`));
            document.body.appendChild(script);
        }));
        const loadWasm = options.wasm || (() => fetch(this.WASM_URL).then(r => {
            if (!r.ok) throw new Error(`could not load ${this.WASM_URL}`);
            return r.arrayBuffer();
        }));
        this._loading = Promise.all([loadScript(), loadWasm()]).then(([, bytes]) => root.Jolt({
            // The game reads the .wasm itself: the library's own loading looks for Node's files in NW.js.
            instantiateWasm(imports, done) {
                WebAssembly.instantiate(bytes, imports).then(result => done(result.instance));
                return {};
            }
        })).then(Jolt => {
            this.Jolt = Jolt;
            return true;
        }).catch(error => {
            console.error("ReactorJolt: Jolt Physics did not load; limp bodies use the runtime's own ragdoll.", error);
            this._failed = true;
            this._loading = null;
            return false;
        });
        return this._loading;
    };

    //-------------------------------------------------------------------------
    // The world

    ReactorJolt._world = null;

    ReactorJolt.world = function() {
        if (this._world) return this._world;
        const Jolt = this.Jolt;
        const settings = new Jolt.JoltSettings();
        settings.mMaxWorkerThreads = 0;
        const pairs = new Jolt.ObjectLayerPairFilterTable(2);
        pairs.EnableCollision(LAYER_STATIC, LAYER_MOVING);
        pairs.EnableCollision(LAYER_MOVING, LAYER_MOVING);
        const layers = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
        layers.MapObjectToBroadPhaseLayer(LAYER_STATIC, new Jolt.BroadPhaseLayer(0));
        layers.MapObjectToBroadPhaseLayer(LAYER_MOVING, new Jolt.BroadPhaseLayer(1));
        settings.mObjectLayerPairFilter = pairs;
        settings.mBroadPhaseLayerInterface = layers;
        settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(layers, 2, pairs, 2);
        const jolt = new Jolt.JoltInterface(settings);
        Jolt.destroy(settings);
        const system = jolt.GetPhysicsSystem();
        this._world = { jolt, system, bodies: system.GetBodyInterface(), dolls: new Set(), frame: -1, gravity: NaN, group: 0 };
        return this._world;
    };

    /** Take every body out and drop the world (a new map, a test). */
    ReactorJolt.reset = function() {
        const world = this._world;
        if (!world) return;
        for (const doll of [...world.dolls]) this.release(doll);
        this.Jolt.destroy(world.jolt);
        this._world = null;
    };

    /** Run the world one step, once a frame however many bodies ask. */
    ReactorJolt.step = function(frame, gravityPerFrame) {
        const world = this.world(), Jolt = this.Jolt;
        if (world.frame === frame) return;
        world.frame = frame;
        const gravity = gravityPerFrame * 3600;
        if (gravity !== world.gravity) {
            world.gravity = gravity;
            const g = new Jolt.Vec3(0, -gravity, 0);
            world.system.SetGravity(g);
            Jolt.destroy(g);
        }
        // A body nobody stepped for a while belongs to a model that is gone.
        for (const doll of [...world.dolls]) {
            if (frame - doll.jolt.lastFrame > this.ABANDONED_FRAMES || frame < doll.jolt.lastFrame) this.release(doll);
        }
        if (world.dolls.size) world.jolt.Step(this.STEP, this.SUBSTEPS);
    };

    //-------------------------------------------------------------------------
    // Ground

    /**
     * A static height field of the ground around (cx, cz): `groundAt(x, z)` sampled
     * GROUND_SAMPLES_PER_TILE a tile, GROUND_REACH tiles each way.
     */
    ReactorJolt.makeGround = function(cx, cz, groundAt) {
        const Jolt = this.Jolt, world = this.world();
        const per = this.GROUND_SAMPLES_PER_TILE, reach = this.GROUND_REACH;
        const count = reach * 2 * per;
        const x0 = Math.floor(cx) - reach, z0 = Math.floor(cz) - reach;
        const settings = new Jolt.HeightFieldShapeSettings();
        settings.mSampleCount = count;
        settings.mBlockSize = 4;
        let low = Infinity;
        const heights = new Float32Array(count * count);
        for (let z = 0; z < count; z++) {
            for (let x = 0; x < count; x++) {
                const h = groundAt(x0 + (x + 0.5) / per, z0 + (z + 0.5) / per);
                heights[z * count + x] = Number.isFinite(h) ? h : 0;
                low = Math.min(low, heights[z * count + x]);
            }
        }
        settings.mHeightSamples.reserve(count * count);
        for (let i = 0; i < heights.length; i++) settings.mHeightSamples.push_back(heights[i] - low);
        settings.mOffset.Set(x0 + 0.5 / per, low, z0 + 0.5 / per);
        settings.mScale.Set(1 / per, 1, 1 / per);
        const made = settings.Create();
        if (made.HasError()) { const why = made.GetError().c_str(); Jolt.destroy(settings); throw new Error(`ground: ${why}`); }
        const shape = made.Get();
        const position = new Jolt.RVec3(0, 0, 0), rotation = new Jolt.Quat(0, 0, 0, 1);
        const create = new Jolt.BodyCreationSettings(shape, position, rotation, Jolt.EMotionType_Static, LAYER_STATIC);
        create.mFriction = 0.9;
        // An ID this build hands back lives in a shared slot the next call overwrites: keep a copy.
        const id = this.copyId(world.bodies.CreateAndAddBody(create, Jolt.EActivation_DontActivate));
        Jolt.destroy(create); Jolt.destroy(position); Jolt.destroy(rotation); Jolt.destroy(settings);
        return { id, cx: x0 + reach, cz: z0 + reach };
    };

    ReactorJolt.dropGround = function(ground) {
        if (!ground) return;
        const world = this.world();
        world.bodies.RemoveBody(ground.id);
        world.bodies.DestroyBody(ground.id);
        this.Jolt.destroy(ground.id);
    };

    ReactorJolt.copyId = function(id) {
        return new this.Jolt.BodyID(id.GetIndexAndSequenceNumber());
    };

    //-------------------------------------------------------------------------
    // A limp body

    /**
     * Give a doll (from Reactor3D.startRagdoll: points, drive, velocities as p - q a frame) to Jolt.
     * `options.groundAt(x, z)` is the ground's height; `options.height` the body's height in tiles;
     * `options.facing` its forward direction (THREE.Vector3, level); `options.gravity` tiles a second squared;
     * `options.bones` Reactor3D.RAGDOLL_BONES
     * (each bone and its parent). Returns false when it cannot.
     */
    ReactorJolt.startRagdoll = function(doll, options) {
        if (!this.Jolt || !doll || doll.rigid || !doll.drive || doll.drive.length < 6) return false;
        const Jolt = this.Jolt, THREE = root.THREE, world = this.world();
        const points = doll.points, height = options.height, facing = options.facing.clone().setY(0).normalize();
        const up = new THREE.Vector3(0, 1, 0);
        const side = new THREE.Vector3().crossVectors(up, facing).normalize();
        const byName = new Map(doll.drive.map((bone, i) => [bone.name, i]));
        const parentOf = Object.fromEntries(options.bones);
        const parentIndex = name => { let at = parentOf[name]; while (at && !byName.has(at)) at = parentOf[at]; return at ? byName.get(at) : -1; };
        // Hips (the root) first, every bone after its parent: Jolt's skeleton needs it so.
        if (doll.drive[0].name !== "Hips") return false;
        for (let i = 0; i < doll.drive.length; i++) if (parentIndex(doll.drive[i].name) >= i) return false;

        const skeleton = new Jolt.Skeleton();
        const settings = new Jolt.RagdollSettings();
        settings.mParts.resize(doll.drive.length);
        const vec = v => new Jolt.Vec3(v.x, v.y, v.z);
        const rvec = v => new Jolt.RVec3(v.x, v.y, v.z);
        const temps = [];
        const keep = object => { temps.push(object); return object; };
        const parts = [], hinges = [];
        let constraints = 0;
        const frameOf = (along, across) => {
            const x = across.clone().addScaledVector(along, -across.dot(along));
            if (x.lengthSq() < 1e-6) x.copy(Math.abs(along.y) < 0.9 ? new THREE.Vector3().crossVectors(up, along) : new THREE.Vector3(1, 0, 0));
            x.normalize();
            const z = new THREE.Vector3().crossVectors(x, along).normalize();
            return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, along, z));
        };
        try {
            for (let i = 0; i < doll.drive.length; i++) {
                const bone = doll.drive[i], joint = this.jointOf(bone.name);
                const a = points[bone.from].p, b = points[bone.to].p;
                const along = b.clone().sub(a);
                const length = Math.max(0.02, along.length());
                along.divideScalar(length);
                // Across the hips and shoulders where the rig has them; else the body's side.
                const across = bone.across ? points[bone.across[1]].p.clone().sub(points[bone.across[0]].p) : side.clone();
                const rotation = frameOf(along, across);
                const middle = a.clone().add(b).multiplyScalar(0.5);
                let shapeSettings, volume;
                if (joint.box) {
                    const width = bone.across ? Math.max(0.1 * height, points[bone.across[1]].p.distanceTo(points[bone.across[0]].p) * (bone.name === "Hips" ? 1.1 : 0.8)) : 0.18 * height;
                    const hx = width / 2, hy = Math.max(0.02, length / 2), hz = Math.max(0.03, joint.depth * height);
                    const half = keep(new Jolt.Vec3(hx, hy, hz));
                    shapeSettings = new Jolt.BoxShapeSettings(half, 0.9 * Math.min(hx, hy, hz));
                    volume = 8 * hx * hy * hz;
                } else {
                    const radius = Math.max(0.015, joint.radius * height);
                    const halfHeight = Math.max(0.005, length / 2 - radius * 0.5);
                    shapeSettings = new Jolt.CapsuleShapeSettings(halfHeight, radius);
                    volume = Math.PI * radius * radius * (2 * halfHeight + 4 / 3 * radius);
                }
                const made = shapeSettings.Create();
                if (made.HasError()) throw new Error(`${bone.name}: ${made.GetError().c_str()}`);
                const shape = made.Get();
                Jolt.destroy(shapeSettings);

                const parent = parentIndex(bone.name);
                skeleton.AddJoint(new Jolt.JPHString(bone.name, bone.name.length), parent);
                const part = settings.mParts.at(i);
                part.SetShape(shape);
                part.mPosition = keep(rvec(middle));
                part.mRotation = keep(new Jolt.Quat(rotation.x, rotation.y, rotation.z, rotation.w));
                part.mMotionType = Jolt.EMotionType_Dynamic;
                part.mObjectLayer = LAYER_MOVING;
                part.mFriction = 0.8;
                part.mRestitution = 0.05;
                part.mLinearDamping = 0.05;
                part.mAngularDamping = 0.6;
                // The body's motion at the moment it went limp: each point's p - q is its move this frame.
                const v = points[bone.from].p.clone().sub(points[bone.from].q).add(points[bone.to].p).sub(points[bone.to].q).multiplyScalar(0.5 / this.STEP);
                part.mLinearVelocity = keep(vec(v));
                part.mMotionQuality = Jolt.EMotionQuality_LinearCast;
                part.mNumVelocityStepsOverride = this.VELOCITY_STEPS;
                part.mNumPositionStepsOverride = this.POSITION_STEPS;

                if (parent >= 0) {
                    const at = a;
                    const friction = this.JOINT_FRICTION * volume * 1000 * options.gravity * length / 2;
                    let constraint;
                    if (joint.bend) {
                        // A hinge: positive turns the bone toward where it bends (behind for a knee, ahead for an elbow).
                        const toward = facing.clone().multiplyScalar(joint.bend);
                        const axis = new THREE.Vector3().crossVectors(along, toward);
                        if (axis.lengthSq() < 1e-6) axis.copy(side);
                        axis.normalize();
                        const parentAlong = points[doll.drive[parent].to].p.clone().sub(points[doll.drive[parent].from].p).normalize();
                        let normal = along.clone();
                        if (Math.abs(normal.dot(axis)) > 0.99) normal = parentAlong.clone();
                        normal.addScaledVector(axis, -normal.dot(axis)).normalize();
                        constraint = new Jolt.HingeConstraintSettings();
                        constraint.mSpace = Jolt.EConstraintSpace_WorldSpace;
                        constraint.mPoint1 = keep(rvec(at)); constraint.mPoint2 = keep(rvec(at));
                        constraint.mHingeAxis1 = keep(vec(axis)); constraint.mHingeAxis2 = keep(vec(axis));
                        constraint.mNormalAxis1 = keep(vec(normal)); constraint.mNormalAxis2 = keep(vec(normal));
                        // From a little past straight to fully bent, counted from how the limb lay when it went limp.
                        const bentNow = Math.acos(Math.max(-1, Math.min(1, parentAlong.dot(along))));
                        constraint.mLimitsMin = -Math.min(5 * DEG + bentNow, joint.max * DEG);
                        constraint.mLimitsMax = Math.max(5 * DEG, joint.max * DEG - bentNow);
                        constraint.mMaxFrictionTorque = friction;
                        hinges.push({ name: bone.name, index: constraints, min: constraint.mLimitsMin, max: constraint.mLimitsMax });
                    } else {
                        const plane = frameOf(along, side).clone();
                        const planeAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(plane);
                        constraint = new Jolt.SwingTwistConstraintSettings();
                        constraint.mSpace = Jolt.EConstraintSpace_WorldSpace;
                        constraint.mPosition1 = keep(rvec(at)); constraint.mPosition2 = keep(rvec(at));
                        constraint.mTwistAxis1 = keep(vec(along)); constraint.mTwistAxis2 = keep(vec(along));
                        constraint.mPlaneAxis1 = keep(vec(planeAxis)); constraint.mPlaneAxis2 = keep(vec(planeAxis));
                        constraint.mNormalHalfConeAngle = joint.cone * DEG;
                        constraint.mPlaneHalfConeAngle = joint.cone * DEG;
                        constraint.mTwistMinAngle = -joint.twist * DEG;
                        constraint.mTwistMaxAngle = joint.twist * DEG;
                        constraint.mMaxFrictionTorque = friction;
                    }
                    part.mToParent = constraint;
                    constraints++;
                }
                parts.push({ middle, rotation });
            }
            settings.mSkeleton = skeleton;
            if (!settings.Stabilize()) throw new Error("the parts' masses could not be balanced");
            settings.DisableParentChildCollisions();
            settings.CalculateBodyIndexToConstraintIndex();
            settings.CalculateConstraintIndexToBodyIdxPair();
        } finally {
            for (const object of temps) Jolt.destroy(object);
        }
        world.group++;
        const ragdoll = settings.CreateRagdoll(world.group, 0, world.system);
        if (!ragdoll) throw new Error("Jolt did not make the ragdoll");
        ragdoll.AddToPhysicsSystem(Jolt.EActivation_Activate);

        // Which body carries each point, and where on it: a bone's own joint, then the tip it aims at.
        const owner = new Array(points.length).fill(-1);
        doll.drive.forEach((bone, i) => { owner[bone.from] = i; });
        doll.drive.forEach((bone, i) => { if (owner[bone.to] < 0) owner[bone.to] = i; });
        const local = points.map((point, i) => {
            const body = Math.max(0, owner[i]);
            if (owner[i] < 0) owner[i] = 0;
            const part = parts[body];
            return point.p.clone().sub(part.middle).applyQuaternion(part.rotation.clone().invert());
        });

        const hips = points[doll.drive[0].from].p;
        doll.jolt = {
            ragdoll, settings, owner, local, hinges,
            ground: this.makeGround(hips.x, hips.z, options.groundAt),
            groundAt: options.groundAt,
            ids: Array.from({ length: ragdoll.GetBodyCount() }, (_, i) => this.copyId(ragdoll.GetBodyID(i))),
            lastFrame: world.frame,
            position: new THREE.Vector3(), rotation: new THREE.Quaternion()
        };
        world.dolls.add(doll);
        return true;
    };

    /**
     * One frame of a Jolt doll: step the world, then lay the doll's points where its bodies are.
     * Keeps the doll's `still` count and puts it to sleep (its bodies taken out) once at rest.
     */
    ReactorJolt.stepRagdoll = function(doll, frame, gravityPerFrame) {
        const state = doll.jolt, world = this.world();
        state.lastFrame = frame;
        this.step(frame, gravityPerFrame);
        // A body that has slid toward the edge of its ground reads the ground again around where it is.
        const hips = doll.points[doll.drive[0].from].p;
        if (Math.hypot(hips.x - state.ground.cx, hips.z - state.ground.cz) > this.GROUND_RECENTER) {
            this.dropGround(state.ground);
            state.ground = this.makeGround(hips.x, hips.z, state.groundAt);
        }
        const bodies = world.bodies, position = state.position, rotation = state.rotation;
        const placed = state.ids.map(id => {
            const p = bodies.GetPosition(id), r = bodies.GetRotation(id);
            return { x: p.GetX(), y: p.GetY(), z: p.GetZ(), q: new root.THREE.Quaternion(r.GetX(), r.GetY(), r.GetZ(), r.GetW()) };
        });
        let moving = 0;
        doll.points.forEach((point, i) => {
            const body = placed[state.owner[i]];
            position.copy(state.local[i]).applyQuaternion(rotation.copy(body.q));
            point.q.copy(point.p);
            point.p.set(body.x + position.x, body.y + position.y, body.z + position.z);
            moving = Math.max(moving, point.p.distanceTo(point.q));
        });
        doll.still = !state.ragdoll.IsActive() || moving < 0.001 ? doll.still + 1 : 0;
        if (doll.still > this.REST_FRAMES) {
            doll.asleep = true;
            this.release(doll);
        }
    };

    /** Each knee's and elbow's bend now, in radians, with its limits: { name, angle, min, max }. */
    ReactorJolt.hingeAngles = function(doll) {
        const state = doll && doll.jolt;
        if (!state) return [];
        return state.hinges.map(hinge => {
            const constraint = this.Jolt.castObject(state.ragdoll.GetConstraint(hinge.index), this.Jolt.HingeConstraint);
            return { name: hinge.name, angle: constraint.GetCurrentAngle(), min: hinge.min, max: hinge.max };
        });
    };

    /** Take a doll's bodies and its ground out of the world. Its points stay where they lie. */
    ReactorJolt.release = function(doll) {
        const state = doll && doll.jolt, world = this._world;
        if (!state || !world) return;
        world.dolls.delete(doll);
        try {
            state.ragdoll.RemoveFromPhysicsSystem();
            this.Jolt.destroy(state.ragdoll);
            this.dropGround(state.ground);
            for (const id of state.ids) this.Jolt.destroy(id);
        } catch (error) {
            console.error("ReactorJolt: a body could not be taken out of the world.", error);
        }
        doll.jolt = null;
        doll.joltDone = true;
    };

    if (typeof module !== "undefined" && module.exports) module.exports = ReactorJolt;
})(typeof globalThis !== "undefined" ? globalThis : this);
