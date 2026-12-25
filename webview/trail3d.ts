// The agent's trail through the codebase, drawn in 3D:
//  - a glowing tube of arcs from step to step, with light flowing along it from old to new
//  - the "probe": a bright point that flies along the arcs to each new step as it happens
//  - a ripple ring wherever the probe lands on a file it changed
// The tube grows behind the probe, so a replay literally redraws the path in order.
import * as THREE from 'three';

/**
 * The probe chases the newest step: it closes this fraction of the gap per second (exponential),
 * so it hurries when the agent bursts ahead and glides in on the last hop. MIN_SPEED (steps per
 * second) stops it from crawling at the end.
 */
const CHASE = 3.5;
const MIN_SPEED = 1.6;
const RIPPLE_MS = 1300;
const MAX_RIPPLES = 8;

export interface TrailPoint {
  pos: THREE.Vector3;
  color: THREE.Color;
  /** Ripple when the probe lands here (changes do, reads do not). */
  ripple: boolean;
}

const tubeVertex = /* glsl */ `
  varying float vU;
  void main() {
    vU = uv.x;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const tubeFragment = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uCount;
  uniform vec3 uOld;
  uniform vec3 uNew;
  varying float vU;
  void main() {
    if (vU > uProgress) discard;
    // 0 = oldest step shown, 1 = where the probe is now.
    float age = vU / max(uProgress, 1e-4);
    vec3 col = mix(uOld, uNew, age * age);
    // Pulses of light flowing forward along the path: reads as "this came before that".
    float dash = fract(vU * uCount - uTime * 0.7);
    float flow = smoothstep(0.0, 0.08, dash) * (1.0 - smoothstep(0.08, 0.35, dash));
    float a = 0.18 + 0.5 * age + 0.7 * flow;
    gl_FragColor = vec4(col * (0.7 + 0.8 * flow), clamp(a, 0.0, 1.0));
  }`;

const probeVertex = /* glsl */ `
  uniform float uSize;
  uniform float uTime;
  void main() {
    gl_PointSize = uSize * (1.0 + 0.12 * sin(uTime * 6.0));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const probeFragment = /* glsl */ `
  uniform vec3 uColor;
  void main() {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    if (d > 1.0) discard;
    float core = smoothstep(0.22, 0.12, d);
    float halo = pow(1.0 - d, 2.5);
    vec3 col = mix(uColor, vec3(1.0), core);
    gl_FragColor = vec4(col, max(core, halo * 0.9));
  }`;

export class Trail {
  readonly group = new THREE.Group();
  private tube: THREE.Mesh<THREE.TubeGeometry, THREE.ShaderMaterial> | null = null;
  private readonly tubeMat: THREE.ShaderMaterial;
  private path = new THREE.CurvePath<THREE.Vector3>();
  private points: TrailPoint[] = [];
  /** u (0..1 along the path, by arc length) where each step sits. */
  private stepU: number[] = [];

  private readonly probe: THREE.Points;
  private readonly probeMat: THREE.ShaderMaterial;
  /** Probe position as a fractional step index, chasing `target`. */
  private probeAt = -1;
  private target = -1;
  private lastFrame = 0;

  private readonly ripples: { mesh: THREE.Mesh; start: number; pos: THREE.Vector3 }[] = [];
  private readonly ringGeo = new THREE.RingGeometry(0.82, 1, 48);

  constructor(
    private readonly blending: THREE.Blending,
    agentColor: THREE.Color,
  ) {
    this.tubeMat = new THREE.ShaderMaterial({
      vertexShader: tubeVertex,
      fragmentShader: tubeFragment,
      uniforms: {
        uTime: { value: 0 },
        uProgress: { value: 1 },
        uCount: { value: 1 },
        uOld: { value: agentColor.clone().multiplyScalar(0.45) },
        uNew: { value: agentColor.clone().lerp(new THREE.Color(1, 1, 1), 0.35) },
      },
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.probeMat = new THREE.ShaderMaterial({
      vertexShader: probeVertex,
      fragmentShader: probeFragment,
      uniforms: { uSize: { value: 30 }, uTime: { value: 0 }, uColor: { value: agentColor.clone() } },
      transparent: true,
      depthWrite: false,
      depthTest: false, // the agent is never hidden behind the graph
      blending,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    this.probe = new THREE.Points(g, this.probeMat);
    this.probe.visible = false;
    this.probe.renderOrder = 10;
    this.probe.frustumCulled = false;
    this.group.add(this.probe);
  }

  setPixelRatio(px: number): void {
    this.probeMat.uniforms.uSize.value = 30 * px;
  }

  setColor(agentColor: THREE.Color): void {
    this.tubeMat.uniforms.uOld.value.copy(agentColor).multiplyScalar(0.45);
    this.tubeMat.uniforms.uNew.value.copy(agentColor).lerp(new THREE.Color(1, 1, 1), 0.35);
    this.probeMat.uniforms.uColor.value.copy(agentColor);
  }

  /**
   * Rebuild the path through `points` (one per step, in order). Arcs bulge away from `center`
   * so the trail floats above the graph instead of cutting through it.
   */
  setPoints(points: TrailPoint[], center: THREE.Vector3, radius: number): void {
    this.points = points;
    this.path = new THREE.CurvePath<THREE.Vector3>();
    const curveAt: number[] = []; // number of arcs completed when step i is reached
    for (let i = 0; i < points.length; i++) {
      if (i > 0) {
        const a = points[i - 1].pos;
        const b = points[i].pos;
        const dist = a.distanceTo(b);
        if (dist > 1e-3) {
          const mid = a.clone().add(b).multiplyScalar(0.5);
          const out = mid.clone().sub(center);
          if (out.lengthSq() < 1e-6) out.set(0, 1, 0);
          out.normalize().multiplyScalar(dist * 0.25 + 1.5);
          this.path.add(new THREE.QuadraticBezierCurve3(a.clone(), mid.add(out), b.clone()));
        }
      }
      curveAt.push(this.path.curves.length);
    }

    if (this.tube) {
      this.group.remove(this.tube);
      this.tube.geometry.dispose();
      this.tube = null;
    }
    const arcs = this.path.curves.length;
    if (arcs > 0) {
      const ends = this.path.getCurveLengths(); // cumulative
      const total = ends[ends.length - 1] || 1;
      this.stepU = curveAt.map((c) => (c === 0 ? 0 : ends[c - 1] / total));
      const geo = new THREE.TubeGeometry(this.path, clamp(arcs * 24, 32, 3000), clamp(radius * 0.0018, 0.1, 0.6), 6, false);
      this.tube = new THREE.Mesh(geo, this.tubeMat);
      this.tube.renderOrder = 5;
      this.tube.frustumCulled = false;
      this.group.add(this.tube);
      this.tubeMat.uniforms.uCount.value = Math.max(2, arcs * 1.2);
    } else {
      this.stepU = points.map(() => 0);
    }
    this.probe.visible = points.length > 0;
    if (this.probeAt > points.length - 1) this.probeAt = points.length - 1;
  }

  /**
   * Show the trail up to step `k` (1-based count). With `animate`, the probe flies there from
   * where it is and the tube grows behind it; otherwise it jumps (scrubbing, first load).
   */
  show(k: number, animate: boolean, now: number): void {
    const target = Math.min(k, this.points.length) - 1;
    this.target = target;
    if (target < 0) {
      this.probeAt = -1;
      this.probe.visible = false;
      this.tubeMat.uniforms.uProgress.value = 0;
      return;
    }
    this.probe.visible = true;
    // Jump when not animating, on the first step, or when going backwards (scrubbing).
    if (!animate || this.probeAt < 0 || target < this.probeAt) this.probeAt = target;
    this.lastFrame = now;
    this.place(this.probeAt);
  }

  /** Advance animations. Returns true while something is still moving. */
  update(now: number, time: number, camera: THREE.Camera): boolean {
    this.tubeMat.uniforms.uTime.value = time;
    this.probeMat.uniforms.uTime.value = time;
    let busy = false;

    // Capped so a long pause (hidden panel) does not teleport, but slow frames still make progress.
    const dt = Math.min(0.5, Math.max(0, now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.probeAt >= 0 && this.probeAt < this.target) {
      const gap = this.target - this.probeAt;
      const prev = this.probeAt;
      this.probeAt = Math.min(this.target, prev + Math.max(gap * (1 - Math.exp(-dt * CHASE)), MIN_SPEED * dt));
      // Ripple on every changed file the probe reaches, including the ones it passes in a burst.
      for (let i = Math.floor(prev) + 1; i <= Math.floor(this.probeAt + 1e-6); i++) {
        const p = this.points[i];
        if (p?.ripple) this.ripple(p.pos, p.color, now);
      }
      this.place(this.probeAt);
      busy = this.probeAt < this.target;
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      const t = (now - r.start) / RIPPLE_MS;
      if (t >= 1) {
        this.group.remove(r.mesh);
        (r.mesh.material as THREE.Material).dispose();
        this.ripples.splice(i, 1);
        continue;
      }
      // Size grows with distance to the camera so a ripple is visible at any zoom.
      const base = Math.max(2.5, camera.position.distanceTo(r.pos) * 0.05);
      r.mesh.scale.setScalar(base * (0.3 + easeOut(t) * 1.7));
      r.mesh.quaternion.copy(camera.quaternion);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.9;
      busy = true;
    }
    return busy;
  }

  /** Where the probe currently is (for the camera to follow). */
  probePosition(): THREE.Vector3 | null {
    if (!this.probe.visible) return null;
    const a = this.probe.geometry.getAttribute('position') as THREE.BufferAttribute;
    return new THREE.Vector3(a.getX(0), a.getY(0), a.getZ(0));
  }

  private ripple(pos: THREE.Vector3, color: THREE.Color, now: number): void {
    if (this.ripples.length >= MAX_RIPPLES) {
      const old = this.ripples.shift()!;
      this.group.remove(old.mesh);
      (old.mesh.material as THREE.Material).dispose();
    }
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: this.blending,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.copy(pos);
    mesh.renderOrder = 8;
    this.group.add(mesh);
    this.ripples.push({ mesh, start: now, pos: pos.clone() });
  }

  /** Put the probe at fractional step `s`, and grow the tube up to it. */
  private place(s: number): void {
    const u = this.uAt(s);
    this.tubeMat.uniforms.uProgress.value = u + 1e-4;
    const p = this.path.curves.length ? this.path.getPointAt(Math.min(1, u)) : this.points[Math.max(0, Math.round(s))]?.pos;
    if (!p) return;
    const a = this.probe.geometry.getAttribute('position') as THREE.BufferAttribute;
    a.setXYZ(0, p.x, p.y, p.z);
    a.needsUpdate = true;
  }

  private uAt(s: number): number {
    if (this.stepU.length === 0) return 0;
    const i = clamp(Math.floor(s), 0, this.stepU.length - 1);
    const j = Math.min(i + 1, this.stepU.length - 1);
    return this.stepU[i] + (this.stepU[j] - this.stepU[i]) * (s - i);
  }

  dispose(): void {
    this.tube?.geometry.dispose();
    this.tubeMat.dispose();
    this.probeMat.dispose();
    this.probe.geometry.dispose();
    this.ringGeo.dispose();
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}
