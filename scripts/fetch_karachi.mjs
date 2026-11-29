/**
 * Fetches the real Karachi city core from OpenStreetMap and converts it into
 * slim per-tile bundles that ship inside the app, so the city appears
 * INSTANTLY (no network needed for the core). Run on GitHub Actions:
 *   node scripts/fetch_karachi.mjs
 * Primary source: Overpass mirrors. Fallback: OSM API 0.6 (map call).
 * Output: project/src/three/karachiTiles.json  { "ix_iz": SlimEl[], ... }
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

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.osm.ch/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.osm.jp/api/interpreter",
];

const TAGS = [
  "name", "building", "highway", "leisure", "shop", "amenity", "tourism",
  "craft", "office", "landuse", "natural", "waterway", "man_made", "sport",
  "religion", "building:levels", "height", "bridge", "tunnel", "layer",
  "width", "lanes",
];

const UA = "karachi-city-game/1.0 (GitHub Actions; contact: repo owner)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const toWorld = (lat, lon) => [(lon - LON0) * M_LON, -(lat - LAT0) * M_LAT];

/* ---------------- raw element normalisation (shared) ---------------- */

function slimRaw(type, id, nodes, tags) {
  // nodes: array of [lat, lon] in order; tags: raw tag object
  const g = [];
  if (type === "n") {
    if (!nodes.length) return null;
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
  const timer = setTimeout(() => ctl.abort(), 300000);
  try {
    const r = await fetch(url, { ...opt, signal: ctl.signal, headers: { "User-Agent": UA, ...(opt.headers || {}) } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- source 1: Overpass ---------------- */

async function viaOverpass(bbox, body, tries) {
  const q = `[out:json][timeout:180];(${body});out geom;`;
  for (let i = 0; i < tries; i++) {
    const url = ENDPOINTS[i % ENDPOINTS.length];
    const t0 = Date.now();
    try {
      const json = await fetchJSON(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q),
      });
      const n = json?.elements?.length ?? 0;
      console.log(`  OK overpass ${new URL(url).host} in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${n} elements`);
      return json.elements;
    } catch (e) {
      console.log(`  FAIL overpass try#${i + 1} ${new URL(url).host} after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${e.message}`);
      await sleep(8000 + i * 5000);
    }
  }
  return null;
}

/* ---------------- source 2: OSM API 0.6 map call ---------------- */

async function viaOsmApi(bboxArg) {
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bboxArg}`;
  for (let i = 0; i < 6; i++) {
    const t0 = Date.now();
    try {
      const json = await fetchJSON(url, { method: "GET" });
      console.log(`  OK osm-api in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${json?.elements?.length ?? 0} elements`);
      return json.elements;
    } catch (e) {
      console.log(`  FAIL osm-api try#${i + 1} after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${e.message}`);
      await sleep(15000 + i * 10000);
    }
  }
  return null;
}

/** OSM API returns nodes & ways separately — assemble way geometry. */
function assemble(elements, keepPred) {
  const nodeById = new Map();
  for (const el of elements) if (el.type === "node") nodeById.set(el.id, el);
  const out = [];
  for (const el of elements) {
    if (!el.tags || !keepPred(el.tags)) continue;
    if (el.type === "node") {
      out.push(slimRaw("n", el.id, [[el.lat, el.lon]], el.tags));
    } else if (el.type === "way") {
      const pts = [];
      let missing = false;
      for (const nid of el.nodes ?? []) {
        const nd = nodeById.get(nid);
        if (!nd) { missing = true; break; }
        pts.push([nd.lat, nd.lon]);
      }
      if (missing) continue; // clipped way at the bbox edge
      out.push(slimRaw("w", el.id, pts, el.tags));
    }
  }
  return out.filter(Boolean);
}

const main = async () => {
  const south = LAT0 - (I1 + 1) * TILE / M_LAT;
  const north = LAT0 - I0 * TILE / M_LAT;
  const west = LON0 + I0 * TILE / M_LON;
  const east = LON0 + (I1 + 1) * TILE / M_LON;
  const bboxOverpass = `${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)}`;
  const bboxApi = `${west.toFixed(6)},${south.toFixed(6)},${east.toFixed(6)},${north.toFixed(6)}`;
  console.log("bbox(s,w,n,e):", bboxOverpass);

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

  const isBld = (t) => t.building !== undefined;
  const isRest = (t) =>
    t.highway !== undefined || t.leisure !== undefined ||
    (t.name !== undefined && (t.shop !== undefined || t.amenity !== undefined || t.tourism !== undefined));

  /* ---- PRIMARY: OSM API 0.6 map call (complete nodes+ways with tags for the bbox) ---- */
  const els = await viaOsmApi(bboxApi);
  let got = 0;
  if (els && els.length > 1000) {
    got += collect(assemble(els, isBld));
    got += collect(assemble(els, isRest));
    console.log(`OSM API produced ${got} slim elements`);
  }

  /* ---- FALLBACK: Overpass mirrors, 2x2 sub-boxes to keep queries light ---- */
  if (got < 1000) {
    console.log("falling back to Overpass mirrors with 2x2 sub-boxes...");
    const boxes = [];
    for (const sx of [0, 1]) for (const sz of [0, 1]) {
      const xLo = west + sx * (east - west) / 2, zLo = south + sz * (north - south) / 2;
      const s2 = LAT0 - (zLo + 1800) / M_LAT, n2 = LAT0 - zLo / M_LAT;
      const w2 = LON0 + xLo / M_LON, e2 = LON0 + (xLo + 1800) / M_LON;
      boxes.push(`${s2.toFixed(6)},${w2.toFixed(6)},${n2.toFixed(6)},${e2.toFixed(6)}`);
    }
    for (const bb of boxes) {
      const b1 = await viaOverpass(bb, `way["building"](${bb})`, 4);
      if (b1) collect(b1.map((el) => slimRaw(el.type === "way" ? "w" : "n", el.id, el.geometry?.map((q) => [q?.lat, q?.lon]) ?? [[el.lat, el.lon]], el.tags)).filter(Boolean));
      await sleep(4000);
      const b2 = await viaOverpass(bb,
        `way["highway"](${bb});` +
        `node["shop"]["name"](${bb});` +
        `node["amenity"]["name"](${bb});` +
        `node["tourism"]["name"](${bb});` +
        `way["shop"]["name"](${bb});` +
        `way["amenity"]["name"](${bb});` +
        `way["tourism"]["name"](${bb});` +
        `way["leisure"](${bb})`, 4);
      if (b2) collect(b2.map((el) => slimRaw(el.type === "way" ? "w" : "n", el.id, el.geometry?.map((q) => [q?.lat, q?.lon]) ?? [[el.lat, el.lon]], el.tags)).filter(Boolean));
      await sleep(4000);
    }
  }

  /* ---- split into the app's tile grid by the first world coordinate ---- */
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

  if (all.length < 500) {
    console.log("TOO LITTLE DATA — failing the run so it is retried");
    process.exit(1);
  }
};
main().catch((e) => { console.error("FETCH FAILED:", e); process.exit(1); });
