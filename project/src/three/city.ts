import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Collider } from "./kit";
import KARACHI_CORE from "./karachiTiles.json";

/* ============================================================================
 * REAL KARACHI — the whole city streamed from live OpenStreetMap data.
 * Everything is placed with exact real-world metre coordinates centred on
 * Frere Hall (Bagh-e-Jinnah, Saddar), so every road, building, shop & park
 * sits at its true position with true distances. The city core is BUNDLED
 * (real OSM data shipped inside the app — instant city on first load) and
 * everything beyond keeps streaming live from Overpass, cached in the
 * browser, so exploring builds up a huge locally-cached real world.
 * ========================================================================== */

/** Frere Hall's exact real-world coordinates (Saddar, Karachi). */
export const FRERE_HALL_LAT = 24.85695;
export const FRERE_HALL_LON = 67.03305;

const K = Math.PI / 180;
const EARTH_R = 6378137;
const M_PER_DEG_LAT = EARTH_R * K;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos(FRERE_HALL_LAT * K);

/** lat/lon → world metres (north = -z). Exact for the whole city scale. */
export const toWorld = (lat: number, lon: number): [number, number] => [
  (lon - FRERE_HALL_LON) * M_PER_DEG_LON,
  -(lat - FRERE_HALL_LAT) * M_PER_DEG_LAT,
];

export const TILE = 600; // metres per streamed tile

/** The hand-built Frere Hall Park core: OSM elements inside are skipped. */
const PARK_MASK = { minX: -185, maxX: 185, minZ: -155, maxZ: 130 };
const inMask = (x: number, z: number) => x > PARK_MASK.minX && x < PARK_MASK.maxX && z > PARK_MASK.minZ && z < PARK_MASK.maxZ;

/* ---------------- spatial collider grid for the streamed city ---------------- */

export class ColliderGrid {
  private cells = new Map<string, Collider[]>();
  private key(cx: number, cz: number) { return cx + "," + cz; }
  private cellsOf(c: Collider): string[] {
    const minX = c.kind === "box" ? c.minX : c.x - c.r;
    const maxX = c.kind === "box" ? c.maxX : c.x + c.r;
    const minZ = c.kind === "box" ? c.minZ : c.z - c.r;
    const maxZ = c.kind === "box" ? c.maxZ : c.z + c.r;
    const keys: string[] = [];
    for (let cx = Math.floor(minX / 60); cx <= Math.floor(maxX / 60); cx++)
      for (let cz = Math.floor(minZ / 60); cz <= Math.floor(maxZ / 60); cz++)
        keys.push(this.key(cx, cz));
    return keys;
  }
  add(c: Collider) {
    for (const k of this.cellsOf(c)) {
      let arr = this.cells.get(k);
      if (!arr) { arr = []; this.cells.set(k, arr); }
      arr.push(c);
    }
  }
  remove(c: Collider) {
    for (const k of this.cellsOf(c)) {
      const arr = this.cells.get(k);
      if (!arr) continue;
      const i = arr.indexOf(c);
      if (i >= 0) arr.splice(i, 1);
    }
  }
  query(x: number, z: number, r: number, out: Collider[]): Collider[] {
    out.length = 0;
    const c0x = Math.floor((x - r) / 60), c1x = Math.floor((x + r) / 60);
    const c0z = Math.floor((z - r) / 60), c1z = Math.floor((z + r) / 60);
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++) {
        const arr = this.cells.get(this.key(cx, cz));
        if (arr) for (const c of arr) if (!out.includes(c)) out.push(c);
      }
    return out;
  }
}

/* ---------------- OSM data fetching (Overpass API, cached in IndexedDB) ---------------- */

const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

/**
 * Slim element shipped/streamed per tile:
 * [type("w"=way / "n"=node), osmId, flatGeom[x0,z0,x1,z1,...] (already world metres), keptTags]
 */
export type SlimEl = [string, number, number[], Record<string, string>];

const TAG_KEEP = [
  "name", "building", "highway", "leisure", "shop", "amenity", "tourism",
  "craft", "office", "landuse", "natural", "waterway", "man_made", "sport",
  "religion", "building:levels", "height", "bridge", "tunnel", "layer",
  "width", "lanes",
];

interface OsmNode { lat: number; lon: number }
interface OsmEl {
  type: "node" | "way";
  id: number;
  lat?: number;
  lon?: number;
  geometry?: (OsmNode | null)[];
  tags?: Record<string, string>;
}

/** Convert a raw Overpass element (lat/lon) into the slim world-metre form. */
function toSlim(el: OsmEl): SlimEl | null {
  const g: number[] = [];
  if (el.type === "node") {
    if (el.lat == null || el.lon == null) return null;
    const [x, z] = toWorld(el.lat, el.lon);
    g.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10);
  } else {
    if (!el.geometry) return null;
    for (const p of el.geometry) {
      if (!p) continue;
      const [x, z] = toWorld(p.lat, p.lon);
      const lx = Math.round(x * 10) / 10, lz = Math.round(z * 10) / 10;
      const n = g.length;
      if (n >= 2 && Math.abs(lx - g[n - 2]) < 0.4 && Math.abs(lz - g[n - 1]) < 0.4) continue;
      g.push(lx, lz);
    }
    if (g.length < 4) return null;
  }
  const tg: Record<string, string> = {};
  if (el.tags) for (const k of TAG_KEEP) if (el.tags[k] !== undefined) tg[k] = el.tags[k];
  if (!Object.keys(tg).length) return null;
  return [el.type === "way" ? "w" : "n", el.id, g, tg];
}

/** Bundled real OSM core tiles (auto-fetched from Overpass at build time). */
const CORE = KARACHI_CORE as unknown as Record<string, SlimEl[]>;

function idbOpen(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const req = indexedDB.open("karachi-osm", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("tiles");
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(null);
    } catch { res(null); }
  });
}

async function cacheGet(key: string): Promise<any | null> {
  const db = await idbOpen();
  if (!db) return null;
  return new Promise((res) => {
    try {
      const t = db.transaction("tiles").objectStore("tiles").get(key);
      t.onsuccess = () => res(t.result ?? null);
      t.onerror = () => res(null);
    } catch { res(null); }
  });
}

async function cacheSet(key: string, val: any) {
  const db = await idbOpen();
  if (!db) return;
  try {
    const t = db.transaction("tiles", "readwrite");
    t.objectStore("tiles").put(val, key);
  } catch { /* cache is best-effort */ }
}

async function overpassFetch(s: number, w: number, n: number, e: number): Promise<any> {
  const bbox = `${s},${w},${n},${e}`;
  const q =
    `[out:json][timeout:60];(` +
    `way["building"](${bbox});` +
    `way["highway"](${bbox});` +
    `node["shop"]["name"](${bbox});` +
    `node["amenity"]["name"](${bbox});` +
    `node["tourism"]["name"](${bbox});` +
    `way["shop"]["name"](${bbox});` +
    `way["amenity"]["name"](${bbox});` +
    `way["tourism"]["name"](${bbox});` +
    `way["leisure"](${bbox});` +
    `);out geom;`;
  let lastErr: unknown = null;
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q),
      });
      if (!r.ok) throw new Error("overpass " + r.status);
      return await r.json();
    } catch (err) { lastErr = err; }
  }
  throw lastErr ?? new Error("overpass unreachable");
}

/* ---------------- shared city materials & procedural textures ---------------- */

const concreteTex = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const x = c.getContext("2d")!;
      x.fillStyle = "#b7b1a4";
      x.fillRect(0, 0, 128, 128);
      const rr = (n: number) => ((Math.sin(n * 127.1) * 43758.5453) % 1 + 1) % 1;
      for (let i = 0; i < 900; i++) {
        x.fillStyle = ["#aaa395", "#c4bfb2", "#a19a8c"][Math.floor(rr(i) * 3)];
        x.globalAlpha = 0.25;
        x.fillRect(rr(i * 3) * 128, rr(i * 5 + 1) * 128, 2 + rr(i * 7) * 5, 2 + rr(i * 11) * 4);
      }
      x.globalAlpha = 1;
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(220, 220);
    }
    return t;
  };
})();

const windowTex = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = 128; c.height = 128;
      const x = c.getContext("2d")!;
      x.fillStyle = "#c9c2b2";
      x.fillRect(0, 0, 128, 128);
      for (const wy of [16, 66]) for (let i = 0; i < 3; i++) {
        x.fillStyle = "#39424d";
        x.fillRect(10 + i * 40, wy, 28, 34);
        x.fillStyle = "rgba(255,255,255,0.35)";
        x.fillRect(10 + i * 40, wy, 28, 10);
      }
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
    }
    return t;
  };
})();

const roadTexShared = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const x = c.getContext("2d")!;
      x.fillStyle = "#3a3c40";
      x.fillRect(0, 0, 128, 128);
      const rr = (n: number) => ((Math.sin(n * 311.7) * 125928.9) % 1 + 1) % 1;
      for (let i = 0; i < 700; i++) {
        x.fillStyle = ["#2b2d30", "#4b4e53", "#54575c"][Math.floor(rr(i) * 3)];
        x.globalAlpha = 0.3;
        x.fillRect(rr(i * 2) * 128, rr(i * 3 + 2) * 128, 1 + rr(i * 5) * 3, 1 + rr(i * 7) * 3);
      }
      x.globalAlpha = 1;
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
    }
    return t;
  };
})();

const MATS = {
  wallA: new THREE.MeshStandardMaterial({ map: windowTex(), color: 0xcfc7b6, roughness: 0.92 }),
  wallB: new THREE.MeshStandardMaterial({ map: windowTex(), color: 0xb7a894, roughness: 0.9 }),
  wallC: new THREE.MeshStandardMaterial({ map: windowTex(), color: 0xa88f7c, roughness: 0.88 }),
  wallD: new THREE.MeshStandardMaterial({ map: windowTex(), color: 0x9aa3a8, roughness: 0.9 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x8d867a, roughness: 0.95 }),
  roofDark: new THREE.MeshStandardMaterial({ color: 0x6d675e, roughness: 0.95 }),
  road: new THREE.MeshStandardMaterial({ map: roadTexShared(), roughness: 0.94 }),
  roadMain: new THREE.MeshStandardMaterial({ map: roadTexShared(), color: 0xd8d8d8, roughness: 0.9 }),
  ground: new THREE.MeshStandardMaterial({ map: concreteTex(), roughness: 0.96 }),
  park: new THREE.MeshStandardMaterial({ color: 0x4f8a3c, roughness: 0.95 }),
  stall: new THREE.MeshStandardMaterial({ color: 0x7a5230, roughness: 0.8 }),
  mark: new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.8 }),
  pillar: new THREE.MeshStandardMaterial({ color: 0x9b968c, roughness: 0.9 }),
};
const WALL_MATS = [MATS.wallA, MATS.wallB, MATS.wallC, MATS.wallD];
const ROOF_MATS = [MATS.roof, MATS.roofDark];

function makeSignMat(name: string): THREE.MeshStandardMaterial {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 96;
  const x = c.getContext("2d")!;
  x.fillStyle = "rgba(12,18,24,0.92)";
  x.fillRect(0, 0, 512, 96);
  x.strokeStyle = "#18c8ff";
  x.lineWidth = 5;
  x.strokeRect(5, 5, 502, 86);
  x.fillStyle = "#eaf6ff";
  x.font = "700 40px Arial, sans-serif";
  x.textAlign = "center";
  x.textBaseline = "middle";
  const label = name.length > 30 ? name.slice(0, 29) + "…" : name;
  x.fillText(label, 256, 50, 480);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: 0.5, side: THREE.DoubleSide });
}

/* ---------------- real satellite ground (Esri World Imagery) ---------------- */

const ESRI_TILE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";

const mercYf = (lat: number, n: number) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
};

/** Ground slab material with real satellite imagery stitched from Esri tiles. */
function satGround(ix: number, iz: number): THREE.MeshStandardMaterial {
  const c = document.createElement("canvas");
  const x0 = ix * TILE, z0 = iz * TILE;
  const lonW = FRERE_HALL_LON + x0 / M_PER_DEG_LON;
  const lonE = FRERE_HALL_LON + (x0 + TILE) / M_PER_DEG_LON;
  const latN = FRERE_HALL_LAT - z0 / M_PER_DEG_LAT;
  const latS = FRERE_HALL_LAT - (z0 + TILE) / M_PER_DEG_LAT;
  const z = 17, n = 2 ** z;
  const xt0 = Math.floor(((lonW + 180) / 360) * n);
  const xt1 = Math.floor(((lonE + 180) / 360) * n);
  const yt0 = Math.floor(mercYf(latN, n));
  const yt1 = Math.floor(mercYf(latS, n));
  const cols = xt1 - xt0 + 1, rows = yt1 - yt0 + 1;
  c.width = cols * 256; c.height = rows * 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#b7b1a4"; // concrete fallback while imagery loads
  ctx.fillRect(0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  for (let ty = yt0; ty <= yt1; ty++)
    for (let tx = xt0; tx <= xt1; tx++) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        ctx.drawImage(img, (tx - xt0) * 256, (ty - yt0) * 256, 256, 256);
        tex.needsUpdate = true;
      };
      img.src = `${ESRI_TILE}/${z}/${ty}/${tx}`;
    }
  // map the city tile onto the exact stitched image area
  const xfW = ((lonW + 180) / 360) * n, xfE = ((lonE + 180) / 360) * n;
  const yfN = mercYf(latN, n), yfS = mercYf(latS, n);
  const u0 = ((xfW - xt0) * 256) / c.width, u1 = ((xfE - xt0) * 256) / c.width;
  const vN = 1 - ((yfN - yt0) * 256) / c.height, vS = 1 - ((yfS - yt0) * 256) / c.height;
  tex.repeat.set(u1 - u0, vN - vS);
  tex.offset.set(u0, vS);
  const m = MATS.ground.clone();
  m.map = tex;
  m.userData.isTileOwned = true;
  return m;
}

/* ---------------- helpers ---------------- */

const ROAD_W: Record<string, number> = {
  motorway: 30, motorway_link: 16, trunk: 24, trunk_link: 14,
  primary: 22, primary_link: 12, secondary: 17, secondary_link: 10,
  tertiary: 12, unclassified: 8, residential: 9, living_street: 7,
  service: 6, pedestrian: 6, track: 5, busway: 8,
};

function heightOf(tags: Record<string, string>): number {
  const h = parseFloat(tags["height"] ?? "");
  if (Number.isFinite(h) && h > 1.5) return h;
  const lv = parseInt(tags["building:levels"] ?? "", 10);
  if (Number.isFinite(lv) && lv > 0) return lv * 3.2 + 1.4;
  const b = tags["building"] ?? "yes";
  if (b === "house" || b === "detached" || b === "hut" || b === "garage") return 4.4;
  if (b === "apartments" || b === "hotel") return 15;
  if (b === "commercial" || b === "retail" || b === "office") return 9;
  if (b === "mosque" || b === "church" || b === "temple") return 11;
  if (b === "school" || b === "hospital") return 10;
  return 6.5;
}

function ribbonGeo(pts: [number, number][], width: number, y: number): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const pos: number[] = [];
  const hw = width / 2;
  let prevNx = 0, prevNz = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.4) continue;
    const nx = -dz / len, nz = dx / len;
    const nix = i === 0 || Math.abs(nx - prevNx) + Math.abs(nz - prevNz) > 0.55 ? nx : (nx + prevNx) / 2;
    const niz = i === 0 || Math.abs(nx - prevNx) + Math.abs(nz - prevNz) > 0.55 ? nz : (nz + prevNz) / 2;
    prevNx = nx; prevNz = nz;
    pos.push(
      ax + nix * hw, y, az + niz * hw, ax - nix * hw, y, az - niz * hw,
      bx + nx * hw, y, bz + nz * hw, ax - nix * hw, y, az - niz * hw,
      bx + nx * hw, y, bz + nz * hw, bx - nx * hw, y, bz - nz * hw
    );
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** One streamed tile of the real city. */
interface CityTile {
  ix: number; iz: number;
  group: THREE.Group;
  colliders: Collider[];
  signs: THREE.MeshStandardMaterial[];
}

function buildTile(els: SlimEl[], ix: number, iz: number): CityTile {
  const group = new THREE.Group();
  const colliders: Collider[] = [];
  const signs: THREE.MeshStandardMaterial[] = [];
  const x0 = ix * TILE, z0 = iz * TILE;

  // Ground for this tile: real satellite imagery (concrete fallback), skipped
  // where the hand-built park lawn sits
  const tileHitsPark = x0 < PARK_MASK.maxX && x0 + TILE > PARK_MASK.minX && z0 < PARK_MASK.maxZ && z0 + TILE > PARK_MASK.minZ;
  if (!tileHitsPark) {
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(TILE, TILE), satGround(ix, iz));
    slab.rotation.x = -Math.PI / 2;
    slab.position.set(x0 + TILE / 2, 0.015, z0 + TILE / 2);
    slab.receiveShadow = true;
    group.add(slab);
  }

  const roadGeos: THREE.BufferGeometry[] = [];
  const roadMainGeos: THREE.BufferGeometry[] = [];
  const markGeos: THREE.BufferGeometry[] = [];
  const parkGeos: THREE.BufferGeometry[] = [];
  const pillarGeos: THREE.BufferGeometry[] = [];
  const wallGeos: THREE.BufferGeometry[][] = [[], [], [], []];
  const roofGeos: THREE.BufferGeometry[][] = [[], []];
  const stallGeos: THREE.BufferGeometry[] = [];
  const named: { name: string; cx: number; cz: number; edge: [number, number, number, number]; h: number }[] = [];

  for (const el of els) {
    const [t, id, g, tags] = el;
    const name = tags["name"];

    /* ---- named POI nodes: real shops & stalls with their real names ---- */
    if (t === "n" && name && g.length >= 2) {
      const x = g[0], z = g[1];
      if (inMask(x, z)) continue;
      const bg = new THREE.BoxGeometry(3, 2.7, 3);
      bg.translate(x, 1.35, z);
      stallGeos.push(bg);
      colliders.push({ kind: "box", minX: x - 1.5, maxX: x + 1.5, minZ: z - 1.5, maxZ: z + 1.5, top: 2.7 });
      if (signs.length < 26) {
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 1), makeSignMat(name));
        (sign.material as THREE.MeshStandardMaterial).userData.isCitySign = true;
        signs.push(sign.material as THREE.MeshStandardMaterial);
        sign.position.set(x, 3.4, z);
        sign.rotation.y = Math.random() * Math.PI * 2;
        group.add(sign);
      }
      continue;
    }

    if (t !== "w" || g.length < 4) continue;
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < g.length; i += 2) {
      const x = g[i], z = g[i + 1];
      if (pts.length === 0 || Math.hypot(x - pts[pts.length - 1][0], z - pts[pts.length - 1][1]) > 0.5) pts.push([x, z]);
    }
    if (pts.length < 2) continue;
    const closed = pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 2;

    /* ---- real roads (exact OSM shapes: curves, roundabouts, flyovers) ---- */
    const hw = tags["highway"];
    if (hw) {
      if (tags["tunnel"] === "yes" || tags["tunnel"] === "building_passage") continue; // underpasses stay walkable ground
      const w = ROAD_W[hw];
      if (w) {
        const outside = pts.some(([x, z]) => !inMask(x, z));
        if (outside) {
          const major = hw === "primary" || hw === "trunk" || hw === "motorway" || hw === "secondary";
          const bridge = tags["bridge"] === "yes" || tags["bridge"] === "viaduct";
          const layerN = parseInt(tags["layer"] ?? "0", 10) || 0;
          const deckY = bridge ? 5.6 + Math.max(0, layerN - 1) * 3.6 : 0.05;
          const rg = ribbonGeo(pts, w, deckY);
          if (rg) {
            (bridge || major ? roadMainGeos : roadGeos).push(rg);
            if (bridge && !closed) {
              // flyover: concrete pillars down to the ground + walkable deck surface
              let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
              for (let i = 1; i + 1 < pts.length; i += 3) {
                const [px, pz] = pts[i];
                const pg = new THREE.BoxGeometry(2.6, deckY, 2.6);
                pg.translate(px, deckY / 2, pz);
                pillarGeos.push(pg);
                colliders.push({ kind: "box", minX: px - 1.3, maxX: px + 1.3, minZ: pz - 1.3, maxZ: pz + 1.3, top: deckY });
              }
              for (const [px, pz] of pts) {
                minX = Math.min(minX, px); maxX = Math.max(maxX, px);
                minZ = Math.min(minZ, pz); maxZ = Math.max(maxZ, pz);
              }
              // deck AABB is non-blocking (walk under it) but landable from above
              colliders.push({ kind: "box", minX: minX - w / 2 - 1, maxX: maxX + w / 2 + 1, minZ: minZ - w / 2 - 1, maxZ: maxZ + w / 2 + 1, top: deckY, active: () => false });
            }
          }
          // broken white centre line on major real roads
          if (major && !bridge && closed === false) {
            for (let i = 0; i < pts.length - 1; i += 2) {
              const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
              const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
              if (len < 3) continue;
              const dg = new THREE.PlaneGeometry(len * 0.52, 0.45);
              dg.rotateX(-Math.PI / 2);
              dg.rotateY(-Math.atan2(dx, dz) + Math.PI / 2);
              dg.translate((ax + bx) / 2, 0.1, (az + bz) / 2);
              markGeos.push(dg);
            }
          }
        }
      }
      continue;
    }

    /* ---- real parks & green spaces ---- */
    if (tags["leisure"] && closed) {
      const outside = pts.some(([x, z]) => !inMask(x, z));
      if (outside) {
        try {
          const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
          const pg = new THREE.ShapeGeometry(shape);
          pg.rotateX(-Math.PI / 2);
          parkGeos.push(pg);
        } catch { /* malformed polygon */ }
      }
      continue;
    }

    /* ---- real buildings (houses, shops, towers) ---- */
    if ((tags["building"] || tags["shop"] || tags["amenity"] || tags["tourism"]) && closed) {
      const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
      const cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      if (inMask(cx, cz)) continue;
      const h = heightOf(tags);
      try {
        const shapePts = pts.map(([x, z]) => new THREE.Vector2(x, -z));
        const shape = new THREE.Shape(shapePts);
        const bg = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
        bg.rotateX(-Math.PI / 2);
        bg.clearGroups();
        const uv = bg.attributes.uv as THREE.BufferAttribute | undefined;
        if (uv) for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.075, uv.getY(i) * 0.075);
        const variant = Math.abs(Math.round((id * 2654435761) % 2147483647)) % 4;
        wallGeos[variant].push(bg);
        // flat concrete roof slab on top so flying players land on a clean surface
        const rsl = new THREE.ShapeGeometry(shape);
        rsl.rotateX(-Math.PI / 2);
        rsl.translate(0, h + 0.03, 0);
        roofGeos[variant % 2].push(rsl);
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const [x, z] of pts) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        }
        colliders.push({ kind: "box", minX: minX - 0.25, maxX: maxX + 0.25, minZ: minZ - 0.25, maxZ: maxZ + 0.25, top: h });
        if (name && signs.length < 26) {
          // find the longest facade edge for the shop signboard
          let best: [number, number, number, number] = pts[0].concat(pts[1]) as [number, number, number, number];
          let bestLen = 0;
          for (let i = 0; i < pts.length - 1; i++) {
            const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
            const len = Math.hypot(bx - ax, bz - az);
            if (len > bestLen && len < 60) { bestLen = len; best = [ax, az, bx, bz]; }
          }
          named.push({ name, cx, cz, edge: best, h });
        }
      } catch { /* malformed footprint */ }
      continue;
    }

    /* ---- named amenity ways without building tag (schools etc.) ---- */
    if (name && tags["amenity"] && closed) {
      const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
      const cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      if (!inMask(cx, cz) && signs.length < 26) {
        named.push({ name, cx, cz, edge: [pts[0][0], pts[0][1], pts[1][0], pts[1][1]], h: 6 });
      }
    }
  }

  /* ---- merge & add ---- */
  const addMerged = (geos: THREE.BufferGeometry[], mat: THREE.Material | THREE.Material[], y = 0) => {
    if (!geos.length) return;
    const merged = mergeGeometries(geos, Array.isArray(mat));
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.position.y = y;
    mesh.castShadow = Array.isArray(mat);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    geos.forEach((gg) => gg.dispose());
  };
  addMerged(roadGeos, MATS.road);
  addMerged(roadMainGeos, MATS.roadMain);
  addMerged(markGeos, MATS.mark);
  addMerged(parkGeos, MATS.park);
  addMerged(stallGeos, MATS.stall);
  addMerged(pillarGeos, MATS.pillar);
  for (let v = 0; v < 4; v++) addMerged(wallGeos[v], WALL_MATS[v], -0.02);
  for (let v = 0; v < 2; v++) addMerged(roofGeos[v], ROOF_MATS[v]);

  // real shop signboards on their real buildings
  for (const nn of named.slice(0, 26)) {
    const [ax, az, bx, bz] = nn.edge;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 4) continue;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(len * 0.82, 26), Math.min(len * 0.16, 3.2)), makeSignMat(nn.name));
    (sign.material as THREE.MeshStandardMaterial).userData.isCitySign = true;
    signs.push(sign.material as THREE.MeshStandardMaterial);
    const dirX = -(bz - az) / len, dirZ = (bx - ax) / len;
    const toC = Math.sign((nn.cx - mx) * dirX + (nn.cz - mz) * dirZ) || 1;
    sign.position.set(mx + dirX * toC * -0.5, Math.min(nn.h * 0.62, 8), mz + dirZ * toC * -0.5);
    sign.rotation.y = Math.atan2(dirX * toC, dirZ * toC);
    group.add(sign);
  }

  return { ix, iz, group, colliders, signs };
}

/* ---------------- the streaming manager ---------------- */

export class CityManager {
  private tiles = new Map<string, CityTile>();
  private fetching = new Set<string>();
  private buildQueue: { key: string; els: SlimEl[]; ix: number; iz: number }[] = [];
  private failedUntil = 0;
  private q: Collider[] = [];
  loading = false;

  constructor(
    private scene: THREE.Scene,
    private grid: ColliderGrid,
    mobile: boolean
  ) {
    // R stays 2 for both phone & desktop right now; kept for future tuning
    void mobile;
  }

  private tileKey(ix: number, iz: number) { return ix + ":" + iz; }

  private async loadTile(ix: number, iz: number) {
    const key = this.tileKey(ix, iz);
    this.fetching.add(key);
    this.loading = true;
    try {
      const south = FRERE_HALL_LAT - ((iz + 1) * TILE) / M_PER_DEG_LAT;
      const north = FRERE_HALL_LAT - (iz * TILE) / M_PER_DEG_LAT;
      const west = FRERE_HALL_LON + (ix * TILE) / M_PER_DEG_LON;
      const east = FRERE_HALL_LON + ((ix + 1) * TILE) / M_PER_DEG_LON;
      let els: SlimEl[] | null = null;
      if (Date.now() > this.failedUntil) {
        const cached = await cacheGet(key);
        if (cached) els = cached;
        else {
          const json = await overpassFetch(south, west, north, east);
          els = ((json?.elements ?? []) as OsmEl[])
            .map((e) => toSlim(e))
            .filter((e): e is SlimEl => !!e);
          cacheSet(key, els);
        }
      }
      if (els) this.buildQueue.push({ key, els, ix, iz });
    } catch {
      this.failedUntil = Date.now() + 30000; // back off before retrying the network
    } finally {
      this.fetching.delete(key);
      this.loading = this.fetching.size > 0 || this.buildQueue.length > 0;
    }
  }

  /** Stream & build the real city around the player (call every frame). */
  update(px: number, pz: number) {
    const R = 2; // tiles radius kept in memory
    const cix = Math.floor(px / TILE), ciz = Math.floor(pz / TILE);
    // queue nearest missing tiles first — bundled core tiles build instantly
    const want: { ix: number; iz: number; d: number }[] = [];
    for (let dx = -R; dx <= R; dx++)
      for (let dz = -R; dz <= R; dz++) {
        const ix = cix + dx, iz = ciz + dz;
        const key = this.tileKey(ix, iz);
        if (this.tiles.has(key) || this.fetching.has(key)) continue;
        if (this.buildQueue.some((b) => b.key === key)) continue;
        const core = CORE[ix + "_" + iz];
        if (core) { this.buildQueue.push({ key, els: core, ix, iz }); continue; }
        want.push({ ix, iz, d: dx * dx + dz * dz });
      }
    want.sort((a, b) => a.d - b.d);
    while (this.fetching.size < 2 && want.length) {
      const tt = want.shift()!;
      void this.loadTile(tt.ix, tt.iz);
    }
    // build at most one tile per frame to keep the frame smooth
    if (this.buildQueue.length) {
      const job = this.buildQueue.shift()!;
      try {
        const tile = buildTile(job.els, job.ix, job.iz);
        this.scene.add(tile.group);
        for (const c of tile.colliders) this.grid.add(c);
        this.tiles.set(job.key, tile);
      } catch { /* skip a bad tile rather than break the frame */ }
    }
    // drop far tiles
    for (const [key, tile] of this.tiles) {
      if (Math.max(Math.abs(tile.ix - cix), Math.abs(tile.iz - ciz)) > R + 1) {
        this.scene.remove(tile.group);
        for (const c of tile.colliders) this.grid.remove(c);
        tile.group.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!(m instanceof THREE.Mesh)) return;
          m.geometry?.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mm of mats) {
            const u = (mm as THREE.MeshStandardMaterial).userData;
            if (u?.isCitySign) (mm as THREE.MeshStandardMaterial).map?.dispose();
            else if (u?.isTileOwned) (mm as THREE.MeshStandardMaterial).map?.dispose?.();
            else continue; // shared material — keep it alive across tiles
            mm.dispose();
          }
        });
        this.tiles.delete(key);
      }
    }
    this.loading = this.fetching.size > 0 || this.buildQueue.length > 0;
  }

  /** All colliders near a point (city only). */
  collidersNear(x: number, z: number, r: number): Collider[] {
    return this.grid.query(x, z, r, this.q);
  }

  /** Highest solid city surface at a point (roofs & flyover decks are climbable). */
  heightAt(x: number, z: number, curY: number, maxStepUp: number): number {
    let h = 0;
    for (const c of this.grid.query(x, z, 2.4, this.q)) {
      if (c.top === undefined || c.kind !== "box") continue;
      if (x < c.minX - 0.6 || x > c.maxX + 0.6 || z < c.minZ - 0.6 || z > c.maxZ + 0.6) continue;
      if (c.top <= curY + maxStepUp) h = Math.max(h, c.top);
    }
    return h;
  }
}
