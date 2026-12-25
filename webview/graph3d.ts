// The 3D "constellation" view of the workspace.
//
// Layers, back to front:
//  1. Branches: folder → folder edges as gentle curves, folder → file as thin spokes (one draw call).
//  2. Nodes: every file and folder as a soft dot, tinted by its top-level branch (one draw call).
//  3. Lit branches: the path from the root to every file the agent touched, in its state color.
//     This answers "where in the codebase is it working?" at a glance.
//  4. Activity: touched files as glowing, pulsing stars (minimum on-screen size, so never lost).
//  5. Trail + probe (trail3d.ts): the order of work, and the agent moving through it.
//  6. HTML labels: step badges on touched files, folder names that appear as you zoom in.
//
// Cost: renders only on demand. The requestAnimationFrame loop runs while something moves
// (camera, probe, ripples, layout morph) and for IDLE_MS after agent activity; then it stops.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { FileActivity, FileState, TrailStep, TreeNode } from '../src/shared/messages';
import { layoutGraph, nodeFor, type Graph } from './graphLayout';
import { Trail, type TrailPoint } from './trail3d';

const IDLE_MS = 20_000;
const FLY_MS = 950;
const MORPH_MS = 700;
const CURVE_SEGMENTS = 8;
const MAX_CHANGE_LABELS = 24;
const MAX_READ_LABELS = 6;
const MAX_FOLDER_LABELS = 30;
/** A folder gets a label once its subtree covers this many CSS pixels of radius on screen. */
const FOLDER_LABEL_PX = 48;
/** World size of a file dot's sprite (the visible dot is about half of it, the rest is halo). */
const FILE_SIZE = 1.5;
const FOV = 50;
/** Scroll-zoom heads for the nearest node within this many CSS pixels of the mouse. */
const ZOOM_ANCHOR_PX = 60;

export interface Hit {
  path: string;
  isFolder: boolean;
}

interface Theme {
  light: boolean;
  bg: THREE.Color;
  fg: THREE.Color;
  state: Record<FileState, THREE.Color>;
  agent: THREE.Color;
}

// ---------- shaders ----------

const nodeVertex = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  uniform float uScale;
  uniform float uDim;
  uniform float uNear;
  uniform float uFar;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float depth = -mv.z;
    gl_PointSize = clamp(aSize * uScale / depth, 3.0, 90.0);
    gl_Position = projectionMatrix * mv;
    // Depth cue: far nodes fade, which is most of what makes a point cloud read as 3D.
    float fog = clamp((depth - uNear) / max(uFar - uNear, 1e-3), 0.0, 1.0);
    vAlpha = uDim * mix(1.0, 0.3, fog);
    vColor = aColor;
  }`;

const nodeFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    if (d > 1.0) discard;
    // A solid dot in the inner half, a faint halo around it: reads as light, not as paint.
    float core = smoothstep(0.5, 0.38, d);
    float halo = pow(1.0 - d, 2.0) * 0.22;
    vec3 col = vColor * (0.85 + 0.5 * smoothstep(0.4, 0.0, d));
    gl_FragColor = vec4(col, vAlpha * max(core, halo));
  }`;

const edgeVertex = /* glsl */ `
  attribute vec3 aColor;
  uniform float uNear;
  uniform float uFar;
  varying vec3 vColor;
  varying float vFog;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFog = clamp((-mv.z - uNear) / max(uFar - uNear, 1e-3), 0.0, 1.0);
    vColor = aColor;
    gl_Position = projectionMatrix * mv;
  }`;

const edgeFragment = /* glsl */ `
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vFog;
  void main() {
    gl_FragColor = vec4(vColor, uOpacity * mix(1.0, 0.12, vFog));
  }`;

const starVertex = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aPulse;
  uniform float uScale;
  uniform float uTime;
  uniform float uPx;
  varying vec3 vColor;
  varying float vPulse;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float p = 1.0 + aPulse * 0.3 * sin(uTime * 5.0);
    // Never smaller than 14 CSS px: a touched file must stay findable when zoomed out.
    gl_PointSize = clamp(aSize * p * uScale / -mv.z, 14.0 * uPx, 140.0 * uPx);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vPulse = aPulse;
  }`;

const starFragment = /* glsl */ `
  uniform float uTime;
  varying vec3 vColor;
  varying float vPulse;
  void main() {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    if (d > 1.0) discard;
    float core = smoothstep(0.34, 0.26, d);
    float ring = (1.0 - smoothstep(0.0, 0.05, abs(d - 0.42))) * 0.85;
    float halo = pow(1.0 - d, 2.2) * 0.7;
    // The current file gets an extra expanding ring, like a sonar ping.
    float ping = vPulse * (1.0 - smoothstep(0.0, 0.06, abs(d - fract(uTime * 0.8)))) * (1.0 - fract(uTime * 0.8));
    vec3 col = mix(vColor, vec3(1.0), core * 0.45);
    gl_FragColor = vec4(col, clamp(max(max(core, ring), max(halo, ping)), 0.0, 1.0));
  }`;

// ---------- the view ----------

export class Graph3D {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 10_000);
  private readonly controls: OrbitControls;
  private theme: Theme;

  private graph: Graph | null = null;
  /** Current node positions (animated while the layout morphs). */
  private pos = new Float32Array(0);
  private sizes = new Float32Array(0);
  private colors = new Float32Array(0);
  private edgeStart = new Int32Array(0);
  private edgeCount = new Int32Array(0);
  private morph: { from: Float32Array; to: Float32Array; start: number } | null = null;

  private readonly nodes: THREE.Points;
  private readonly nodeMat: THREE.ShaderMaterial;
  private readonly edges: THREE.LineSegments;
  private readonly edgeMat: THREE.ShaderMaterial;
  private readonly lit: THREE.LineSegments;
  private readonly litMat: THREE.ShaderMaterial;
  private readonly stars: THREE.Points;
  private readonly starMat: THREE.ShaderMaterial;
  private readonly hoverLine: THREE.LineSegments;
  private readonly hoverMat: THREE.ShaderMaterial;
  private readonly trail: Trail;

  private activity: Record<string, FileActivity> = {};
  private trailSteps: TrailStep[] = [];
  private shown = 0;
  private latest: string | null = null;
  private activePath: string | null = null;
  private hover = -1;
  /** Node index of each star, for picking (stars are bigger than their dots). */
  private starNodes: number[] = [];

  follow = true;
  private lastUserInput = 0;
  private fly: { fromT: THREE.Vector3; toT: THREE.Vector3; fromP: THREE.Vector3; toP: THREE.Vector3; start: number } | null = null;

  private running = false;
  private awakeUntil = 0;
  private readonly clock = new THREE.Clock();
  private readonly labels: HTMLDivElement;
  private readonly labelPool: HTMLDivElement[] = [];
  private downAt: { x: number; y: number } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    labelLayer: HTMLDivElement,
    private readonly onOpen: (path: string) => void,
  ) {
    // Throws when WebGL is unavailable; main.ts then falls back to the 2D floor.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.labels = labelLayer;
    this.theme = readTheme();

    const blending = this.theme.light ? THREE.NormalBlending : THREE.AdditiveBlending;
    const fogUniforms = () => ({ uNear: { value: 0 }, uFar: { value: 1 } });

    this.nodeMat = new THREE.ShaderMaterial({
      vertexShader: nodeVertex,
      fragmentShader: nodeFragment,
      uniforms: { uScale: { value: 1 }, uDim: { value: 1 }, ...fogUniforms() },
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.nodes = new THREE.Points(new THREE.BufferGeometry(), this.nodeMat);

    this.edgeMat = new THREE.ShaderMaterial({
      vertexShader: edgeVertex,
      fragmentShader: edgeFragment,
      uniforms: { uOpacity: { value: 0.45 }, ...fogUniforms() },
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.edges = new THREE.LineSegments(new THREE.BufferGeometry(), this.edgeMat);

    this.litMat = new THREE.ShaderMaterial({
      vertexShader: edgeVertex,
      fragmentShader: edgeFragment,
      uniforms: { uOpacity: { value: 0.85 }, ...fogUniforms() },
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.lit = new THREE.LineSegments(new THREE.BufferGeometry(), this.litMat);
    this.lit.renderOrder = 2;

    this.hoverMat = new THREE.ShaderMaterial({
      vertexShader: edgeVertex,
      fragmentShader: edgeFragment,
      uniforms: { uOpacity: { value: 1 }, uNear: { value: 0 }, uFar: { value: 1e9 } },
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    this.hoverLine = new THREE.LineSegments(new THREE.BufferGeometry(), this.hoverMat);
    this.hoverLine.renderOrder = 9;

    this.starMat = new THREE.ShaderMaterial({
      vertexShader: starVertex,
      fragmentShader: starFragment,
      uniforms: { uScale: { value: 1 }, uTime: { value: 0 }, uPx: { value: 1 } },
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.stars = new THREE.Points(new THREE.BufferGeometry(), this.starMat);
    this.stars.renderOrder = 4;

    this.trail = new Trail(blending, this.theme.agent);

    for (const o of [this.edges, this.nodes, this.lit, this.stars, this.hoverLine]) o.frustumCulled = false;
    this.scene.add(this.edges, this.nodes, this.lit, this.stars, this.trail.group, this.hoverLine);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.9;
    this.controls.screenSpacePanning = true;
    // Zoom towards the mouse, not towards the middle of the repo. On its own, three's zoomToCursor
    // still sizes each step by the distance to the old orbit centre, so a branch behind that centre
    // can never be reached; anchorZoom (below) moves the centre to what is under the mouse first.
    this.controls.zoomToCursor = true;
    canvas.addEventListener('wheel', (e) => this.anchorZoom(e.offsetX, e.offsetY), { capture: true, passive: true });
    // Right-click belongs to VS Code's context menu (Hide from Map), so OrbitControls must not
    // swallow it. Pan moves to the middle button and Shift/Cmd + drag (built into OrbitControls).
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: null as unknown as THREE.MOUSE };
    canvas.removeEventListener('contextmenu', (this.controls as unknown as { _onContextMenu: EventListener })._onContextMenu);
    this.controls.addEventListener('start', () => {
      this.lastUserInput = performance.now();
      this.fly = null; // the user takes over
      this.wake(400);
    });
    this.controls.addEventListener('change', () => this.wake(150));

    canvas.addEventListener('pointerdown', (e) => (this.downAt = { x: e.clientX, y: e.clientY }));
    canvas.addEventListener('click', (e) => this.onClick(e));
    canvas.addEventListener('dblclick', (e) => {
      if (!this.hitTest(e.offsetX, e.offsetY)) this.overview(true);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.wake(0);
    });
    // VS Code theme switch = class change on <body>.
    new MutationObserver(() => this.retheme()).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  // ---------- public API (mirrors Floor2D where it can) ----------

  setTree(root: TreeNode): void {
    const prev = this.graph;
    const prevPos = this.pos;
    const graph = layoutGraph(root);
    this.graph = graph;
    const n = graph.nodes.length;

    const target = new Float32Array(n * 3);
    graph.nodes.forEach((g, i) => target.set([g.x, g.y, g.z], i * 3));
    this.sizes = new Float32Array(n);
    this.colors = new Float32Array(n * 3);
    this.paintNodes();

    if (prev && prevPos.length) {
      // Morph from the old layout: known nodes glide to their new place, new ones grow out of
      // their parent. A file appearing reads as growth, not as the whole picture jumping.
      const from = new Float32Array(n * 3);
      graph.nodes.forEach((g, i) => {
        let j = prev.index.get(g.path);
        if (j === undefined && g.parent >= 0) j = prev.index.get(graph.nodes[g.parent].path);
        if (j !== undefined) from.set(prevPos.subarray(j * 3, j * 3 + 3), i * 3);
        else if (g.parent >= 0) from.set(from.subarray(g.parent * 3, g.parent * 3 + 3), i * 3);
        else from.set(target.subarray(i * 3, i * 3 + 3), i * 3);
      });
      this.pos = from;
      this.morph = { from: from.slice(), to: target, start: performance.now() };
    } else {
      this.pos = target;
      this.morph = null;
    }

    this.buildNodeGeometry();
    this.buildEdgeGeometry();
    this.rebuildActivity();
    if (!prev) {
      this.resize();
      this.overview(false);
    }
    this.wake(this.morph ? MORPH_MS + 100 : 0);
  }

  /**
   * Show a change set. `shown` = how many trail steps are visible (all of them when live; fewer
   * while replaying). `animate` = fly the probe to the new step instead of jumping.
   */
  setActivity(
    activity: Record<string, FileActivity>,
    latest: string | null,
    trail: TrailStep[],
    shown: number,
    opts: { animate: boolean; running: boolean },
  ): void {
    const latestChanged = latest !== this.latest;
    const grew = shown > this.shown;
    const pathsChanged =
      trail.length !== this.trailSteps.length ||
      trail[0]?.path !== this.trailSteps[0]?.path ||
      trail.at(-1)?.path !== this.trailSteps.at(-1)?.path;
    this.activity = activity;
    this.latest = latest;
    this.trailSteps = trail;
    if (pathsChanged) this.buildTrail();
    this.shown = shown;
    this.trail.show(shown, opts.animate && grew, performance.now());
    this.rebuildActivity();
    if (this.follow && opts.animate && latestChanged && latest) this.followTo(latest);
    // Pulse and flow while the agent is active; settle (stop rendering) after IDLE_MS of quiet.
    this.wake(opts.running || opts.animate ? IDLE_MS : 0);
  }

  setActive(path: string | null): void {
    this.activePath = path;
    this.rebuildActivity();
    this.wake(0);
  }

  /** Hover from main.ts's mousemove (tooltip lives there). */
  setHover(path: string | null): void {
    const i = path && this.graph ? (this.graph.index.get(path) ?? -1) : -1;
    if (i === this.hover) return;
    this.hover = i;
    this.buildHoverLine();
    this.wake(0);
  }

  hitTest(x: number, y: number): Hit | null {
    const i = this.pick(x, y);
    if (i < 0 || !this.graph) return null;
    const g = this.graph.nodes[i];
    if (g.path === '') return null;
    return { path: g.path, isFolder: g.isFolder };
  }

  activityOf(path: string): FileActivity | undefined {
    return this.activity[path];
  }

  /** Called on resize. Same name as Floor2D so main.ts can treat both alike. */
  relayout(): void {
    this.resize();
    this.wake(0);
  }

  /** Fit the whole graph, from a pleasant three-quarter angle. */
  overview(animate: boolean): void {
    if (!this.graph) return;
    this.fit(null, new THREE.Vector3(0.55, 0.42, 1).normalize(), animate);
  }

  /** Frame only what the agent touched in this change set (key F). */
  fitWorkingSet(): void {
    const g = this.graph;
    if (!g) return;
    const ids = new Set<number>();
    for (const path of Object.keys(this.activity)) {
      const i = nodeFor(g, path);
      if (i !== undefined) ids.add(i);
    }
    if (ids.size === 0) return this.overview(true);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.fit([...ids], dir, true, ids.size === 1 ? 12 : 4);
  }

  /**
   * Place the camera along `dir` so every given node (all when null) is on screen.
   * Uses the real projected extents, not a bounding sphere: spheres around a branching tree
   * are mostly empty, and would leave the graph tiny in the middle of the panel.
   */
  private fit(ids: number[] | null, dir: THREE.Vector3, animate: boolean, pad = 0): void {
    const P = this.morph ? this.morph.to : this.pos;
    const n = ids ? ids.length : P.length / 3;
    if (n === 0) return;
    const at = (k: number) => (ids ? ids[k] : k) * 3;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < n; k++) {
      const o = at(k);
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], P[o + a]);
        hi[a] = Math.max(hi[a], P[o + a]);
      }
    }
    const c = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    const up = Math.abs(dir.y) > 0.99 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, dir).normalize();
    const camUp = new THREE.Vector3().crossVectors(dir, right);
    const tv = Math.tan(((FOV * Math.PI) / 180) / 2);
    const th = tv * this.camera.aspect;
    const q = new THREE.Vector3();
    let dist = 1;
    for (let k = 0; k < n; k++) {
      const o = at(k);
      q.set(P[o] - c.x, P[o + 1] - c.y, P[o + 2] - c.z);
      const along = q.dot(dir);
      const need = along + Math.max((Math.abs(q.dot(right)) + pad) / th, (Math.abs(q.dot(camUp)) + pad) / tv);
      dist = Math.max(dist, need);
    }
    dist *= 1.08; // a little margin for labels
    this.flyTo(c, c.clone().addScaledVector(dir, dist), animate);
  }

  /** Fly to a folder (fit its subtree) or a file (close up). */
  focus(path: string): void {
    const i = this.graph?.index.get(path);
    if (i === undefined || !this.graph) return;
    const g = this.graph.nodes[i];
    const target = this.nodePos(i);
    const r = g.isFolder ? Math.max(g.radius, 3) : 4;
    const dist = (r / Math.sin(((FOV * Math.PI) / 180) / 2)) * 1.1;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.flyTo(target, target.clone().addScaledVector(dir, dist), true);
  }

  // ---------- building geometry ----------

  private paintNodes(): void {
    const g = this.graph!;
    const t = this.theme;
    const c = new THREE.Color();
    g.nodes.forEach((n, i) => {
      if (n.isFolder) {
        this.sizes[i] = n.depth === 0 ? 6 : Math.min(7, 2.4 + 0.7 * Math.log2(1 + n.files));
      } else this.sizes[i] = FILE_SIZE;
      branchColor(n.branch, g.branches, n.isFolder, t.light, c);
      this.colors.set([c.r, c.g, c.b], i * 3);
    });
  }

  private buildNodeGeometry(): void {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.nodes.geometry.dispose();
    this.nodes.geometry = geo;
  }

  private buildEdgeGeometry(): void {
    const g = this.graph!;
    const n = g.nodes.length;
    this.edgeStart = new Int32Array(n);
    this.edgeCount = new Int32Array(n);
    let segs = 0;
    for (let i = 0; i < n; i++) {
      const node = g.nodes[i];
      if (node.parent < 0) continue;
      this.edgeStart[i] = segs;
      this.edgeCount[i] = node.isFolder ? CURVE_SEGMENTS : 1;
      segs += this.edgeCount[i];
    }
    const positions = new Float32Array(segs * 6);
    const colors = new Float32Array(segs * 6);
    const fileEdge = this.theme.light ? 0.75 : 0.55; // spokes stay quieter than branches
    for (let i = 0; i < n; i++) {
      const node = g.nodes[i];
      if (node.parent < 0) continue;
      const k = node.isFolder ? 1 : fileEdge;
      const p = node.parent;
      for (let s = 0; s < this.edgeCount[i]; s++) {
        const o = (this.edgeStart[i] + s) * 6;
        for (let e = 0; e < 2; e++) {
          // Blend from the parent's color to the child's along the edge.
          const src = e === 0 && s === 0 ? p : i;
          colors[o + e * 3] = this.colors[src * 3] * k;
          colors[o + e * 3 + 1] = this.colors[src * 3 + 1] * k;
          colors[o + e * 3 + 2] = this.colors[src * 3 + 2] * k;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    this.edges.geometry.dispose();
    this.edges.geometry = geo;
    this.writeEdgePositions();
  }

  /** Edge vertices from the current node positions (re-run every frame while morphing). */
  private writeEdgePositions(): void {
    const g = this.graph!;
    const attr = this.edges.geometry.getAttribute('position') as THREE.BufferAttribute;
    const out = attr.array as Float32Array;
    const P = this.pos;
    for (let i = 0; i < g.nodes.length; i++) {
      const node = g.nodes[i];
      if (node.parent < 0) continue;
      const p = node.parent;
      const ax = P[p * 3], ay = P[p * 3 + 1], az = P[p * 3 + 2];
      const bx = P[i * 3], by = P[i * 3 + 1], bz = P[i * 3 + 2];
      let o = this.edgeStart[i] * 6;
      if (!node.isFolder) {
        out.set([ax, ay, az, bx, by, bz], o);
        continue;
      }
      // Quadratic curve that leaves the parent along the parent's own growth direction:
      // branches bend like a plant instead of meeting at sharp angles.
      const par = g.nodes[p];
      const len = Math.hypot(bx - ax, by - ay, bz - az) * 0.5;
      const dx = par.parent < 0 ? node.dx : par.dx;
      const dy = par.parent < 0 ? node.dy : par.dy;
      const dz = par.parent < 0 ? node.dz : par.dz;
      const cx = ax + dx * len, cy = ay + dy * len, cz = az + dz * len;
      let px = ax, py = ay, pz = az;
      for (let s = 1; s <= CURVE_SEGMENTS; s++) {
        const t = s / CURVE_SEGMENTS;
        const u = 1 - t;
        const x = u * u * ax + 2 * u * t * cx + t * t * bx;
        const y = u * u * ay + 2 * u * t * cy + t * t * by;
        const z = u * u * az + 2 * u * t * cz + t * t * bz;
        out[o++] = px; out[o++] = py; out[o++] = pz;
        out[o++] = x; out[o++] = y; out[o++] = z;
        px = x; py = y; pz = z;
      }
    }
    attr.needsUpdate = true;
  }

  /** Stars, lit branches and labels for the current activity. Cheap: a few hundred entries. */
  private rebuildActivity(): void {
    const g = this.graph;
    if (!g) return;
    const entries = Object.entries(this.activity).sort((a, b) => a[1].step - b[1].step);
    const busy = entries.length > 0;
    // Glow adds up: a 10,000-file repo would blow out to white, so big graphs start dimmer.
    const density = Math.min(1, 2.4 / Math.log10(g.nodes.length + 10));
    this.nodeMat.uniforms.uDim.value = density * (busy ? 0.6 : 1);
    this.edgeMat.uniforms.uOpacity.value = busy ? (this.theme.light ? 0.3 : 0.28) : this.theme.light ? 0.45 : 0.45;

    // Lit branches: every edge from the root down to a touched file, colored by the most recent
    // file that passes through it.
    const edgeColor = new Map<number, THREE.Color>();
    const stars: { i: number; color: THREE.Color; size: number; pulse: number }[] = [];
    for (const [path, act] of entries) {
      const i = nodeFor(g, path);
      if (i === undefined) continue;
      const color = this.theme.state[act.state];
      for (let k = i; k > 0; k = g.nodes[k].parent) edgeColor.set(k, color);
      const own = g.index.get(path) === i;
      const size = (own ? FILE_SIZE : 3) * (1.4 + Math.min(1.4, Math.log2(1 + act.lines) * 0.2));
      stars.push({ i, color, size: act.state === 'deleted' ? size * 0.7 : size, pulse: path === this.latest ? 1 : 0 });
    }
    // The file open in the editor: a white star, so "where am I" and "where is the agent" coexist.
    const ai = this.activePath ? g.index.get(this.activePath) : undefined;
    if (ai !== undefined) stars.push({ i: ai, color: this.theme.fg, size: FILE_SIZE * 1.2, pulse: 0 });

    // Lit edges
    let segs = 0;
    for (const k of edgeColor.keys()) segs += this.edgeCount[k];
    const lp = new Float32Array(segs * 6);
    const lc = new Float32Array(segs * 6);
    const ep = (this.edges.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    let o = 0;
    for (const [k, color] of edgeColor) {
      const from = this.edgeStart[k] * 6;
      const len = this.edgeCount[k] * 6;
      lp.set(ep.subarray(from, from + len), o);
      for (let v = 0; v < len; v += 3) lc.set([color.r, color.g, color.b], o + v);
      o += len;
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    lg.setAttribute('aColor', new THREE.BufferAttribute(lc, 3));
    this.lit.geometry.dispose();
    this.lit.geometry = lg;
    this.litEdges = [...edgeColor.keys()];

    // Stars
    const sp = new Float32Array(stars.length * 3);
    const sc = new Float32Array(stars.length * 3);
    const ss = new Float32Array(stars.length);
    const pulse = new Float32Array(stars.length);
    stars.forEach((s, j) => {
      sp.set(this.pos.subarray(s.i * 3, s.i * 3 + 3), j * 3);
      sc.set([s.color.r, s.color.g, s.color.b], j * 3);
      ss[j] = s.size;
      pulse[j] = s.pulse;
    });
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    sg.setAttribute('aColor', new THREE.BufferAttribute(sc, 3));
    sg.setAttribute('aSize', new THREE.BufferAttribute(ss, 1));
    sg.setAttribute('aPulse', new THREE.BufferAttribute(pulse, 1));
    this.stars.geometry.dispose();
    this.stars.geometry = sg;
    this.starNodes = stars.map((s) => s.i);
  }

  private litEdges: number[] = [];

  /** Positions-only refresh of the small layers while the layout morphs. */
  private refreshDynamic(): void {
    const ep = (this.edges.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const la = this.lit.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (la) {
      let o = 0;
      for (const k of this.litEdges) {
        const from = this.edgeStart[k] * 6;
        const len = this.edgeCount[k] * 6;
        (la.array as Float32Array).set(ep.subarray(from, from + len), o);
        o += len;
      }
      la.needsUpdate = true;
    }
    const sa = this.stars.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (sa) {
      this.starNodes.forEach((i, j) => (sa.array as Float32Array).set(this.pos.subarray(i * 3, i * 3 + 3), j * 3));
      sa.needsUpdate = true;
    }
    this.buildHoverLine();
  }

  private buildTrail(): void {
    const g = this.graph;
    if (!g) return;
    const points: TrailPoint[] = [];
    for (const s of this.trailSteps) {
      const i = nodeFor(g, s.path);
      if (i === undefined) continue;
      const state: FileState =
        s.action === 'read' ? 'read' : s.action === 'create' ? 'created' : s.action === 'delete' ? 'deleted' : 'edited';
      points.push({ pos: this.nodePos(i), color: this.theme.state[state], ripple: s.action !== 'read' });
    }
    this.trail.setPoints(points, new THREE.Vector3(), g.radius);
  }

  /** Highlight the hovered node's ancestry: "this file lives in lib → features → booking". */
  private buildHoverLine(): void {
    const g = this.graph;
    const geo = new THREE.BufferGeometry();
    if (g && this.hover > 0) {
      const ep = (this.edges.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
      const chain: number[] = [];
      for (let k = this.hover; k > 0; k = g.nodes[k].parent) chain.push(k);
      const total = chain.reduce((s, k) => s + this.edgeCount[k] * 6, 0);
      const p = new Float32Array(total);
      const c = new Float32Array(total).fill(this.theme.light ? 0.15 : 1);
      let o = 0;
      for (const k of chain) {
        const from = this.edgeStart[k] * 6;
        const len = this.edgeCount[k] * 6;
        p.set(ep.subarray(from, from + len), o);
        o += len;
      }
      geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(c, 3));
    }
    this.hoverLine.geometry.dispose();
    this.hoverLine.geometry = geo;
  }

  // ---------- frame loop ----------

  /** Keep rendering for at least `ms` more milliseconds (0 = just one frame). */
  private wake(ms: number): void {
    this.awakeUntil = Math.max(this.awakeUntil, performance.now() + ms);
    if (!this.running && this.canvas.clientWidth > 0) {
      this.running = true;
      requestAnimationFrame(this.frame);
    }
  }

  private readonly frame = (): void => {
    if (document.hidden || this.canvas.clientWidth === 0) {
      this.running = false; // resumes on visibilitychange or the next wake
      return;
    }
    const now = performance.now();
    const time = this.clock.getElapsedTime();
    let moving = false;

    if (this.morph) {
      const t = Math.min(1, (now - this.morph.start) / MORPH_MS);
      const e = easeInOut(t);
      const { from, to } = this.morph;
      for (let i = 0; i < to.length; i++) this.pos[i] = from[i] + (to[i] - from[i]) * e;
      (this.nodes.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      this.writeEdgePositions();
      this.refreshDynamic();
      if (t >= 1) {
        this.morph = null;
        this.buildTrail(); // trail anchors follow the final layout
        this.trail.show(this.shown, false, now);
      } else moving = true;
    }

    if (this.fly) {
      const t = Math.min(1, (now - this.fly.start) / FLY_MS);
      const e = easeInOut(t);
      this.controls.target.lerpVectors(this.fly.fromT, this.fly.toT, e);
      this.camera.position.lerpVectors(this.fly.fromP, this.fly.toP, e);
      if (t >= 1) this.fly = null;
      else moving = true;
    }

    if (this.controls.update()) moving = true;
    if (this.trail.update(now, time, this.camera)) moving = true;
    this.starMat.uniforms.uTime.value = time;
    this.updateFog();
    this.renderer.render(this.scene, this.camera);
    this.renderLabels();

    if (moving) this.awakeUntil = Math.max(this.awakeUntil, now + 50);
    if (now < this.awakeUntil) requestAnimationFrame(this.frame);
    else this.running = false;
  };

  private updateFog(): void {
    const d = this.camera.position.distanceTo(this.controls.target);
    // The fade band scales with zoom, but never shrinks below ~25 units: when zoomed into one
    // folder, its neighbours should stay visible as context, not vanish into the fog.
    const r = Math.min(this.graph?.radius ?? 50, Math.max(d * 2.5, 25));
    const near = Math.max(0, d - r * 0.6);
    const far = d + r;
    for (const m of [this.nodeMat, this.edgeMat, this.litMat]) {
      m.uniforms.uNear.value = near;
      m.uniforms.uFar.value = far;
    }
  }

  private resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    const r = this.graph?.radius ?? 100;
    this.camera.near = Math.max(0.05, r * 0.0004);
    this.camera.far = r * 30 + 100;
    this.camera.updateProjectionMatrix();
    const px = this.renderer.getPixelRatio();
    const scale = (h * px) / (2 * Math.tan(((FOV * Math.PI) / 180) / 2));
    this.nodeMat.uniforms.uScale.value = scale;
    this.starMat.uniforms.uScale.value = scale;
    this.starMat.uniforms.uPx.value = px;
    this.trail.setPixelRatio(px);
  }

  // ---------- camera ----------

  private flyTo(target: THREE.Vector3, position: THREE.Vector3, animate: boolean): void {
    if (!animate) {
      this.fly = null;
      this.controls.target.copy(target);
      this.camera.position.copy(position);
      this.controls.update();
      this.wake(0);
      return;
    }
    this.fly = {
      fromT: this.controls.target.clone(),
      toT: target,
      fromP: this.camera.position.clone(),
      toP: position,
      start: performance.now(),
    };
    this.wake(FLY_MS + 50);
  }

  /** Glide the view centre to the agent's new file, keeping the user's angle and zoom. */
  private followTo(path: string): void {
    if (performance.now() - this.lastUserInput < 4000) return; // the user is looking at something
    const i = this.graph ? nodeFor(this.graph, path) : undefined;
    if (i === undefined) return;
    const target = this.nodePos(i);
    const offset = this.camera.position.clone().sub(this.controls.target);
    this.flyTo(target, target.clone().add(offset), true);
  }

  private onClick(e: MouseEvent): void {
    if (this.downAt && Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 5) return; // was a drag
    const hit = this.hitTest(e.offsetX, e.offsetY);
    if (!hit) return;
    if (hit.isFolder) this.focus(hit.path);
    else this.onOpen(hit.path);
  }

  // ---------- picking ----------

  /**
   * Runs just before OrbitControls handles a wheel step (capture phase on the same element).
   * Slides the orbit centre along the current view axis to the depth of the node nearest the
   * mouse. The view does not move (same direction, same camera), but the zoom step is now a
   * fraction of the distance to *that* node, and later orbiting pivots around it.
   */
  private anchorZoom(x: number, y: number): void {
    const i = this.pick(x, y, ZOOM_ANCHOR_PX, false);
    if (i < 0) return; // empty space: keep the current depth, still zooms along the mouse ray
    this.camera.updateMatrixWorld();
    const forward = new THREE.Vector3(0, 0, -1).transformDirection(this.camera.matrixWorld);
    const node = new THREE.Vector3(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
    const depth = node.sub(this.camera.position).dot(forward);
    if (depth <= this.camera.near * 4) return; // already at it
    this.controls.target.copy(this.camera.position).addScaledVector(forward, depth);
  }

  /**
   * Nearest node under the pointer, in screen space. Stars win over plain dots unless `stars`
   * is false. `minPx` is the hit radius for small dots (bigger = more forgiving).
   */
  private pick(x: number, y: number, minPx = 4, stars = true): number {
    if (!this.graph) return -1;
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const cssScale = H / (2 * Math.tan(((FOV * Math.PI) / 180) / 2));
    const test = (i: number, size: number, minPx: number): number => {
      const px = this.pos[i * 3], py = this.pos[i * 3 + 1], pz = this.pos[i * 3 + 2];
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (w <= 0) return Infinity;
      const sx = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w + 1) * 0.5 * W;
      const sy = (1 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w) * 0.5 * H;
      const r = Math.max(minPx, (size * cssScale) / w / 2);
      const d2 = (sx - x) ** 2 + (sy - y) ** 2;
      return d2 <= r * r ? d2 / (r * r) + w * 1e-6 : Infinity;
    };
    if (stars) {
      for (const i of this.starNodes) {
        if (test(i, FILE_SIZE * 1.5, Math.max(8, minPx)) < Infinity) return i;
      }
    }
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < this.graph.nodes.length; i++) {
      const s = test(i, this.sizes[i] * 0.5, minPx);
      if (s < bestScore) {
        bestScore = s;
        best = i;
      }
    }
    return best;
  }

  // ---------- labels ----------

  private renderLabels(): void {
    const g = this.graph;
    if (!g) return;
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const cam = this.camera;
    const cssScale = H / (2 * Math.tan(((FOV * Math.PI) / 180) / 2));
    const v = new THREE.Vector3();
    const project = (i: number): { x: number; y: number; depth: number } | null => {
      v.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
      const depth = -v.clone().applyMatrix4(cam.matrixWorldInverse).z;
      if (depth <= 0) return null;
      v.project(cam);
      if (v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) return null;
      return { x: (v.x + 1) * 0.5 * W, y: (1 - v.y) * 0.5 * H, depth };
    };

    type Item = { x: number; y: number; w: number; kind: 'file' | 'folder'; text: string; badge?: string; sub?: string; color?: THREE.Color; now?: boolean; fade: number };
    const items: Item[] = [];
    const taken: { x: number; y: number; w: number }[] = [];
    const free = (x: number, y: number, w: number) =>
      !taken.some((t) => Math.abs(t.x - x) < (t.w + w) / 2 + 4 && Math.abs(t.y - y) < 18);

    // 1. Touched files, newest first (they win the space).
    const entries = Object.entries(this.activity).sort((a, b) => b[1].step - a[1].step);
    const changes = entries.filter(([, a]) => a.state !== 'read').slice(0, MAX_CHANGE_LABELS);
    const reads = entries.filter(([, a]) => a.state === 'read').slice(0, MAX_READ_LABELS);
    for (const [path, act] of [...changes, ...reads].sort((a, b) => b[1].step - a[1].step)) {
      const i = nodeFor(g, path);
      if (i === undefined) continue;
      const p = project(i);
      if (!p) continue;
      const text = basename(path);
      const sub = act.state === 'deleted' ? 'deleted' : act.lines > 0 ? `+${act.lines}` : '';
      const w = text.length * 6.6 + 26 + sub.length * 6;
      const y = p.y - 20;
      if (!free(p.x, y, w)) continue;
      taken.push({ x: p.x, y, w });
      items.push({ x: p.x, y, w, kind: 'file', text, badge: String(act.step), sub, color: this.theme.state[act.state], now: path === this.latest, fade: 1 });
    }

    // 2. Folders, biggest on screen first: zooming in reveals deeper names.
    const folders: { i: number; p: { x: number; y: number; depth: number }; px: number }[] = [];
    for (let i = 1; i < g.nodes.length; i++) {
      const n = g.nodes[i];
      if (!n.isFolder) continue;
      const p = project(i);
      if (!p) continue;
      const px = (n.radius * cssScale) / p.depth;
      if (px >= FOLDER_LABEL_PX || (n.depth === 1 && px >= FOLDER_LABEL_PX / 3)) folders.push({ i, p, px });
    }
    folders.sort((a, b) => b.px - a.px);
    for (const f of folders) {
      if (items.length >= MAX_FOLDER_LABELS + MAX_CHANGE_LABELS) break;
      const text = g.nodes[f.i].name;
      const w = text.length * 6.6 + 8;
      const y = f.p.y + 12;
      if (!free(f.p.x, y, w)) continue;
      taken.push({ x: f.p.x, y, w });
      items.push({ x: f.p.x, y, w, kind: 'folder', text, fade: Math.min(1, f.px / (FOLDER_LABEL_PX * 2)) });
    }

    // Reuse DOM nodes: no layout thrash, no garbage per frame.
    items.forEach((it, k) => {
      let el = this.labelPool[k];
      if (!el) {
        el = document.createElement('div');
        el.className = 'lbl';
        el.append(document.createElement('b'), document.createElement('span'), document.createElement('i'));
        this.labels.append(el);
        this.labelPool.push(el);
      }
      const [badge, name, sub] = el.children as unknown as [HTMLElement, HTMLElement, HTMLElement];
      const cls = `lbl ${it.kind}${it.now ? ' now' : ''}`;
      if (el.className !== cls) el.className = cls;
      if (name.textContent !== it.text) name.textContent = it.text;
      badge.textContent = it.badge ?? '';
      sub.textContent = it.sub ?? '';
      const color = it.color ? `#${it.color.getHexString()}` : '';
      if (badge.style.background !== color) badge.style.background = color;
      el.style.borderColor = color;
      el.style.opacity = String(0.35 + 0.65 * it.fade);
      el.style.transform = `translate(${Math.round(it.x)}px, ${Math.round(it.y)}px) translate(-50%, -50%)`;
      el.style.display = '';
    });
    for (let k = items.length; k < this.labelPool.length; k++) this.labelPool[k].style.display = 'none';
  }

  // ---------- theme ----------

  private retheme(): void {
    const next = readTheme();
    if (next.light !== this.theme.light) {
      const blending = next.light ? THREE.NormalBlending : THREE.AdditiveBlending;
      for (const m of [this.litMat, this.starMat]) {
        m.blending = blending;
        m.needsUpdate = true;
      }
    }
    this.theme = next;
    this.renderer.setClearColor(next.bg, 0); // transparent: the CSS backdrop shows through
    this.trail.setColor(next.agent);
    if (this.graph) {
      this.paintNodes();
      this.buildNodeGeometry();
      this.buildEdgeGeometry();
      this.rebuildActivity();
      this.buildTrail();
      this.trail.show(this.shown, false, performance.now());
    }
    this.wake(0);
  }

  private nodePos(i: number): THREE.Vector3 {
    const src = this.morph ? this.morph.to : this.pos;
    return new THREE.Vector3(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
  }

  /** Called once after construction. Separate so a failing WebGL context throws before anything else. */
  start(): void {
    this.renderer.setClearColor(this.theme.bg, 0);
    this.resize();
  }
}

// ---------- helpers ----------

function readTheme(): Theme {
  const css = getComputedStyle(document.body);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const color = (s: string, fallback: string) => {
    try {
      return new THREE.Color().setStyle(s.length ? s : fallback);
    } catch {
      return new THREE.Color(fallback);
    }
  };
  const light = document.body.classList.contains('vscode-light');
  return {
    light,
    bg: color(v('--vscode-editor-background', light ? '#ffffff' : '#1e1e1e'), '#1e1e1e'),
    fg: color(v('--vscode-foreground', light ? '#333' : '#ddd'), '#dddddd'),
    state: {
      read: color(v('--am-read', '#5aa9ff'), '#5aa9ff'),
      edited: color(v('--am-edited', '#ff9f43'), '#ff9f43'),
      created: color(v('--am-created', '#3ddc97'), '#3ddc97'),
      deleted: color(v('--am-deleted', '#ff5c6c'), '#ff5c6c'),
    },
    agent: color(v('--am-agent', '#c084fc'), '#c084fc'),
  };
}

/**
 * Each top-level folder gets its own soft hue (golden-ratio spacing keeps neighbours distinct),
 * so "the teal branch is lib/" becomes a landmark. Low saturation: the state colors must win.
 */
function branchColor(branch: number, branches: number, isFolder: boolean, light: boolean, out: THREE.Color): void {
  if (branch < 0) {
    out.setHSL(0, 0, light ? 0.45 : isFolder ? 0.85 : 0.62);
    return;
  }
  // A cool band only (teal → indigo): warm hues would read as "edited" or "deleted", and the
  // state colors must always win. Branches differ gently; the labels do the naming.
  const h = 0.45 + ((branch * 0.618034) % 1) * 0.17;
  const s = branches > 0 ? (isFolder ? 0.32 : 0.2) : 0;
  out.setHSL(h, s, light ? (isFolder ? 0.38 : 0.5) : isFolder ? 0.7 : 0.55);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
