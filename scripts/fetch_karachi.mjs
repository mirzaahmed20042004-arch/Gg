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

async function overpass(body, label, tries = 10) {
  const q = `[out:json][timeout:180];(${body});out geom;`;
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    const url = ENDPOINTS[i % ENDPOINTS.length];
    const t0 = Date.now();
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 240000);
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q),
        signal: ctl.signal,
      });
      clearTimeout(timer);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const json = await r.json();
      const n = json?.elements?.length ?? 0;
      console.log(`  OK ${label} via ${new URL(url).host} in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${n} elements`);
      return json.elements;
    } catch (e) {
      lastErr = e;
      console.log(`  FAIL ${label} try#${i + 1} ${new URL(url).host} after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${e.message}`);
      await sleep(12000 + i * 8000);
    }
  }
  console.log(`  GIVING UP on ${label}: ${lastErr?.message}`);
  return [];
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
  // One query over the whole ±1800 m area (Overpass handles this comfortably)
  const south = LAT0 - (I1 + 1) * TILE / M_LAT;
  const north = LAT0 - I0 * TILE / M_LAT;
  const west = LON0 + I0 * TILE / M_LON;
  const east = LON0 + (I1 + 1) * TILE / M_LON;
  const bbox = `${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)}`;
  console.log("bbox:", bbox);

  const all = [];
  const seen = new Set();
  const collect = (els) => {
    let added = 0;
    for (const el of els) {
      const dk = el.type + "/" + el.id;
      if (seen.has(dk)) continue;
      seen.add(dk);
      const s = slim(el);
      if (s) { all.push(s); added++; }
    }
    return added;
  };

  // two focused queries: (1) buildings, (2) roads + named POIs + parks
  const b1 = await overpass(
    `way["building"](${bbox})`, "buildings"
  );
  const added1 = collect(b1);
  console.log(`buildings collected: ${added1}`);

  await sleep(8000);

  const b2 = await overpass(
    `way["highway"](${bbox});` +
    `node["shop"]["name"](${bbox});` +
    `node["amenity"]["name"](${bbox});` +
    `node["tourism"]["name"](${bbox});` +
    `way["shop"]["name"](${bbox});` +
    `way["amenity"]["name"](${bbox});` +
    `way["tourism"]["name"](${bbox});` +
    `way["leisure"](${bbox})`,
    "roads+POIs"
  );
  const added2 = collect(b2);
  console.log(`roads/POIs collected: ${added2}`);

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

  if (all.length < 500) {
    console.log("TOO LITTLE DATA — failing the run so it is retried");
    process.exit(1);
  }
};
main().catch((e) => { console.error("FETCH FAILED:", e); process.exit(1); });
