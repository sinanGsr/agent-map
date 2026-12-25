// 3D layout of the workspace as a branching graph (a "balloon tree" grown in cones).
// Pure: no three.js, no DOM, so it is unit-tested and timed.
//
// Why not a force-directed layout? Forces are slow on 10,000 nodes, keep the CPU busy while they
// settle, and give a different picture every time. This layout is O(n), deterministic (same repo,
// same shape, so your mental map survives reloads), and still reads as an organic graph:
//  - a folder is a hub; its files sit around it on a sphere, like a dandelion head
//  - its sub-folders grow outwards in a cone, continuing the direction of the branch
//  - each sibling gets cone area in proportion to its own size, so big subtrees get room
import type { TreeNode } from '../src/shared/messages';

export interface GraphNode {
  path: string;
  name: string;
  isFolder: boolean;
  depth: number;
  /** Index of the parent node, -1 for the root. */
  parent: number;
  /** Which top-level folder this node grows from (gives each branch its hue). -1 = root level. */
  branch: number;
  x: number;
  y: number;
  z: number;
  /** Unit vector the branch grows along at this node (used to bend edges organically). */
  dx: number;
  dy: number;
  dz: number;
  /** Folders: bounding radius of the subtree. Files: 0. */
  radius: number;
  /** Folders: number of files below. Files: 1. */
  files: number;
}

export interface Graph {
  nodes: GraphNode[];
  index: Map<string, number>;
  /** Bounding radius of the whole graph around the origin. */
  radius: number;
  /** Number of top-level folders (= distinct branch hues). */
  branches: number;
}

/** Distance between neighbouring files on a folder's sphere, in world units. */
export const FILE_SPACING = 1.25;
const GAP = 1.6;
/** > 1 leaves empty space between sibling subtrees inside a cone. */
const PACK = 1.8;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

interface Measure {
  shell: number;
  theta: number;
  /** Sub-folders sorted largest first, with their distance from this folder and cone position. */
  subs: { node: TreeNode; dist: number; radius: number; cz: number }[];
  files: TreeNode[];
  /** Bounding radius in every direction. */
  radius: number;
  /**
   * How far the subtree reaches *backwards* (towards its parent). Sub-folders grow forward in a
   * cone, so this is much less than `radius`; the parent can sit this close without overlap.
   */
  back: number;
  count: number;
}

export function layoutGraph(root: TreeNode): Graph {
  const measures = new Map<TreeNode, Measure>();
  measure(root, true, measures);

  const nodes: GraphNode[] = [];
  const index = new Map<string, number>();
  const push = (n: GraphNode): number => {
    index.set(n.path, nodes.length);
    nodes.push(n);
    return nodes.length - 1;
  };

  // Top-down: every folder places its files on a sphere and its sub-folders in a cone.
  const stack: { node: TreeNode; x: number; y: number; z: number; d: Vec; depth: number; parent: number; branch: number }[] = [
    { node: root, x: 0, y: 0, z: 0, d: [0, 1, 0], depth: 0, parent: -1, branch: -1 },
  ];
  let branches = 0;
  while (stack.length) {
    const it = stack.pop()!;
    const m = measures.get(it.node)!;
    const self = push({
      path: it.node.path,
      name: it.node.name,
      isFolder: true,
      depth: it.depth,
      parent: it.parent,
      branch: it.branch,
      x: it.x,
      y: it.y,
      z: it.z,
      dx: it.d[0],
      dy: it.d[1],
      dz: it.d[2],
      radius: m.radius,
      files: m.count,
    });
    const [u, v, w] = basis(it.d);
    const spin = hash(it.node.path) * Math.PI * 2; // siblings do not all look alike

    // Files: evenly spread on a sphere (Fibonacci sphere) around the folder.
    const nf = m.files.length;
    for (let j = 0; j < nf; j++) {
      const f = m.files[j];
      const cz = 1 - (2 * (j + 0.5)) / nf;
      const r = Math.sqrt(Math.max(0, 1 - cz * cz));
      const a = j * GOLDEN + spin;
      const dir = combine(u, v, w, r * Math.cos(a), r * Math.sin(a), cz);
      push({
        path: f.path,
        name: f.name,
        isFolder: false,
        depth: it.depth + 1,
        parent: self,
        branch: it.branch,
        x: it.x + dir[0] * m.shell,
        y: it.y + dir[1] * m.shell,
        z: it.z + dir[2] * m.shell,
        dx: dir[0],
        dy: dir[1],
        dz: dir[2],
        radius: 0,
        files: 1,
      });
    }

    // Sub-folders: inside a cone around the growth direction. Each child gets a band of the cone
    // proportional to its area (radius²), placed along a golden-angle spiral.
    m.subs.forEach((c, i) => {
      const cz = c.cz;
      const r = Math.sqrt(Math.max(0, 1 - cz * cz));
      const a = i * GOLDEN + spin;
      const dir = combine(u, v, w, r * Math.cos(a), r * Math.sin(a), cz);
      stack.push({
        node: c.node,
        x: it.x + dir[0] * c.dist,
        y: it.y + dir[1] * c.dist,
        z: it.z + dir[2] * c.dist,
        d: dir,
        depth: it.depth + 1,
        parent: self,
        branch: it.depth === 0 ? branches++ : it.branch,
      });
    });
  }

  return { nodes, index, radius: measures.get(root)!.radius, branches };
}

/** Bottom-up: how much room each folder's subtree needs. */
function measure(node: TreeNode, isRoot: boolean, out: Map<TreeNode, Measure>): Measure {
  const files: TreeNode[] = [];
  const folders: TreeNode[] = [];
  for (const c of node.children ?? []) (c.children ? folders : files).push(c);
  // Stable order (the tree comes from a file list whose order can vary).
  files.sort((a, b) => (a.path < b.path ? -1 : 1));

  // Shell radius so that files are ~FILE_SPACING apart: 4πr² ≈ n · spacing².
  const shell = files.length ? Math.max(1.4, FILE_SPACING * Math.sqrt(files.length / (4 * Math.PI))) : 0.8;
  const subs = folders
    .map((f) => ({ node: f, m: measure(f, false, out) }))
    .sort((a, b) => b.m.radius - a.m.radius || (a.node.path < b.node.path ? -1 : 1));

  // The root spreads over the full sphere; deeper folders fan out in a cone that widens with more children.
  const theta = isRoot ? Math.PI : clamp(0.55 + 0.1 * subs.length, 0.7, 1.35);
  const solid = 2 * Math.PI * (1 - Math.cos(theta));
  const disks = subs.reduce((s, c) => s + Math.PI * c.m.radius * c.m.radius, 0);
  const capDist = Math.sqrt((PACK * disks) / solid);

  // Each child gets a band of the cone proportional to its area (radius²): big subtrees get room.
  const total = subs.reduce((s, c) => s + c.m.radius * c.m.radius, 0) || 1;
  const capCos = Math.cos(theta);
  let cum = 0;
  let radius = shell;
  let back = shell;
  let count = files.length;
  const placed = subs.map((c) => {
    const area = c.m.radius * c.m.radius;
    // A lone child barely bends: the branch continues almost straight.
    const t = ((cum + area / 2) / total) * (subs.length === 1 ? 0.25 : 1);
    cum += area;
    const cz = 1 - (1 - capCos) * t;
    // Close enough that only the child's backward reach must clear our file shell.
    const dist = Math.max(capDist, shell + c.m.back + GAP);
    radius = Math.max(radius, dist + c.m.radius);
    // Reach towards our own parent: the child's sphere, shifted forward by its cone position.
    back = Math.max(back, c.m.radius - cz * dist);
    count += c.m.count;
    return { node: c.node, dist, radius: c.m.radius, cz };
  });

  const m: Measure = { shell, theta, subs: placed, files, radius, back, count };
  out.set(node, m);
  return m;
}

type Vec = [number, number, number];

/** Orthonormal frame (u, v, w) with w = d. */
function basis(d: Vec): [Vec, Vec, Vec] {
  const helper: Vec = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(helper, d));
  const v = cross(d, u);
  return [u, v, d];
}

function combine(u: Vec, v: Vec, w: Vec, a: number, b: number, c: number): Vec {
  return normalize([
    u[0] * a + v[0] * b + w[0] * c,
    u[1] * a + v[1] * b + w[1] * c,
    u[2] * a + v[2] * b + w[2] * c,
  ]);
}

function cross(a: Vec, b: Vec): Vec {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec): Vec {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Deterministic hash of a string to [0, 1). */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** The node that stands for `path`: the file itself, or else its nearest laid-out folder. */
export function nodeFor(graph: Graph, path: string): number | undefined {
  const own = graph.index.get(path);
  if (own !== undefined) return own;
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    const hit = graph.index.get(path.slice(0, i));
    if (hit !== undefined) return hit;
  }
  return graph.nodes.length ? 0 : undefined;
}
