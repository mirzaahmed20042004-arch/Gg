/**
 * Fetches the real Karachi city core from OpenStreetMap into slim per-tile
 * bundles shipped inside the app (instant city on first load).
 * Sources: OSM API 0.6 map calls per 1.2 km box (primary — complete & reliable
 * for small areas), Overpass mirrors as fallback. Overpass map servers reject
 * large queries (502/400/out-of-memory), so we always go small & many.
 * Output: project/src/three/karachiTiles.json  { "ix_iz": [t,id,g,tg][], ... }
 */
import fs from "node:fs";

const LAT0 = 24.85695; // Frere Hall — exact centre of the game world
const LON0 = 67.03305;
const K = Math.PI / 180;
const EARTH_R = 6378137;
const M_LAT = EARTH_R * K;
const M_LON = M_LAT * Math.cos(LAT0 * K);
const TILE = 600;
const I0 = -3, I1 = 2; // bundle tile index range: ±1800 m of real Saddar & surroundings

const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

const TAGS = [
  "name", "name:ur", "building", "highway", "leisure", "shop", "amenity", "tourism",
  "craft", "office", "landuse", "natural", "waterway", "water", "man_made", "sport",
  "religion", "building:levels", "height", "bridge", "tunnel", "layer",
  "width", "lanes", "surface",
];

const UA = "karachi-city-game/1.0 (open source game; GitHub Actions)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toWorld = (lat, lon) => [(lon - LON0) * M_LON, -(lat - LAT0) * M_LAT];

/* ---------------- slim transform ---------------- */

function slimRaw(type, id, nodes, tags) {
  const g = [];
  if (type === "n") {
    if (!nodes.length || nodes[0][0] == null) return null;
    const [x, z] = toWorld(nodes[0][0], nodes[0][1]);
    g.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10);
  } else {
    for (const [la, lo] of nodes) {
      if (la == null || lo == null) continue;
      const [x, z] = toWorld(la, lo);
      const lx = Math.round(x * 10) / 10, lz = Math.round(z * 10) / 10;
      const n = g.length;
      if (n >= 2 && Math.abs(lx - g[n - 2]) < 0.4 && Math.abs(lz - g[n - 1]) < 0.4) continue;
      g.push(lx, lz);
    }
    if (g.length < 4) return null;
  }
  const tg = {};
  if (tags) for (const k of TAGS) if (tags[k] !== undefined) tg[k] = tags[k];
  if (!Object.keys(tg).length) return null;
  return { t: type, i: id, g, tg };
}

async function fetchJSON(url, opt) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 150000);
  try {
    const r = await fetch(url, { ...opt, signal: ctl.signal, headers: { "User-Agent": UA, ...(opt.headers || {}) } });
    if (!r.ok) {
      let body = "";
      try { body = (await r.text()).slice(0, 260).replace(/\s+/g, " "); } catch { /* ignore */ }
      throw new Error("HTTP " + r.status + (body ? " | " + body : ""));
    }
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

const isBld = (t) => t.building !== undefined;
const isRest = (t) =>
  t.highway !== undefined || t.leisure !== undefined ||
  t.natural !== undefined || t.waterway !== undefined ||
  (t.name !== undefined && (t.shop !== undefined || t.amenity !== undefined || t.tourism !== undefined));

/** OSM API returns nodes & ways separately — assemble way geometry. */
function assemble(elements) {
  const nodeById = new Map();
  for (const el of elements) if (el.type === "node") nodeById.set(el.id, el);
  const out = [];
  for (const el of elements) {
    if (!el.tags || !(isBld(el.tags) || isRest(el.tags))) continue;
    if (el.type === "node") {
      const s = slimRaw("n", el.id, [[el.lat, el.lon]], el.tags);
      if (s) out.push(s);
    } else if (el.type === "way") {
      const pts = [];
      let missing = false;
      for (const nid of el.nodes ?? []) {
        const nd = nodeById.get(nid);
        if (!nd) { missing = true; break; }
        pts.push([nd.lat, nd.lon]);
      }
      if (missing) continue; // clipped way at the box edge
      const s = slimRaw("w", el.id, pts, el.tags);
      if (s) out.push(s);
    }
  }
  return out;
}

/* ---------------- sources ---------------- */

async function osmApiBox(w, s, e, n, tries = 3) {
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${w.toFixed(6)},${s.toFixed(6)},${e.toFixed(6)},${n.toFixed(6)}`;
  for (let i = 0; i < tries; i++) {
    const t0 = Date.now();
    try {
      const json = await fetchJSON(url, { method: "GET" });
      const nel = json?.elements?.length ?? 0;
      console.log(`  OK osm-api in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${nel} raw elements`);
      return json.elements;
    } catch (err) {
      console.log(`  FAIL osm-api try#${i + 1} after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${err.message}`);
      await sleep(6000 + i * 6000);
    }
  }
  return null;
}

async function overpassBox(w, s, e, n, tries = 4) {
  const bbox = `${s.toFixed(6)},${w.toFixed(6)},${n.toFixed(6)},${e.toFixed(6)}`;
  const q = `[out:json][timeout:120];(way["building"](${bbox});way["highway"](${bbox});node["shop"]["name"](${bbox});node["amenity"]["name"](${bbox});node["tourism"]["name"](${bbox});way["shop"]["name"](${bbox});way["amenity"]["name"](${bbox});way["tourism"]["name"](${bbox});way["leisure"](${bbox}););out geom;`;
  for (let i = 0; i < tries; i++) {
    const url = OVERPASS[i % OVERPASS.length];
    const t0 = Date.now();
    try {
      const json = await fetchJSON(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q),
      });
      console.log(`  OK overpass ${new URL(url).host} in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${json?.elements?.length ?? 0} elements`);
      return json.elements;
    } catch (err) {
      console.log(`  FAIL overpass try#${i + 1} ${new URL(url).host} after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${err.message}`);
      await sleep(5000 + i * 4000);
    }
  }
  return null;
}

/** Overpass raw elements → slim list. */
function overpassSlim(elements) {
  const out = [];
  for (const el of elements) {
    const nodes = el.type === "way" ? (el.geometry ?? []).map((p) => [p?.lat, p?.lon]) : [[el.lat, el.lon]];
    const s = slimRaw(el.type === "way" ? "w" : "n", el.id, nodes, el.tags ?? {});
    if (s) out.push(s);
  }
  return out;
}

const main = async () => {
  const xMin = I0 * TILE, xMax = (I1 + 1) * TILE;
  const zMin = I0 * TILE, zMax = (I1 + 1) * TILE;

  // 3×3 boxes of 1.2 km — under every API's per-call limits
  const boxes = [];
  for (let sx = 0; sx < 3; sx++)
    for (let sz = 0; sz < 3; sz++) {
      const w = LON0 + (xMin + sx * 1200) / M_LON;
      const e = LON0 + (xMin + sx * 1200 + 1200) / M_LON;
      const s = LAT0 - (zMin + sz * 1200 + 1200) / M_LAT;
      const n = LAT0 - (zMin + sz * 1200) / M_LAT;
      boxes.push({ w, s, e, n });
    }

  const all = [];
  const seen = new Set();
  const collect = (list) => {
    let added = 0;
    for (const s of list) {
      const dk = s.t + "/" + s.i;
      if (seen.has(dk)) continue;
      seen.add(dk);
      all.push([s.t, s.i, s.g, s.tg]);
      added++;
    }
    return added;
  };

  const failedBoxes = [];
  for (let bi = 0; bi < boxes.length; bi++) {
    const b = boxes[bi];
    console.log(`box ${bi + 1}/${boxes.length}`);
    const els = await osmApiBox(b.w, b.s, b.e, b.n);
    let added = 0;
    if (els && els.length) added = collect(assemble(els));
    if (added < 50) {
      console.log("  osm-api thin — trying overpass for this box...");
      await sleep(3000);
      const oels = await overpassBox(b.w, b.s, b.e, b.n);
      if (oels) added += collect(overpassSlim(oels));
    }
    console.log(`  box total: ${added} slim elements`);
    if (added === 0) failedBoxes.push(bi + 1);
    await sleep(2500);
  }

  const tiles = {};
  for (const s of all) {
    const ix = Math.floor(s[2][0] / TILE), iz = Math.floor(s[2][1] / TILE);
    if (ix < I0 || ix > I1 || iz < I0 || iz > I1) continue;
    const key = ix + "_" + iz;
    (tiles[key] ??= []).push(s);
  }
  const out = "project/src/three/karachiTiles.json";
  fs.writeFileSync(out, JSON.stringify(tiles));
  const bytes = fs.statSync(out).size;
  console.log(`\nWROTE ${out} — ${(bytes / 1048576).toFixed(2)} MB, ${Object.keys(tiles).length} tiles, ${all.length} elements`);
  for (const [k, v] of Object.entries(tiles)) console.log(`  ${k}: ${v.length}`);
  if (failedBoxes.length) console.log("boxes with zero data:", failedBoxes.join(", "));

  if (all.length < 500) {
    console.log("TOO LITTLE DATA — failing the run so it is retried");
    process.exit(1);
  }
};
main().catch((e) => { console.error("FETCH FAILED:", e); process.exit(1); });
