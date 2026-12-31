// 剖面切口（v0.11.1）：算出一個平面切過一個容器（群組／元件）時的封閉輪廓，補成實心的面。
// 載入時算一次（每個剖面），之後每幀只是多畫幾個網格。不用模板緩衝（stencil）補面：
// SketchUp 的面常常沒有封閉，stencil 會漏得整個畫面都是，而且每幀要把模型多畫兩次。
//
// 規則照 SketchUp 實測（test/cut_model_runner.rb 的 cut_*.png）：
// - 每個容器自己算，只補封閉的輪廓；沒封閉的只畫切線。
// - 環形牆：牆填滿、中間的房間留空。好幾段牆拼在一起（中間有隔開的面）也一樣。
// - 隔開的面怎麼分辨哪一塊是牆、哪一塊是房間：看每條切線兩側，面的正面朝哪一邊（正面朝外＝裡面是實心）。
import { ShapeUtils, Vector2 } from './lib/three.module.min.js';

const SNAP = 2e-4; // 公尺：同一個點從不同三角形算出來差一點點，合成同一個
const MAX_COMPONENTS = 3000;

// frame：{ o:[3], u:[3], v:[3], n:[3], d }，世界座標；n 指向留下來的那一側，點 p 到平面＝ n·p + d
// center：模型中心。原點放在平面上離模型最近的地方，離世界原點很遠的模型（1.4 km）才不會有誤差
export function makeFrame(plane, center) {
  const n = [plane.normal.x, plane.normal.y, plane.normal.z];
  const a = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  let u = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]];
  const l = Math.hypot(...u);
  u = u.map((x) => x / l);
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const c = [center.x, center.y, center.z];
  const h = n[0] * c[0] + n[1] * c[1] + n[2] * c[2] + plane.constant;
  return { n, u, v, d: plane.constant, o: c.map((x, i) => x - n[i] * h) };
}

// 把一個網格被平面切到的線段加進 out：[x0, y0, x1, y1]，方向＝左邊是實心側（面的背面）
export function cutMesh(geo, matrix, frame, out) {
  const e = matrix.elements;
  const p = geo.attributes.position;
  const idx = geo.index ? geo.index.array : null;
  const count = idx ? idx.length : p.count;
  const { n, u, v, d, o } = frame;
  // 平面、座標軸換到網格自己的座標：每個頂點只要一次內積
  const row = (w) => [w[0] * e[0] + w[1] * e[1] + w[2] * e[2], w[0] * e[4] + w[1] * e[5] + w[2] * e[6], w[0] * e[8] + w[1] * e[9] + w[2] * e[10],
    w[0] * e[12] + w[1] * e[13] + w[2] * e[14]];
  const N = row(n); N[3] += d;
  const dot = (w) => w[0] * o[0] + w[1] * o[1] + w[2] * o[2];
  const U = row(u); U[3] -= dot(u);
  const V = row(v); V[3] -= dot(v);
  const flip = matrix.determinant() < 0; // 鏡射：三角形的繞行方向反過來
  const at = (w, i) => w[0] * p.getX(i) + w[1] * p.getY(i) + w[2] * p.getZ(i) + w[3];
  let dist = null;
  if (idx) { // 有索引：先算每個頂點的距離（共用的頂點只算一次）
    dist = new Float64Array(p.count);
    for (let i = 0; i < p.count; i++) dist[i] = at(N, i);
  }
  const D = (i) => { const x = dist ? dist[i] : at(N, i); return Math.abs(x) < 1e-7 ? 1e-7 : x; }; // 剛好在平面上的算留下來那側
  const pts = [0, 0, 0, 0, 0, 0];
  for (let t = 0; t < count; t += 3) {
    const a = idx ? idx[t] : t;
    const b = idx ? idx[t + 1] : t + 1;
    const c = idx ? idx[t + 2] : t + 2;
    const da = D(a);
    const db = D(b);
    const dc = D(c);
    if ((da > 0) === (db > 0) && (db > 0) === (dc > 0)) continue;
    let k = 0;
    const cross = (i, di, j, dj) => {
      if ((di > 0) === (dj > 0)) return;
      const s = di / (di - dj);
      const x0 = at(U, i); const y0 = at(V, i);
      pts[k++] = x0 + (at(U, j) - x0) * s;
      pts[k++] = y0 + (at(V, j) - y0) * s;
    };
    cross(a, da, b, db);
    cross(b, db, c, dc);
    cross(c, dc, a, da);
    // 三角形法線在平面上的分量
    const ax = at(U, a), ay = at(V, a), bx = at(U, b) - ax, by = at(V, b) - ay, cx = at(U, c) - ax, cy = at(V, c) - ay;
    const bz = db - da;
    const cz = dc - da;
    let nx = by * cz - bz * cy;
    let ny = bz * cx - bx * cz;
    if (flip) { nx = -nx; ny = -ny; }
    // 線段左邊＝(-ty, tx)。要讓左邊是背面（-法線）
    const tx = pts[2] - pts[0];
    const ty = pts[3] - pts[1];
    if (-ty * nx + tx * ny > 0) out.push(pts[2], pts[3], pts[0], pts[1]);
    else out.push(pts[0], pts[1], pts[2], pts[3]);
  }
}

function area2(loop, X, Y) {
  let s = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    s += X[a] * Y[b] - X[b] * Y[a];
  }
  return s / 2;
}
function inside(x, y, loop, X, Y) {
  let r = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i];
    const b = loop[j];
    if ((Y[a] > y) !== (Y[b] > y) && x < ((X[b] - X[a]) * (y - Y[a])) / (Y[b] - Y[a]) + X[a]) r = !r;
  }
  return r;
}

// 一個容器的切線 → 要填的多邊形：[{ pts: [[x, y]…], tris: [索引…] }]
// opts.fillInward：正面朝內的單一封閉輪廓要不要填（沒有厚度、從裡面畫的房間）。SketchUp 會填；
//   舊的瀏覽檔不知道使用者在 SketchUp 有沒有打開「填滿」，大的（> 4 m²）先不填，才不會把整個房間蓋住。
export function fillLoops(segs, opts = {}) {
  const X = [];
  const Y = [];
  const grid = new Map();
  const vert = (x, y) => {
    const gx = Math.floor(x / SNAP);
    const gy = Math.floor(y / SNAP);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = grid.get(`${gx + i},${gy + j}`);
      if (list) for (const k of list) if (Math.abs(X[k] - x) < SNAP && Math.abs(Y[k] - y) < SNAP) return k;
    }
    X.push(x);
    Y.push(y);
    const key = `${gx},${gy}`;
    const list = grid.get(key);
    if (list) list.push(X.length - 1); else grid.set(key, [X.length - 1]);
    return X.length - 1;
  };
  // 邊（不分方向）：fwd＝a→b 方向左邊是實心的長度，back＝b→a
  const edges = new Map();
  const adj = [];
  const link = (a, b) => { (adj[a] || (adj[a] = new Set())).add(b); (adj[b] || (adj[b] = new Set())).add(a); };
  for (let i = 0; i < segs.length; i += 4) {
    const a = vert(segs[i], segs[i + 1]);
    const b = vert(segs[i + 2], segs[i + 3]);
    if (a === b) continue;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    let e = edges.get(key);
    if (!e) { edges.set(key, (e = { fwd: 0, back: 0 })); link(a, b); }
    if (a < b) e.fwd++; else e.back++;
  }
  // 沒封閉的尾巴（只連到一條線的點）一路拿掉
  const queue = [];
  for (let i = 0; i < X.length; i++) if (adj[i] && adj[i].size === 1) queue.push(i);
  while (queue.length) {
    const i = queue.pop();
    if (!adj[i] || adj[i].size !== 1) continue;
    const [j] = adj[i];
    adj[i].clear();
    adj[j].delete(i);
    if (adj[j].size === 1) queue.push(j);
  }
  // 每個點周圍的邊照角度排好，沿著「左手邊」走出每一塊
  const order = adj.map((s, i) => (s && s.size ? [...s].sort((p, q) => Math.atan2(Y[p] - Y[i], X[p] - X[i]) - Math.atan2(Y[q] - Y[i], X[q] - X[i])) : []));
  const comp = new Int32Array(X.length).fill(-1);
  const comps = [];
  for (let i = 0; i < X.length; i++) {
    if (comp[i] >= 0 || !order[i].length) continue;
    const c = { faces: [], outer: null, parent: null, filled: false };
    const stack = [i];
    comp[i] = comps.length;
    while (stack.length) {
      const a = stack.pop();
      for (const b of order[a]) if (comp[b] < 0) { comp[b] = comps.length; stack.push(b); }
    }
    comps.push(c);
  }
  const seen = new Set();
  for (let a0 = 0; a0 < X.length; a0++) for (const b0 of order[a0]) {
    if (seen.has(`${a0},${b0}`)) continue;
    const loop = [];
    let a = a0;
    let b = b0;
    let inL = 0;
    let outL = 0;
    for (;;) {
      seen.add(`${a},${b}`);
      loop.push(a);
      const e = edges.get(a < b ? `${a},${b}` : `${b},${a}`);
      const len = Math.hypot(X[a] - X[b], Y[a] - Y[b]);
      if ((a < b ? e.fwd : e.back) > 0) inL += len;
      if ((a < b ? e.back : e.fwd) > 0) outL += len;
      const o = order[b];
      const next = o[(o.indexOf(a) - 1 + o.length) % o.length]; // 順時針的下一條＝左邊那一塊的邊界
      a = b;
      b = next;
      if (a === a0 && b === b0) break;
    }
    const ar = area2(loop, X, Y);
    const c = comps[comp[a0]];
    if (ar > 1e-8) c.faces.push({ loop, area: ar, inL, outL, holes: [], fill: false });
    else if (ar < -1e-8) c.outer = { loop, area: -ar, inL, outL };
  }
  const list = comps.filter((c) => c.outer && c.faces.length).sort((p, q) => q.outer.area - p.outer.area);
  for (const c of list) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of c.outer.loop) { x0 = Math.min(x0, X[i]); x1 = Math.max(x1, X[i]); y0 = Math.min(y0, Y[i]); y1 = Math.max(y1, Y[i]); }
    c.box = [x0, y0, x1, y1];
  }
  const nest = list.length <= MAX_COMPONENTS;
  const out = [];
  list.forEach((c, k) => {
    // 在哪一塊裡面（大的先處理，所以從後面往前找到的第一個就是最裡面的）
    let host = null;
    if (nest) {
      const i = c.outer.loop[0];
      for (let j = k - 1; j >= 0 && !host; j--) {
        const b = list[j].box;
        if (X[i] < b[0] || X[i] > b[2] || Y[i] < b[1] || Y[i] > b[3]) continue;
        host = list[j].faces.find((f) => inside(X[i], Y[i], f.loop, X, Y)) || null;
      }
    }
    if (host) host.holes.push(c.outer.loop);
    const inSolid = !!host && host.fill;
    // outer 是反方向走的：它的「左邊」是外面。外面是正面側＝正常；大部分反過來＝面都朝內
    const inward = c.outer.inL > c.outer.outL;
    if (c.faces.length === 1) {
      const f = c.faces[0];
      f.fill = !inSolid && !(inward && !opts.fillInward && f.area > 4);
    } else {
      const flip = inward && !inSolid;
      for (const f of c.faces) f.fill = flip ? f.outL >= f.inL : f.inL >= f.outL;
    }
  });
  for (const c of list) for (const f of c.faces) {
    if (!f.fill) continue;
    const V2 = (l) => l.map((i) => new Vector2(X[i], Y[i]));
    const contour = V2(f.loop);
    const holes = f.holes.map(V2);
    let tris;
    try { tris = ShapeUtils.triangulateShape(contour, holes); } catch (e) { continue; }
    if (tris.length) out.push({ pts: contour.concat(...holes).map((p) => [p.x, p.y]), tris: tris.flat() });
  }
  return out;
}
