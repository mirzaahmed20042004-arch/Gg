/**
 * Fetches the real Karachi city core from the OpenStreetMap Overpass API and
 * converts it into slim per-tile bundles that ship inside the app, so the city
 * appears INSTANTLY (no network needed for the core). Run on GitHub Actions:
 *   node scripts/fetch_karachi.mjs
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
];

const TAGS = [
  "name", "building", "highway", "leisure", "shop", "amenity", "tourism",
  "craft", "office", "landuse", "natural", "waterway", "man_made", "sport",
  "religion", "building:levels", "height", "bridge", "tunnel", "layer",
  "width", "lanes",
];

const toWorld = (lat, lon) => [(lon - LON0) * M_LON, -(lat - LAT0) * M_LAT];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(bbox, tries = 5) {
  const q =
    `[out:json][timeout:120];(` +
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
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    const url = ENDPOINTS[i % ENDPOINTS.length];
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 180000);
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q),
        signal: ctl.signal,
      });
      clearTimeout(timer);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const json = await r.json();
      if (!json || !Array.isArray(json.elements)) throw new Error("bad payload");
      return json.elements;
    } catch (e) {
      lastErr = e;
      console.log(`  retry ${i + 1} (${url}): ${e.message}`);
      await sleep(4000 + i * 6000);
    }
  }
  throw lastErr;
}

function slim(el) {
  const g = [];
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
  const tg = {};
  if (el.tags) for (const k of TAGS) if (el.tags[k] !== undefined) tg[k] = el.tags[k];
  if (!Object.keys(tg).length) return null;
  return { t: el.type === "way" ? "w" : "n", i: el.id, g, tg };
}

const main = async () => {
  const xMin = I0 * TILE, xMax = (I1 + 1) * TILE;
  const zMin = I0 * TILE, zMax = (I1 + 1) * TILE;
  // 3×3 sub-queries of 1200 m each (Overpass prefers smaller queries)
  const boxes = [];
  for (let sx = 0; sx < 3; sx++)
    for (let sz = 0; sz < 3; sz++) {
      const xLo = xMin + sx * 1200, zLo = zMin + sz * 1200;
      const south = LAT0 - (zLo + 1200) / M_LAT;
      const north = LAT0 - zLo / M_LAT;
      const west = LON0 + xLo / M_LON;
      const east = LON0 + (xLo + 1200) / M_LON;
      boxes.push({ south, west, north, east });
    }

  const seen = new Set();
  const all = [];
  for (let bi = 0; bi < boxes.length; bi++) {
    const b = boxes[bi];
    const bbox = `${b.south.toFixed(6)},${b.west.toFixed(6)},${b.north.toFixed(6)},${b.east.toFixed(6)}`;
    console.log(`box ${bi + 1}/${boxes.length}: ${bbox}`);
    const els = await overpass(bbox);
    let added = 0;
    for (const el of els) {
      const dk = el.type + "/" + el.id;
      if (seen.has(dk)) continue;
      seen.add(dk);
      const s = slim(el);
      if (s) { all.push(s); added++; }
    }
    console.log(`  ${els.length} elements (${added} new slim) — total ${all.length}`);
    await sleep(2500);
  }

  // split into the app's tile grid by the element's first world coordinate
  const tiles = {};
  for (const s of all) {
    const ix = Math.floor(s.g[0] / TILE), iz = Math.floor(s.g[1] / TILE);
    if (ix < I0 || ix > I1 || iz < I0 || iz > I1) continue;
    const key = ix + "_" + iz;
    (tiles[key] ??= []).push([s.t, s.i, s.g, s.tg]);
  }
  const out = "project/src/three/karachiTiles.json";
  fs.writeFileSync(out, JSON.stringify(tiles));
  const bytes = fs.statSync(out).size;
  console.log(`\nWROTE ${out} — ${(bytes / 1048576).toFixed(2)} MB, ${Object.keys(tiles).length} tiles, ${all.length} elements`);
  for (const [k, v] of Object.entries(tiles)) console.log(`  ${k}: ${v.length}`);
};
main().catch((e) => { console.error("FETCH FAILED:", e); process.exit(1); });
