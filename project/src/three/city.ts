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
 *
 * Real-city details: satellite ground imagery, footpaths + striped kerbs on
 * main roads, orange underpass walls, water (sea/river/drains), real trees
 * with swaying leaves, mosque domes & minarets, thela carts, Urdu+English
 * shop boards and glowing windows at night.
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

/** Real Arabian Sea shoreline starts roughly south of Clifton (approx lat). */
const SEA_START_Z = (FRERE_HALL_LAT - 24.8135) * M_PER_DEG_LAT;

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
  "name", "name:ur", "building", "highway", "leisure", "shop", "amenity", "tourism",
  "craft", "office", "landuse", "natural", "waterway", "water", "man_made", "sport",
  "religion", "building:levels", "height", "bridge", "tunnel", "layer", "width", "lanes", "surface",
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

/** Bundled real OSM core tiles (auto-fetched from Overpass/OSM API at build time). */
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
    `way["natural"](${bbox});` +
    `way["waterway"](${bbox});` +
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

/** Facade variants — every house/shop gets a different window layout, and a
 *  matching emissive canvas so a random subset of windows GLOWS at night. */
function makeFacade(variant: number): { map: THREE.CanvasTexture; emis: THREE.CanvasTexture } {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 128;
  const e = document.createElement("canvas");
  e.width = 128; e.height = 128;
  const x = c.getContext("2d")!;
  const ex = e.getContext("2d")!;
  const walls = ["#c9c2b2", "#b3a48e", "#a89380", "#9aa6ab"];
  x.fillStyle = walls[variant % 4];
  x.fillRect(0, 0, 128, 128);
  ex.fillStyle = "#000000";
  ex.fillRect(0, 0, 128, 128);
  const rr = (n: number) => ((Math.sin((n + variant * 57) * 91.7) * 43758.5453) % 1 + 1) % 1;
  // grime & plaster patches for a lived-in Karachi look
  for (let i = 0; i < 130; i++) {
    x.fillStyle = ["rgba(0,0,0,0.08)", "rgba(255,255,255,0.07)", "rgba(120,80,40,0.06)"][Math.floor(rr(i) * 3)];
    x.fillRect(rr(i * 3) * 128, rr(i * 5) * 128, 3 + rr(i * 7) * 14, 2 + rr(i * 11) * 8);
  }
  // window grid differs per variant (some arched, some with balconies/AC)
  const rows = variant === 1 ? [14, 46, 78] : variant === 3 ? [20, 72] : [16, 66];
  const cols = variant === 2 ? 2 : 3;
  for (const wy of rows) {
    for (let i = 0; i < cols; i++) {
      const wx = 8 + i * (112 / cols);
      const ww = Math.floor(96 / cols) - 8;
      const wh = 30;
      if (variant === 3) { // arched windows
        x.fillStyle = "#39424d";
        x.beginPath();
        x.moveTo(wx, wy + wh);
        x.lineTo(wx, wy + 8);
        x.arc(wx + ww / 2, wy + 8, ww / 2, Math.PI, 0);
        x.lineTo(wx + ww, wy + wh);
        x.closePath();
        x.fill();
      } else {
        x.fillStyle = "#39424d";
        x.fillRect(wx, wy, ww, wh);
      }
      x.fillStyle = "rgba(255,255,255,0.32)";
      x.fillRect(wx, wy, ww, 9);
      if (variant === 0 && i === 1) { // balcony rail
        x.strokeStyle = "rgba(60,50,40,0.85)";
        x.lineWidth = 3;
        x.strokeRect(wx - 4, wy + wh - 6, ww + 8, 10);
      }
      if (variant === 2 && i % 2 === 0) { // AC unit
        x.fillStyle = "#d8d4ca";
        x.fillRect(wx + 2, wy + wh - 10, 12, 9);
      }
      // night glow: ~45% of windows lit, warm Karachi tungsten
      if (rr(wy * 10 + i) < 0.45) {
        ex.fillStyle = "#ffd9a0";
        if (variant === 3) ex.fillRect(wx + 2, wy + 10, ww - 4, wh - 12);
        else ex.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      }
    }
  }
  const mk = (cv: HTMLCanvasElement) => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  return { map: mk(c), emis: mk(e) };
}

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

/** Yellow-black striped kerb (the classic Karachi "seeria"). */
const kerbTex = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = 64; c.height = 16;
      const x = c.getContext("2d")!;
      x.fillStyle = "#e4c23c";
      x.fillRect(0, 0, 64, 16);
      x.fillStyle = "#17181a";
      x.fillRect(32, 0, 32, 16);
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(0.125, 1); // one yellow+black pair every 8 m of ribbon-u
    }
    return t;
  };
})();

/** Orange-white striped underpass wall. */
const underpassTex = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = 64; c.height = 16;
      const x = c.getContext("2d")!;
      x.fillStyle = "#d97840";
      x.fillRect(0, 0, 64, 16);
      x.fillStyle = "#f2e9df";
      x.fillRect(32, 0, 32, 16);
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(0.125, 1);
    }
    return t;
  };
})();

/** Fruit-cart (thela) canopy — orange/white striped cloth. */
const canopyClothTex = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = 64; c.height = 64;
      const x = c.getContext("2d")!;
      x.fillStyle = "#e8862f";
      x.fillRect(0, 0, 64, 64);
      x.fillStyle = "#f5efe3";
      for (let i = 0; i < 64; i += 16) x.fillRect(i, 0, 8, 64);
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(2, 1);
    }
    return t;
  };
})();

/** Leafy canopy texture for real trees. */
const leafTex = (() => {
  let t: THREE.CanvasTexture | null = null;
  return () => {
    if (!t) {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const x = c.getContext("2d")!;
      x.clearRect(0, 0, 128, 128);
      const rr = (n: number) => ((Math.sin(n * 71.3) * 93758.5453) % 1 + 1) % 1;
      for (let i = 0; i < 260; i++) {
        const g = 90 + rr(i) * 70;
        x.fillStyle = `rgb(${Math.floor(g * 0.42)},${Math.floor(g)},${Math.floor(g * 0.36)})`;
        x.globalAlpha = 0.85;
        x.beginPath();
        x.ellipse(16 + rr(i * 3) * 96, 16 + rr(i * 5) * 96, 7 + rr(i * 7) * 9, 5 + rr(i * 11) * 7, rr(i * 13) * 3.1, 0, Math.PI * 2);
        x.fill();
      }
      x.globalAlpha = 1;
      t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
    }
    return t;
  };
})();

const FACADES = [0, 1, 2, 3].map((v) => makeFacade(v));

const MATS = {
  wall: FACADES.map((f) => new THREE.MeshStandardMaterial({
    map: f.map, roughness: 0.92,
    emissive: new THREE.Color(0xffd9a4), emissiveMap: f.emis, emissiveIntensity: 0,
  })),
  roof: new THREE.MeshStandardMaterial({ color: 0x8d867a, roughness: 0.95 }),
  roofDark: new THREE.MeshStandardMaterial({ color: 0x6d675e, roughness: 0.95 }),
  road: new THREE.MeshStandardMaterial({ map: roadTexShared(), roughness: 0.94 }),
  roadMain: new THREE.MeshStandardMaterial({ map: roadTexShared(), color: 0xd8d8d8, roughness: 0.9 }),
  ground: new THREE.MeshStandardMaterial({ map: concreteTex(), roughness: 0.96 }),
  footpath: new THREE.MeshStandardMaterial({ color: 0x9d968a, roughness: 0.96 }),
  kerb: new THREE.MeshStandardMaterial({ map: kerbTex(), roughness: 0.7 }),
  underpass: new THREE.MeshStandardMaterial({ map: underpassTex(), roughness: 0.8, side: THREE.DoubleSide }),
  mark: new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.8 }),
  park: new THREE.MeshStandardMaterial({ color: 0x4f8a3c, roughness: 0.95 }),
  sand: new THREE.MeshStandardMaterial({ color: 0xd9c79a, roughness: 0.98 }),
  water: new THREE.MeshStandardMaterial({ color: 0x1d6fa8, roughness: 0.22, metalness: 0.15, transparent: true, opacity: 0.92 }),
  sea: new THREE.MeshStandardMaterial({ color: 0x155e90, roughness: 0.18, metalness: 0.2, transparent: true, opacity: 0.94 }),
  cart: new THREE.MeshStandardMaterial({ color: 0x7a5230, roughness: 0.8 }),
  wheel: new THREE.MeshStandardMaterial({ color: 0x2a2622, roughness: 0.85 }),
  canopyCloth: new THREE.MeshStandardMaterial({ map: canopyClothTex(), roughness: 0.85, side: THREE.DoubleSide }),
  pillar: new THREE.MeshStandardMaterial({ color: 0x9b968c, roughness: 0.9 }),
  dome: new THREE.MeshStandardMaterial({ color: 0xeef0ea, roughness: 0.55 }),
  minaret: new THREE.MeshStandardMaterial({ color: 0xdfe3dc, roughness: 0.6 }),
  trunk: new THREE.MeshStandardMaterial({ color: 0x6b4f31, roughness: 0.9 }),
  signBack: new THREE.MeshStandardMaterial({ color: 0x10161c, roughness: 0.7 }),
};
const ROOF_MATS = [MATS.roof, MATS.roofDark];

/** shared sway uniform for tree canopies */
const timeU = { value: 0 };
const treeCanopyMat = (() => {
  const m = new THREE.MeshStandardMaterial({
    map: leafTex(), alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.9,
  });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeU;
    shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = instanceMatrix[3][0] * 0.35 + instanceMatrix[3][2] * 0.29;
      #else
        float ph = 0.0;
      #endif
      float wamp = smoothstep(1.4, 5.2, position.y);
      transformed.x += sin(uTime * 1.35 + ph + position.y * 0.5) * 0.3 * wamp;
      transformed.z += cos(uTime * 1.17 + ph * 1.3 + position.x * 0.2) * 0.24 * wamp;`
    );
  };
  return m;
})();

const trunkGeo = new THREE.CylinderGeometry(0.26, 0.44, 3.8, 6);
trunkGeo.translate(0, 1.9, 0);
const treeCanopyGeo = (() => {
  const p1 = new THREE.PlaneGeometry(5.2, 4.2);
  const p2 = p1.clone();
  p2.rotateY(Math.PI / 2);
  const merged = mergeGeometries([p1, p2], false)!;
  merged.translate(0, 4.7, 0);
  return merged;
})();

/** Signboard: text plane (FrontSide, never mirrored) + plain back plate. */
function makeSignGroup(name: string, urdu?: string): THREE.Group {
  const grp = new THREE.Group();
  const c = document.createElement("canvas");
  c.width = 512; c.height = urdu ? 160 : 96;
  const x = c.getContext("2d")!;
  x.fillStyle = "rgba(12,18,24,0.94)";
  x.fillRect(0, 0, c.width, c.height);
  x.strokeStyle = "#18c8ff";
  x.lineWidth = 5;
  x.strokeRect(5, 5, c.width - 10, c.height - 10);
  x.textAlign = "center";
  x.textBaseline = "middle";
  if (urdu) {
    x.fillStyle = "#eaf6ff";
    x.font = "600 52px 'Noto Nastaliq Urdu', 'Jameel Noori Nastaleeq', 'Segoe UI', serif";
    x.fillText(urdu, 256, 52, 470);
    x.fillStyle = "#9fd8f2";
    x.font = "700 26px Arial, sans-serif";
    x.fillText(name.length > 34 ? name.slice(0, 33) + "…" : name, 256, 122, 470);
  } else {
    x.fillStyle = "#eaf6ff";
    x.font = "700 40px Arial, sans-serif";
    x.fillText(name.length > 30 ? name.slice(0, 29) + "…" : name, 256, 50, 480);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const txtMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.5, side: THREE.FrontSide, transparent: true });
  txtMat.userData.isCitySign = true;
  const front = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), txtMat);
  front.position.z = 0.03;
  const back = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), MATS.signBack);
  back.rotation.y = Math.PI;
  back.position.z = -0.03;
  grp.add(front, back);
  grp.userData.textMat = txtMat;
  grp.userData.urdu = !!urdu;
  return grp;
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

const MAJOR = new Set(["primary", "trunk", "motorway", "secondary", "primary_link", "trunk_link"]);
const TREE_ROADS = new Set(["residential", "service", "living_street", "unclassified", "pedestrian"]);

function heightOf(tags: Record<string, string>): number {
  const h = parseFloat(tags["height"] ?? "");
  if (Number.isFinite(h) && h > 1.5) return h;
  const lv = parseInt(tags["building:levels"] ?? "", 10);
  if (Number.isFinite(lv) && lv > 0) return lv * 3.5 + 1.7;
  const b = tags["building"] ?? "yes";
  if (b === "garage") return 3.2;
  if (b === "house" || b === "detached" || b === "hut" || b === "bungalow") return 5.8;
  if (b === "apartments" || b === "hotel") return 17;
  if (b === "commercial" || b === "retail" || b === "office") return 10.5;
  if (b === "mosque" || b === "church" || b === "temple") return 12;
  if (b === "school" || b === "hospital") return 11;
  return 7.2;
}

const segDist2 = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx - px, cz = az + t * dz - pz;
  return cx * cx + cz * cz;
};

/** Ribbon with optional lateral offset from the centreline (kerbs/footpaths). */
function ribbonGeo(pts: [number, number][], width: number, y: number, offset = 0): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const pos: number[] = [];
  const uv: number[] = [];
  const hw = width / 2;
  let prevNx = 0, prevNz = 0, acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.4) continue;
    const nx = -dz / len, nz = dx / len;
    const nix = i === 0 || Math.abs(nx - prevNx) + Math.abs(nz - prevNz) > 0.55 ? nx : (nx + prevNx) / 2;
    const niz = i === 0 || Math.abs(nx - prevNx) + Math.abs(nz - prevNz) > 0.55 ? nz : (nz + prevNz) / 2;
    prevNx = nx; prevNz = nz;
    const ox = nix * offset, oz = niz * offset;
    const u0 = acc * 0.25, u1 = (acc + len) * 0.25;
    acc += len;
    pos.push(
      ax + ox + nix * hw, y, az + oz + niz * hw, ax + ox - nix * hw, y, az + oz - niz * hw,
      bx + nx * offset + nx * hw, y, bz + nz * offset + nz * hw, ax + ox - nix * hw, y, az + oz - niz * hw,
      bx + nx * offset + nx * hw, y, bz + nz * offset + nz * hw, bx + nx * offset - nx * hw, y, bz + nz * offset - nz * hw
    );
    uv.push(u0, 1, u0, 0, u1, 1, u0, 0, u1, 1, u1, 0);
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** Vertical wall following a polyline at a lateral offset (underpass walls). */
function wallRibbonGeo(pts: [number, number][], offsetSide: number, offsetDist: number, h: number): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const pos: number[] = [];
  const uv: number[] = [];
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.4) continue;
    const nx = (-dz / len) * offsetSide * offsetDist, nz = (dx / len) * offsetSide * offsetDist;
    const u0 = acc * 0.125, u1 = (acc + len) * 0.125;
    acc += len;
    const ay0 = ax + nx, az0 = az + nz, by0 = bx + nx, bz0 = bz + nz;
    pos.push(
      ay0, 0, az0, ay0, h, az0, by0, h, bz0,
      ay0, 0, az0, by0, h, bz0, by0, 0, bz0
    );
    uv.push(u0, 0, u0, 1, u1, 1, u0, 0, u1, 1, u1, 0);
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** One streamed tile of the real city. */
interface CityTile {
  ix: number; iz: number;
  group: THREE.Group;
  colliders: Collider[];
  signs: THREE.MeshStandardMaterial[];
  roads: { x: number; z: number }[];
}

const isClosedWay = (pts: [number, number][]) => pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 2;

interface RoadInfo { pts: [number, number][]; w: number; major: boolean; hw: string }

function buildTile(els: SlimEl[], ix: number, iz: number): CityTile {
  const group = new THREE.Group();
  const colliders: Collider[] = [];
  const signs: THREE.MeshStandardMaterial[] = [];
  const roadSamples: { x: number; z: number }[] = [];
  const x0 = ix * TILE, z0 = iz * TILE;

  // Ground: real satellite imagery (concrete fallback), skipped where the
  // hand-built park lawn sits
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
  const kerbGeos: THREE.BufferGeometry[] = [];
  const footGeos: THREE.BufferGeometry[] = [];
  const tunnelWallGeos: THREE.BufferGeometry[] = [];
  const parkGeos: THREE.BufferGeometry[] = [];
  const waterGeos: THREE.BufferGeometry[] = [];
  const riverGeos: THREE.BufferGeometry[] = [];
  const sandGeos: THREE.BufferGeometry[] = [];
  const pillarGeos: THREE.BufferGeometry[] = [];
  const domeGeos: THREE.BufferGeometry[] = [];
  const minaretGeos: THREE.BufferGeometry[] = [];
  const cartGeos: THREE.BufferGeometry[] = [];
  const wheelGeos: THREE.BufferGeometry[] = [];
  const clothGeos: THREE.BufferGeometry[] = [];
  const wallGeos: THREE.BufferGeometry[][] = [[], [], [], []];
  const roofGeos: THREE.BufferGeometry[][] = [[], []];
  const named: { name: string; urdu?: string; cx: number; cz: number; edge: [number, number, number, number]; h: number }[] = [];
  const parkTrees: { x: number; z: number; s: number }[] = [];
  const streetTrees: { x: number; z: number; s: number }[] = [];
  const buildingBoxes: [number, number, number, number][] = [];
  const roadsGround: RoadInfo[] = [];

  /* =============== PASS 1: roads, kerbs, footpaths, underpasses =============== */
  for (const el of els) {
    const [t, , g, tags] = el;
    if (t !== "w" || !tags["highway"] || g.length < 4) continue;
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < g.length; i += 2) {
      const x = g[i], z = g[i + 1];
      if (pts.length === 0 || Math.hypot(x - pts[pts.length - 1][0], z - pts[pts.length - 1][1]) > 0.5) pts.push([x, z]);
    }
    if (pts.length < 2) continue;
    const hw = tags["highway"];
    const w = ROAD_W[hw];
    if (!w) continue;
    const closed = isClosedWay(pts);
    const outside = pts.some(([x, z]) => !inMask(x, z));
    if (!outside) continue;

    if (tags["tunnel"] === "yes" || tags["tunnel"] === "building_passage") {
      // orange-and-white underpass walls on both sides (road below stays walkable)
      const wl = wallRibbonGeo(pts, 1, w / 2 + 0.6, 2.8);
      const wr = wallRibbonGeo(pts, -1, w / 2 + 0.6, 2.8);
      if (wl) tunnelWallGeos.push(wl);
      if (wr) tunnelWallGeos.push(wr);
      continue;
    }

    const major = MAJOR.has(hw);
    const bridge = tags["bridge"] === "yes" || tags["bridge"] === "viaduct";
    const layerN = parseInt(tags["layer"] ?? "0", 10) || 0;
    const deckY = bridge ? 5.6 + Math.max(0, layerN - 1) * 3.6 : 0.05;
    const rg = ribbonGeo(pts, w, deckY);
    if (!rg) continue;
    (bridge || major ? roadMainGeos : roadGeos).push(rg);

    if (bridge && !closed) {
      // flyover: concrete pillars down to the ground + walkable deck above
      for (let i = 1; i + 1 < pts.length; i += 3) {
        const [px, pz] = pts[i];
        const pg = new THREE.BoxGeometry(2.6, deckY, 2.6);
        pg.translate(px, deckY / 2, pz);
        pillarGeos.push(pg);
        colliders.push({ kind: "box", minX: px - 1.3, maxX: px + 1.3, minZ: pz - 1.3, maxZ: pz + 1.3, top: deckY });
      }
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [px, pz] of pts) {
        minX = Math.min(minX, px); maxX = Math.max(maxX, px);
        minZ = Math.min(minZ, pz); maxZ = Math.max(maxZ, pz);
      }
      colliders.push({ kind: "box", minX: minX - w / 2 - 1, maxX: maxX + w / 2 + 1, minZ: minZ - w / 2 - 1, maxZ: maxZ + w / 2 + 1, top: deckY, active: () => false });
      continue; // decks don't need ground extras
    }

    roadsGround.push({ pts, w, major, hw });

    // NPC walk samples along this road
    const step = Math.max(2, Math.floor(pts.length / 14));
    for (let i = 0; i < pts.length; i += step) roadSamples.push({ x: pts[i][0], z: pts[i][1] });

    // striped kerbs + footpaths + centre line on main roads (real Karachi streetscape)
    if (major && !closed) {
      for (const side of [1, -1]) {
        const kg = ribbonGeo(pts, 0.36, 0.13, side * (w / 2 + 0.22));
        if (kg) kerbGeos.push(kg);
        const fg = ribbonGeo(pts, 2.8, 0.16, side * (w / 2 + 2.1));
        if (fg) footGeos.push(fg);
      }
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

    // real trees along residential streets, alternate sides every ~26 m
    if (TREE_ROADS.has(hw) && !closed) {
      let acc = 0, side = 1;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.4) continue;
        acc += len;
        while (acc > 26) {
          acc -= 26;
          side = -side;
          const nx = -(bz - az) / len, nz = (bx - ax) / len;
          const t = Math.max(0, Math.min(1, (acc / len)));
          const px = ax + (bx - ax) * t + nx * side * (w / 2 + 2.6);
          const pz = az + (bz - az) * t + nz * side * (w / 2 + 2.6);
          if (!inMask(px, pz)) streetTrees.push({ x: px, z: pz, s: 0.8 + ((i * 31 + side * 17) % 45) / 100 });
        }
      }
    }
  }

  /* =============== PASS 2: water, parks, buildings, carts =============== */
  for (const el of els) {
    const [t, id, g, tags] = el;
    const name = tags["name"];
    const urdu = tags["name:ur"];

    /* ---- named POI nodes: real thela carts with their real names ---- */
    if (t === "n" && name && g.length >= 2) {
      const x = g[0], z = g[1];
      if (inMask(x, z)) continue;
      const body = new THREE.BoxGeometry(2.6, 0.75, 1.35);
      body.translate(x, 0.78, z);
      cartGeos.push(body);
      const handle = new THREE.BoxGeometry(0.1, 0.1, 1.1);
      handle.rotateY(Math.random() * Math.PI);
      handle.translate(x + 1.35, 0.85, z);
      cartGeos.push(handle);
      for (const [wx, wz] of [[-0.95, -0.72], [0.95, -0.72], [-0.95, 0.72], [0.95, 0.72]] as const) {
        const wheel = new THREE.CylinderGeometry(0.42, 0.42, 0.12, 10);
        wheel.rotateX(Math.PI / 2);
        wheel.rotateY(Math.random() * Math.PI);
        wheel.translate(x + wx, 0.42, z + wz);
        wheelGeos.push(wheel);
      }
      const canopy = new THREE.PlaneGeometry(3.1, 1.9, 6, 1);
      const cp = canopy.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < cp.count; i++) cp.setY(i, cp.getY(i) + Math.max(0, 0.45 - Math.abs(cp.getX(i)) * 0.28));
      canopy.rotateX(-Math.PI / 2);
      canopy.rotateY(Math.random() * Math.PI * 2);
      canopy.translate(x, 2.15, z);
      clothGeos.push(canopy);
      colliders.push({ kind: "box", minX: x - 1.5, maxX: x + 1.5, minZ: z - 1.0, maxZ: z + 1.0, top: 2.5 });
      if (signs.length < 30) {
        const sign = makeSignGroup(name, urdu);
        signs.push(sign.userData.textMat as THREE.MeshStandardMaterial);
        sign.scale.set(2.9, 2.9 * (urdu ? 160 / 512 : 96 / 512) * 1.05, 1);
        sign.position.set(x, 1.5, z);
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
    const closed = isClosedWay(pts);
    const outside = pts.some(([x, z]) => !inMask(x, z));
    if (!outside) continue;

    /* ---- real water: rivers, canals, drains, lakes ---- */
    const nat = tags["natural"];
    const ww = tags["waterway"];
    if (ww && !closed) {
      const rw = ww === "river" ? 16 : ww === "canal" ? 11 : ww === "stream" ? 8 : 5.5;
      const wg = ribbonGeo(pts, rw, 0.03);
      if (wg) riverGeos.push(wg);
      continue;
    }
    if ((nat === "water" || tags["water"] || tags["landuse"] === "reservoir" || tags["landuse"] === "basin") && closed) {
      try {
        const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
        const wg = new THREE.ShapeGeometry(shape);
        wg.rotateX(-Math.PI / 2);
        waterGeos.push(wg);
      } catch { /* malformed */ }
      continue;
    }
    if (nat === "beach" && closed) {
      try {
        const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
        const sg = new THREE.ShapeGeometry(shape);
        sg.rotateX(-Math.PI / 2);
        sandGeos.push(sg);
      } catch { /* malformed */ }
      continue;
    }

    /* ---- real parks & green spaces (+ real trees inside) ---- */
    if (tags["leisure"] && closed) {
      try {
        const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
        const pg = new THREE.ShapeGeometry(shape);
        pg.rotateX(-Math.PI / 2);
        parkGeos.push(pg);
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const [x, z] of pts) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        }
        let placed = 0;
        for (let tx = minX + 8; tx < maxX - 4 && placed < 14; tx += 26)
          for (let tz = minZ + 8; tz < maxZ - 4 && placed < 14; tz += 26) {
            let inside = false;
            for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
              const [xi, zi] = pts[i], [xj, zj] = pts[j];
              if ((zi > tz) !== (zj > tz) && tx < ((xj - xi) * (tz - zi)) / (zj - zi) + xi) inside = !inside;
            }
            if (inside) {
              parkTrees.push({ x: tx + ((id * 7 + placed * 13) % 9) - 4, z: tz + ((id * 11 + placed * 17) % 9) - 4, s: 0.85 + ((placed * 31) % 40) / 100 });
              placed++;
            }
          }
      } catch { /* malformed polygon */ }
      continue;
    }

    /* ---- real buildings (houses, shops, towers, mosques) ---- */
    if ((tags["building"] || tags["shop"] || tags["amenity"] || tags["tourism"]) && closed) {
      const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
      const cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      if (inMask(cx, cz)) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of pts) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      // DATA-NOISE FILTER: a footprint sitting ON a ground road is not a real
      // building (bad OSM data) — skip it so roads stay clean. Only the centre
      // is tested so real shop-houses that abut the road edge survive.
      let noise = false;
      for (const rd of roadsGround) {
        const margin = rd.major ? rd.w / 2 + 2.5 : rd.w / 2 + 1.0;
        const m2 = margin * margin;
        const p = rd.pts;
        for (let i = 0; i < p.length - 1; i++) {
          if (segDist2(cx, cz, p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]) < m2) { noise = true; break; }
        }
        if (noise) break;
      }
      if (noise) continue;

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
        buildingBoxes.push([minX, maxX, minZ, maxZ]);
        // mosque domes & minarets / Mazar-e-Quaid style white monuments
        const isMosque = tags["building"] === "mosque" || (tags["amenity"] === "place_of_worship" && tags["religion"] === "muslim");
        const isMazar = /mazar|mausoleum|quaid/i.test(name ?? "");
        if (isMosque || isMazar) {
          const rw = Math.min((maxX - minX), (maxZ - minZ)) * 0.34;
          const dome = new THREE.SphereGeometry(Math.max(2.4, rw), 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
          dome.translate(cx, h, cz);
          domeGeos.push(dome);
          const mh = h * 1.7;
          for (const [mx, mz] of [[minX + 1.2, minZ + 1.2], [maxX - 1.2, maxZ - 1.2]]) {
            const mg = new THREE.CylinderGeometry(0.85, 1.05, mh, 8);
            mg.translate(mx, mh / 2, mz);
            minaretGeos.push(mg);
            const top = new THREE.SphereGeometry(1.0, 8, 6);
            top.translate(mx, mh + 0.7, mz);
            minaretGeos.push(top);
          }
        }
        colliders.push({ kind: "box", minX: minX - 0.25, maxX: maxX + 0.25, minZ: minZ - 0.25, maxZ: maxZ + 0.25, top: h });
        if (name && signs.length < 30) {
          let best: [number, number, number, number] = pts[0].concat(pts[1]) as [number, number, number, number];
          let bestLen = 0;
          for (let i = 0; i < pts.length - 1; i++) {
            const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
            const len = Math.hypot(bx - ax, bz - az);
            if (len > bestLen && len < 60) { bestLen = len; best = [ax, az, bx, bz]; }
          }
          named.push({ name, urdu, cx, cz, edge: best, h });
        }
      } catch { /* malformed footprint */ }
      continue;
    }

    /* ---- named amenity ways without building tag (schools etc.) ---- */
    if (name && tags["amenity"] && closed) {
      const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
      const cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      if (!inMask(cx, cz) && signs.length < 30) {
        named.push({ name, urdu, cx, cz, edge: [pts[0][0], pts[0][1], pts[1][0], pts[1][1]], h: 6 });
      }
    }
  }

  // street trees that ended up inside a building footprint are dropped
  const treesAll = streetTrees.filter((tr) => {
    for (const [minX, maxX, minZ, maxZ] of buildingBoxes)
      if (tr.x > minX - 1 && tr.x < maxX + 1 && tr.z > minZ - 1 && tr.z < maxZ + 1) return false;
    return true;
  }).concat(parkTrees);

  /* ---- merge & add ---- */
  const addMerged = (geos: THREE.BufferGeometry[], mat: THREE.Material | THREE.Material[], shadow = false) => {
    if (!geos.length) return;
    const merged = mergeGeometries(geos, Array.isArray(mat));
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    geos.forEach((gg) => gg.dispose());
  };
  addMerged(roadGeos, MATS.road);
  addMerged(roadMainGeos, MATS.roadMain);
  addMerged(markGeos, MATS.mark);
  addMerged(kerbGeos, MATS.kerb);
  addMerged(footGeos, MATS.footpath);
  addMerged(tunnelWallGeos, MATS.underpass);
  addMerged(parkGeos, MATS.park);
  addMerged(sandGeos, MATS.sand);
  addMerged(waterGeos, MATS.water);
  addMerged(riverGeos, MATS.water);
  addMerged(cartGeos, MATS.cart);
  addMerged(wheelGeos, MATS.wheel);
  addMerged(clothGeos, MATS.canopyCloth);
  addMerged(pillarGeos, MATS.pillar, true);
  addMerged(domeGeos, MATS.dome, true);
  addMerged(minaretGeos, MATS.minaret, true);
  for (let v = 0; v < 4; v++) addMerged(wallGeos[v], MATS.wall[v], true);
  for (let v = 0; v < 2; v++) addMerged(roofGeos[v], ROOF_MATS[v]);

  // real shop signboards on their real buildings (front text + back plate: never mirrored)
  for (const nn of named.slice(0, 30)) {
    const [ax, az, bx, bz] = nn.edge;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 4) continue;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    const sign = makeSignGroup(nn.name, nn.urdu);
    signs.push(sign.userData.textMat as THREE.MeshStandardMaterial);
    const w = Math.min(len * 0.8, 24);
    sign.scale.set(w, w * (nn.urdu ? 160 / 512 : 96 / 512), 1);
    const dirX = -(bz - az) / len, dirZ = (bx - ax) / len;
    const toC = Math.sign((nn.cx - mx) * dirX + (nn.cz - mz) * dirZ) || 1;
    sign.position.set(mx + dirX * toC * -0.5, Math.min(nn.h * 0.55, 7.5), mz + dirZ * toC * -0.5);
    sign.rotation.y = Math.atan2(dirX * toC, dirZ * toC);
    group.add(sign);
  }

  // real trees: instanced trunks + swaying leaf canopies
  if (treesAll.length) {
    const trunks = new THREE.InstancedMesh(trunkGeo, MATS.trunk, treesAll.length);
    const crowns = new THREE.InstancedMesh(treeCanopyGeo, treeCanopyMat, treesAll.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sV = new THREE.Vector3();
    const pV = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    treesAll.forEach((tr, i) => {
      q.setFromAxisAngle(up, (i * 2.399) % (Math.PI * 2));
      sV.set(tr.s, tr.s * (0.9 + (i % 5) * 0.08), tr.s);
      pV.set(tr.x, 0, tr.z);
      m.compose(pV, q, sV);
      trunks.setMatrixAt(i, m);
      crowns.setMatrixAt(i, m);
    });
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    trunks.userData.keepGeo = true;
    crowns.userData.keepGeo = true;
    group.add(trunks, crowns);
  }

  return { ix, iz, group, colliders, signs, roads: roadSamples };
}

/* ---------------- the streaming manager ---------------- */

export class CityManager {
  private tiles = new Map<string, CityTile>();
  private fetching = new Set<string>();
  private buildQueue: { key: string; els: SlimEl[]; ix: number; iz: number }[] = [];
  private failedUntil = 0;
  private q: Collider[] = [];
  private sea: THREE.Mesh;
  loading = false;

  constructor(
    private scene: THREE.Scene,
    private grid: ColliderGrid,
    mobile: boolean
  ) {
    // R stays 2 for both phone & desktop right now; kept for future tuning
    void mobile;
    // The real Arabian Sea south of Clifton beach
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(60000, 26000), MATS.sea);
    this.sea.rotation.x = -Math.PI / 2;
    this.sea.position.set(0, 0.03, SEA_START_Z + 13000);
    this.sea.renderOrder = 1;
    scene.add(this.sea);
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
    timeU.value = performance.now() / 1000;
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
          if (!m.userData.keepGeo) m.geometry?.dispose();
          else (m as THREE.InstancedMesh).dispose?.(); // instanced buffers only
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

  /** Night transition: windows light up across the whole city. */
  setNight(w: number) {
    for (const m of MATS.wall) m.emissiveIntensity = w * 1.45;
  }

  /** A random real road position near the player (for NPCs). */
  randomRoadPoint(px: number, pz: number): { x: number; z: number } | null {
    const cix = Math.floor(px / TILE), ciz = Math.floor(pz / TILE);
    const pool: { x: number; z: number }[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const t = this.tiles.get(this.tileKey(cix + dx, ciz + dz));
        if (t) pool.push(...t.roads);
      }
    if (!pool.length) return null;
    return pool[Math.floor(Math.random() * pool.length)];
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
