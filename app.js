/* PantryTicker MVP — vanilla JS.
   Flow: scan barcode -> Open Food Facts lookup -> user confirms bought/expiry
   dates only -> saved on this device (localStorage). No accounts, no feed,
   nothing engineered to keep you here. */

"use strict";

const ITEMS_KEY = "pantryticker.items.v1";
const THEME_KEY = "pantryticker.theme.v1";
const SHELF_KEY = "pantryticker.shelflife.v1";
const ZXING_URL = "https://unpkg.com/@zxing/library@0.20.0/umd/index.min.js";
const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";

const $ = (id) => document.getElementById(id);
const els = {
  items: $("items"),
  empty: $("empty-state"),
  count: $("count-label"),
  status: $("status-line"),
  scanner: $("scanner"),
  scannerVideo: $("scanner-video"),
  scannerError: $("scanner-error"),
  confirmSheet: $("confirm-sheet"),
  lookupNote: $("lookup-note"),
  duplicateNote: $("duplicate-note"),
  codeLine: $("code-line"),
  formError: $("form-error"),
  fName: $("f-name"),
  fPurchase: $("f-purchase"),
  fExpiry: $("f-expiry"),
  fPackaged: $("f-packaged"),
  unlabelledRow: $("unlabelled-row"),
  unlabelledText: $("unlabelled-text"),
  photoLightbox: $("photo-lightbox"),
  lightboxImg: $("lightbox-img"),
  fQty: $("f-qty"),
  settingsSheet: $("settings-sheet"),
  dateScanner: $("date-scanner"),
  dateVideo: $("date-video"),
  dateStatus: $("date-status"),
  dateProductLine: $("date-product-line"),
  guideFrame: $("guide-frame"),
  sharpRow: $("sharp-row"),
  sharpFill: $("sharp-fill"),
  torchBtn: $("torch-btn"),
  engineNote: $("engine-note"),
  dateStage: $("date-stage"),
  dateFrozen: $("date-frozen"),
  scanTarget: $("scan-target"),
  foundBox: $("found-box"),
  photoCompare: $("photo-compare"),
  dbFigure: $("db-figure"),
  dbPhoto: $("db-photo"),
  packFigure: $("pack-figure"),
  packPhoto: $("pack-photo"),
  detail: $("item-detail"),
  detailPhoto: $("detail-photo"),
  detailFallback: $("detail-fallback"),
  detailKicker: $("detail-kicker"),
  detailDotnum: $("detail-dotnum"),
  detailDaysText: $("detail-days-text"),
  detailName: $("detail-name"),
  detailExpiry: $("detail-expiry"),
  detailMeta: $("detail-meta"),
  detailUsed: $("detail-used"),
  detailUsedLabel: $("detail-used-label"),
  detailRemove: $("detail-remove"),
  detailRemoveLabel: $("detail-remove-label"),
};

let items = loadItems();
let pending = null;      // { code, name, brand, image, found }
let editingId = null;    // item id when editing, else null
let expiryTouched = false;
let scanStream = null;
let scanReader = null;
let scanRaf = null;
let scanHandled = false;
let dateStream = null;
let sharpTimer = null;
let torchOn = false;
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
function animationPause(ms) {
  return new Promise((resolve) => setTimeout(resolve, REDUCED_MOTION ? 60 : ms));
}

let sheetDbImage = "";    // database photo shown in confirm sheet
let sheetDbHQ = "";       // high-quality database photo for the detail card
let currentDetailId = null;
let detailRemoveArmed = false;
let detailRemoveTimer = null;
let sheetPackPhoto = "";  // user's captured pack photo (data URL) for this sheet
let pendingUnlabelled = null; // date found without a readable title

/* ---------- storage ---------- */

function loadItems() {
  try {
    const raw = localStorage.getItem(ITEMS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isValidItem) : [];
  } catch (_) {
    return [];
  }
}

function isValidItem(it) {
  return it && typeof it === "object" && typeof it.name === "string" && it.name.trim() !== "";
}

function saveItems() {
  // Pack photos are the only bulky part: if storage fills up, drop the
  // oldest pack photos first — never lose the dates themselves.
  for (let attempt = 0; attempt <= items.length; attempt++) {
    try {
      localStorage.setItem(ITEMS_KEY, JSON.stringify(items));
      return true;
    } catch (_) {
      const oldest = [...items]
        .filter((it) => it.packPhoto)
        .sort((a, b) => String(a.purchaseDate || "").localeCompare(String(b.purchaseDate || "")))[0];
      if (!oldest) break;
      oldest.packPhoto = "";
      setStatus("Saved. Oldest photo dropped — storage full.");
    }
  }
  setStatus("Could not save on this device.");
  return false;
}

/* ---------- dates ---------- */

function todayISO() {
  const d = new Date();
  return toISODate(d.getFullYear(), d.getMonth(), d.getDate());
}

function toISODate(y, m, d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${y}-${pad(m + 1)}-${pad(d)}`;
}

function parseISODate(iso) {
  if (!iso) return null;
  const parts = String(iso).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function daysUntil(iso) {
  const target = parseISODate(iso);
  if (!target) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86400000);
}

function prettyDate(iso) {
  const d = parseISODate(iso);
  if (!d) return "";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function daysLabel(diff) {
  if (diff === null) return "no date";
  if (diff < 0) return diff === -1 ? "expired yesterday" : `expired ${-diff}d ago`;
  if (diff === 0) return "expires today";
  if (diff === 1) return "tomorrow";
  return `${diff} days`;
}

/* ---------- shelf-life memory (your own packs teach the app) ---------- */

function loadShelfLife() {
  try {
    const raw = localStorage.getItem(SHELF_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

function rememberShelfLife(code, purchaseISO, expiryISO) {
  if (!code || !purchaseISO || !expiryISO) return;
  const p = parseISODate(purchaseISO);
  const e = parseISODate(expiryISO);
  if (!p || !e) return;
  const days = Math.round((e - p) / 86400000);
  if (days <= 0 || days > 3650) return;
  const map = loadShelfLife();
  map[code] = days;
  try { localStorage.setItem(SHELF_KEY, JSON.stringify(map)); } catch (_) {}
}

function suggestedExpiryFor(code, purchaseISO) {
  if (!code || !purchaseISO) return "";
  const days = loadShelfLife()[code];
  const p = parseISODate(purchaseISO);
  if (!days || !p) return "";
  const e = new Date(p);
  e.setDate(e.getDate() + days);
  return toISODate(e.getFullYear(), e.getMonth(), e.getDate());
}

/* ---------- printed-date parsing (OCR text + GS1) ---------- */

function lastDayISO(year, month1to12) {
  const d = new Date(year, month1to12, 0); // day 0 of next month = last day
  return toISODate(d.getFullYear(), d.getMonth(), d.getDate());
}

function validISODate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return "";
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return "";
  const now = new Date();
  const max = new Date(now.getFullYear() + 6, now.getMonth(), now.getDate());
  if (dt < new Date(2000, 0, 1) || dt > max) return "";
  return toISODate(y, m - 1, d);
}

function expandYear(yy) {
  yy = Number(yy);
  return yy < 70 ? 2000 + yy : 1900 + yy;
}

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 };

function tryDMY(day, month, year) {
  const iso = validISODate(year, month, day);
  if (iso) return iso;
  // Fallback only when day-first is impossible (e.g. US-style 05/28/2027)
  if (day <= 12 && month > 12) return validISODate(year, day, month);
  return "";
}

// Year interpretations for a captured year group. A 4-digit group beyond
// the plausible window (2000..next 6 years) usually means a 2-digit year
// fused with the following time digits by OCR, e.g. a "DD/MM/YYHH:MM"
// token — so try the full year, then first-two and last-two
// digits as YY. This killed the "31 May 2720" bug from the real packet.
function tryDateWithYear(day, month, yearStr) {
  const variants = [];
  if (yearStr.length === 2) {
    variants.push(expandYear(yearStr));
  } else if (yearStr.length === 4) {
    variants.push(Number(yearStr), expandYear(yearStr.slice(0, 2)), expandYear(yearStr.slice(2)));
  } else {
    variants.push(Number(yearStr));
  }
  for (const y of variants) {
    const iso = tryDMY(day, month, y);
    if (iso) return iso;
  }
  return "";
}

function plausibleYear(y) {
  const now = new Date();
  return y >= 2000 && y <= now.getFullYear() + 6;
}

function parseDateInSegment(segment, allowCompact) {
  const s = " " + String(segment || "").toUpperCase() + " ";
  let mm;

  // 12 JAN 27 / 12-JAN-2027
  mm = s.match(/(\d{1,2})[\s\-\.](JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*[\s\-\.\/]*(\d{2,4})/);
  if (mm && MONTHS[mm[2]]) {
    const iso = validISODate(expandYear(mm[3].length === 2 ? mm[3] : mm[3].slice(2)), MONTHS[mm[2]], Number(mm[1]));
    if (iso) return iso;
  }
  // JAN 2027 -> last day of that month (packs print month-year like this).
  // Year must be plausible; a fused "MAY 2720" is reinterpreted as MAY 27.
  mm = s.match(/(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*[\s\-\.\/]*(\d{4})/);
  if (mm && MONTHS[mm[1]]) {
    const candidates = [Number(mm[2]), expandYear(mm[2].slice(0, 2)), expandYear(mm[2].slice(2))];
    for (const y of candidates) {
      if (!plausibleYear(y)) continue;
      const iso = lastDayISO(y, MONTHS[mm[1]]);
      if (iso) return iso;
    }
  }
  // DD/MM/YYYY with slashes, dots, dashes OR SPACES between the parts.
  // Indian inkjet stamps often print "28 5 2027", and OCR drops slashes.
  mm = s.match(/\b(\d{1,2})[\s\/\-.]+(\d{1,2})[\s\/\-.]+(\d{2,4})\b/);
  if (mm) {
    const iso = tryDateWithYear(Number(mm[1]), Number(mm[2]), mm[3]);
    if (iso) return iso;
  }
  if (allowCompact) {
    // Compact/grouped stamps, only trusted next to a USE BY / EXP label:
    // 28052027 (DDMMYYYY), 3010 2026 (DDMM YYYY), 285 2027 (DD M YYYY with
    // the slash lost), 280527 (DDMMYY).
    mm = s.match(/\b(\d{2})[\s\/\-\.]*(\d{2})[\s\/\-\.]*(\d{4})\b/);
    if (mm) { const iso = tryDateWithYear(Number(mm[1]), Number(mm[2]), mm[3]); if (iso) return iso; }
    mm = s.match(/\b(\d{2})[\s\/\-\.]*(\d)[\s\/\-\.]*(\d{4})\b/);
    if (mm) { const iso = tryDateWithYear(Number(mm[1]), Number(mm[2]), mm[3]); if (iso) return iso; }
    mm = s.match(/\b(\d)(\d{2})[\s\/\-\.]*(\d{4})\b/);
    if (mm) { const iso = tryDateWithYear(Number(mm[1]), Number(mm[2]), mm[3]); if (iso) return iso; }
    mm = s.match(/\b(\d{2})(\d{2})(\d{2})\b/);
    if (mm) { const iso = validISODate(expandYear(mm[3]), Number(mm[2]), Number(mm[1])); if (iso) return iso; }
  }
  // MM/YYYY -> last day of month, year plausibility-bounded (the fused
  // "5/2720" case must never become May 2720 again).
  mm = s.match(/\b(0?[1-9]|1[0-2])[\s\/\-.]+(\d{4})\b/);
  if (mm) {
    const candidates = [Number(mm[2]), expandYear(mm[2].slice(0, 2)), expandYear(mm[2].slice(2))];
    for (const y of candidates) {
      if (!plausibleYear(y)) continue;
      const iso = lastDayISO(y, Number(mm[1]));
      if (iso) return iso;
    }
  }
  return "";
}

function parsePrintedDate(text) {
  if (!text) return "";
  const raw = String(text).toUpperCase();
  // Labelled dates first: USE BY (common on Indian packs), BEST BEFORE,
  // EXP... The date is often printed on the line BELOW the label.
  const contexts = [];
  const ctxRe = /(USE\s*BY|USEBY|BEST\s*BEFORE|BEST\s*BY|EXPIRY|EXP|BBE|BB)(?![A-Z])[^0-9]{0,18}([0-9][0-9A-Z\-\/\.\s]{2,32})/g;
  let m;
  while ((m = ctxRe.exec(raw)) !== null) contexts.push(m[2]);
  for (const segment of contexts) {
    const iso = parseDateInSegment(segment, true);
    if (iso) return iso;
  }
  // A labelled date existed but is unreadable: return nothing rather than
  // guessing a PKD (packaged) / MFG date elsewhere on the stamp.
  if (contexts.length) return "";
  // No label at all: ignore PKD/MFG/batch lines, then generic patterns.
  const cleaned = raw.replace(/(PKD|MFG|MFD|PACKED|MANUFACTURED|BATCH)[^\n]*/g, " ");
  return parseDateInSegment(cleaned, false);
}

function parseGS1(raw) {
  // GS1 DataMatrix/QR payloads: (01)GTIN (17)YYMMDD expiry (11)production ...
  const text = String(raw || "").replace(/\u001d/g, "");
  const get = (ai) => {
    const mm = text.match(new RegExp(`\\(${ai}\\)([0-9A-Za-z\\-]+)`));
    return mm ? mm[1] : "";
  };
  let gtin = get("01").replace(/\D/g, "");
  if (gtin.length === 14 && gtin.startsWith("0")) gtin = gtin.slice(1); // GTIN-14 -> EAN-13
  const exp = get("17");
  let expiry = "";
  if (/^\d{6}$/.test(exp)) {
    const y = expandYear(exp.slice(0, 2));
    const mo = Number(exp.slice(2, 4));
    const d = Number(exp.slice(4, 6));
    expiry = d === 0 ? lastDayISO(y, mo) : validISODate(y, mo, d);
  }
  return { gtin, expiry };
}

/* ---------- render ---------- */

function sortedItems() {
  return [...items].sort((a, b) => {
    const da = daysUntil(a.expiryDate);
    const db = daysUntil(b.expiryDate);
    if (da === null && db === null) return a.name.localeCompare(b.name);
    if (da === null) return 1;
    if (db === null) return -1;
    return da - db || a.name.localeCompare(b.name);
  });
}

function render() {
  els.items.replaceChildren();
  const sorted = sortedItems();
  els.count.innerHTML = sorted.length
    ? `<span class="dot-num">${sorted.length}</span> item${sorted.length === 1 ? "" : "s"}`
    : "";

  for (const item of sorted) {
    els.items.appendChild(renderItem(item));
  }
}

const TILE_SHAPES = ["jar", "bottle", "can", "box", "bag", "carton", "tub", "tube"];

/* Trim near-white margins from a packshot so the product stands larger
   inside its white silhouette. Crops a rectangle only (no background
   removal): white label areas inside the product are untouched. Any
   failure (CORS/network) leaves the original photo as-is. */
function trimWhiteBorders(img) {
  try {
    const MAX = 640;
    const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const isPaper = (i) => {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      return r > 240 && g > 240 && b > 240 && (Math.max(r, g, b) - Math.min(r, g, b)) < 18;
    };
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!isPaper((y * w + x) * 4)) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return null;
    const bw0 = maxX - minX + 1, bh0 = maxY - minY + 1;
    if (bw0 >= w * 0.97 && bh0 >= h * 0.97) return null;
    // Feather, don't crop: pad the trimmed photo by 10px on white, blur
    // that frame hard, then lay the sharp photo back inset by 10px. The
    // visible blend is a 20px band straddling the old edge (10px blurred
    // inside + 10px blurred outside); the product interior — labels and
    // text included — stays perfectly sharp.
    const FEATHER = 10;
    const crop = document.createElement("canvas");
    crop.width = bw0; crop.height = bh0;
    crop.getContext("2d").drawImage(c, minX, minY, bw0, bh0, 0, 0, bw0, bh0);
    const padded = document.createElement("canvas");
    padded.width = bw0 + FEATHER * 2; padded.height = bh0 + FEATHER * 2;
    const pctx = padded.getContext("2d");
    pctx.fillStyle = "#ffffff";
    pctx.fillRect(0, 0, padded.width, padded.height);
    pctx.drawImage(crop, FEATHER, FEATHER);
    const blurred = document.createElement("canvas");
    blurred.width = padded.width; blurred.height = padded.height;
    const bctx = blurred.getContext("2d");
    bctx.fillStyle = "#ffffff";
    bctx.fillRect(0, 0, blurred.width, blurred.height);
    bctx.filter = "blur(12px)";
    bctx.drawImage(padded, 0, 0);
    bctx.filter = "none";
    const out = document.createElement("canvas");
    out.width = padded.width; out.height = padded.height;
    const octx = out.getContext("2d");
    octx.drawImage(blurred, 0, 0);
    if (bw0 > FEATHER * 3 && bh0 > FEATHER * 3) {
      octx.drawImage(crop, FEATHER * 2, FEATHER * 2, bw0 - FEATHER * 2, bh0 - FEATHER * 2);
    } else {
      octx.drawImage(crop, FEATHER, FEATHER);
    }
    return out.toDataURL("image/jpeg", 0.88);
  } catch (_) {
    return null;
  }
}

/* Procedural tile silhouettes: each product gets its own shape variation
   from a deterministic seed (barcode, else name+brand), so a product's
   card looks the same every visit but no two cards are identical.
   Known packaging (Open Food Facts shape) picks the container family;
   unknown products get a seeded organic blob. The clip-path is applied
   to the tile wrapper — the shape IS the card, photo inside it. */
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tileClipPath(item) {
  const shape = TILE_SHAPES.includes(item.packagingShape) ? item.packagingShape : "blob";
  const rnd = mulberry32(hashSeed(`${item.code || ""}|${item.name || ""}|${item.brand || ""}`));
  const v = (min, max) => +(min + rnd() * (max - min)).toFixed(1);
  const P = (pts) => `polygon(${pts.map((p) => `${p[0]}% ${p[1]}%`).join(", ")})`;
  switch (shape) {
    case "jar": {
      const lid = v(30, 40), sh = v(18, 30), bw = v(43, 48), bc = v(6, 12);
      return P([[50 - lid, 4], [50 + lid, 4], [50 + lid + 2, 10], [50 + bw, sh], [50 + bw, 100 - bc], [50 + bw - 6, 100], [50 - bw + 6, 100], [50 - bw, 100 - bc], [50 - bw, sh], [50 - lid - 2, 10]]);
    }
    case "bottle": {
      const neck = v(9, 14), nh = v(12, 20), shY = v(34, 46), bw = v(42, 48);
      return P([[50 - neck, 0], [50 + neck, 0], [50 + neck, nh], [50 + bw - 4, shY], [50 + bw, shY + 8], [50 + bw, 100], [50 - bw, 100], [50 - bw, shY + 8], [50 - bw + 4, shY], [50 - neck, nh]]);
    }
    case "can": {
      const w = v(42, 47), t = v(3, 7);
      return P([[50 - w + t, 2], [50 + w - t, 2], [50 + w, t + 4], [50 + w, 100 - t - 4], [50 + w - t, 98], [50 - w + t, 98], [50 - w, 100 - t - 4], [50 - w, t + 4]]);
    }
    case "box": {
      const ix = v(1, 4), ch = v(5, 9);
      return P([[ix + ch, 3], [100 - ix - ch, 3], [100 - ix, 3 + ch], [100 - ix, 100], [ix, 100], [ix, 3 + ch]]);
    }
    case "bag": {
      const w = v(42, 47), teeth = 8, pts = [];
      for (let i = 0; i < teeth; i++) pts.push([50 - w + (2 * w * i) / teeth, i % 2 ? 3 : 8]);
      pts.push([50 + w, 12], [50 + w, 95], [50 + w - 5, 100], [50 - w + 5, 100], [50 - w, 95], [50 - w, 12]);
      return P(pts);
    }
    case "carton": {
      const apex = v(44, 56), w = v(42, 47);
      return P([[apex, 0], [50 + w, 16], [50 + w, 100], [50 - w, 100], [50 - w, 16]]);
    }
    case "tub": {
      const tw = v(46, 50), bw = v(36, 42);
      return P([[50 - tw, 10], [50 + tw, 10], [50 + bw, 100], [50 - bw, 100]]);
    }
    case "tube": {
      const tw = v(26, 34), nw = v(18, 26);
      return P([[50 - tw, 2], [50 + tw, 2], [50 + tw - 6, 30], [50 + nw, 94], [50 + nw - 4, 100], [50 - nw + 4, 100], [50 - nw, 94], [50 - tw + 6, 30]]);
    }
    default: {
      const n = 14, pts = [];
      const radii = Array.from({ length: n }, () => v(41, 50));
      for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n;
        const r = (radii[(i - 1 + n) % n] + radii[i] * 2 + radii[(i + 1) % n]) / 4;
        pts.push([+(50 + r * Math.cos(a)).toFixed(1), +(50 + r * Math.sin(a)).toFixed(1)]);
      }
      return P(pts);
    }
  }
}

function renderItem(item) {
  const li = document.createElement("li");
  li.className = "item shape-" + (TILE_SHAPES.includes(item.packagingShape) ? item.packagingShape : "blob");

  const openEdit = () => openConfirmSheet({
    code: item.code || "",
    name: item.name,
    brand: item.brand || "",
    image: item.image || "",
    imageHQ: item.imageHQ || "",
    packagingShape: item.packagingShape || "",
    found: true,
  }, item);

  // Tile background: the clean database product photo first, then the
  // smaller database photo, then your own pack photo; a letter panel
  // only if every image source fails. (Backgrounds are decorative —
  // the item name beside them carries the meaning.)
  const candidates = [...new Set([item.imageHQ, item.image, item.packPhoto].filter(Boolean))];
  const thumb = document.createElement(candidates.length ? "img" : "div");
  thumb.className = candidates.length ? "thumb" : "thumb thumb-fallback";
  if (candidates.length) {
    thumb.alt = "";
    thumb.setAttribute("aria-hidden", "true");
    thumb.loading = "lazy";
    let ci = 0;
    thumb.addEventListener("error", () => {
      ci += 1;
      if (ci < candidates.length) {
        thumb.src = candidates[ci];
        return;
      }
      const fb = document.createElement("div");
      fb.className = "thumb thumb-fallback";
      fb.textContent = (item.name.trim()[0] || "?").toUpperCase();
      fb.setAttribute("aria-hidden", "true");
      thumb.replaceWith(fb);
    });
    // White-packshot tiles (jar/packet): trim near-white borders so the
    // product itself fills its place (the white card shows through the
    // same white). Interior whites are never touched — this only crops
    // the rectangle of paper-white margins on the photo edges.
    if (item.packagingShape === "jar" || item.packagingShape === "bag") {
      thumb.crossOrigin = "anonymous";
      thumb.addEventListener("load", () => {
        if (thumb.dataset.trimmed) return;
        thumb.dataset.trimmed = "1";
        const trimmed = trimWhiteBorders(thumb);
        if (trimmed) thumb.src = trimmed;
      }, { once: false });
    }
    thumb.src = candidates[0];
    // Tap anywhere on the card opens the detail view (handler on the li).
  } else {
    thumb.textContent = (item.name.trim()[0] || "?").toUpperCase();
    thumb.setAttribute("aria-hidden", "true");
  }

  const main = document.createElement("div");
  main.className = "item-main";

  const name = document.createElement("p");
  name.className = "item-name";
  name.textContent = item.name;

  const diff = daysUntil(item.expiryDate);
  const meta = document.createElement("p");
  meta.className = "item-meta";
  const bits = [];
  if (item.qty > 1) bits.push(`${item.qty} ×`);
  if (item.place) bits.push(item.place);
  if (item.packagingShape === "jar" || item.packagingShape === "bag") {
    // Asset-shape tiles: one short line (qty · place · short date).
    // Brand and full wording live in the detail card.
    const d = parseISODate(item.expiryDate);
    bits.push(d ? `${d.getDate()} ${d.toLocaleDateString(undefined, { month: "short" })} ${String(d.getFullYear()).slice(2)}` : "no expiry");
  } else {
    bits.push(item.expiryDate ? `good until ${prettyDate(item.expiryDate)}` : "no expiry");
    if (item.packagedDate) bits.push(`packed ${prettyDate(item.packagedDate)}`);
    if (item.brand) bits.push(item.brand);
  }
  meta.textContent = bits.join(" · ");

  const actions = document.createElement("div");
  actions.className = "item-actions";

  const usedBtn = makeTextButton(item.qty > 1 ? "Used one" : "Used up", () => {
    item.qty -= 1;
    if (item.qty <= 0) items = items.filter((it) => it.id !== item.id);
    saveItems();
    render();
  }, ICON.check);

  const editBtn = makeTextButton("Edit", openEdit, ICON.pencil);

  const removeBtn = makeTextButton("Remove", null, ICON.trash);

  // Icon-only buttons: words live in aria-label/title; the visible label
  // appears only when focused or when Remove is armed (see CSS).
  const usedLabel = item.qty > 1 ? "Used one" : "Used up";
  usedBtn.setAttribute("aria-label", usedLabel);
  usedBtn.title = usedLabel;
  editBtn.setAttribute("aria-label", "Edit dates");
  editBtn.title = "Edit dates";
  removeBtn.setAttribute("aria-label", "Remove item");
  removeBtn.title = "Remove";
  let armed = false;
  let armTimer = null;
  removeBtn.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      removeBtn.labelSpan.textContent = "Tap again";
      removeBtn.classList.add("confirm-remove");
      armTimer = setTimeout(() => {
        armed = false;
        removeBtn.labelSpan.textContent = "Remove";
        removeBtn.classList.remove("confirm-remove");
      }, 3000);
      return;
    }
    clearTimeout(armTimer);
    items = items.filter((it) => it.id !== item.id);
    saveItems();
    render();
    setStatus("Removed.");
  });

  actions.append(usedBtn, editBtn, removeBtn);
  // Row actions act on the item; they must not also open the detail view.
  actions.addEventListener("click", (e) => e.stopPropagation());

  const days = document.createElement("span");
  days.className = "days" + (diff !== null && diff <= 2 ? " soon" : "") + (diff === null ? " none" : "");
  const daysNum = document.createElement("span");
  daysNum.className = "days-num";
  const daysWord = document.createElement("span");
  daysWord.className = "days-word";
  if (diff === null) { daysNum.textContent = "—"; daysWord.textContent = "no date"; }
  else if (diff < 0) { daysNum.textContent = "0"; daysWord.textContent = "past"; }
  else if (diff === 0) { daysNum.textContent = "0"; daysWord.textContent = "today"; }
  else if (diff === 1) { daysNum.textContent = "1"; daysWord.textContent = "day"; }
  else { daysNum.textContent = String(Math.min(diff, 999)); daysWord.textContent = "days"; }
  days.append(daysNum, daysWord);
  days.setAttribute("aria-label", daysLabel(diff));

  // Jar tiles: the days count leaves the stack and sits on top of the
  // card (CSS-absolute), the photo shifts down under it, and name/meta/
  // actions follow directly below the photo.
  const isJar = item.packagingShape === "jar";
  main.append(...(isJar ? [] : [days]), name, meta, actions);

  const clip = document.createElement("div");
  clip.className = "tile-clip";
  // Jar and packet tiles use the supplied asset masks (CSS), not the
  // procedural clip-path.
  if (!isJar && item.packagingShape !== "bag") clip.style.clipPath = tileClipPath(item);
  clip.append(thumb, main);
  if (isJar) clip.append(days);
  li.append(clip);
  li.tabIndex = 0;
  li.setAttribute("role", "button");
  li.setAttribute("aria-label", `View ${item.name}`);
  li.addEventListener("click", () => openDetail(item));
  li.addEventListener("keydown", (e) => {
    if (e.target !== li) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openDetail(item);
    }
  });
  return li;
}

/* Lucide icons (ISC licence, icons/LICENSE-LUCIDE.txt), inlined with
   currentColor strokes; icon files also kept under icons/lucide/. */
const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>',
};

function makeTextButton(label, onClick, iconSvg) {
  const btn = document.createElement("button");
  btn.type = "button";
  const labelSpan = document.createElement("span");
  labelSpan.className = "lbl";
  labelSpan.textContent = label;
  btn.labelSpan = labelSpan;
  if (iconSvg) btn.insertAdjacentHTML("afterbegin", iconSvg);
  btn.appendChild(labelSpan);
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

function setStatus(text) {
  els.status.textContent = text || "";
}

function setLoaderVisible(visible) {
  document.querySelectorAll(".app-loader").forEach((el) => { el.hidden = !visible; });
}

/* ---------- dot-matrix numbers ----------
   Rendered in Doto (SIL OFL 1.1, self-hosted subset in fonts/,
   see styles.css @font-face) via the .dot-font-number class. */

/* ---------- item detail (full-bleed photo card) ---------- */

function resetDetailRemove() {
  detailRemoveArmed = false;
  if (detailRemoveTimer) clearTimeout(detailRemoveTimer);
  detailRemoveTimer = null;
  if (els.detailRemoveLabel) els.detailRemoveLabel.textContent = "Remove";
}

function openDetail(item) {
  if (!item) return;
  currentDetailId = item.id;
  resetDetailRemove();

  const diff = daysUntil(item.expiryDate);
  let kicker;
  let dotText;
  let daysText;
  if (diff === null) {
    kicker = "No date"; dotText = "--"; daysText = "No expiry date set";
  } else if (diff < 0) {
    kicker = "Past"; dotText = String(Math.max(diff, -99)); daysText = daysLabel(diff);
  } else if (diff === 0) {
    kicker = "Today"; dotText = "0"; daysText = "Last good day is today";
  } else if (diff === 1) {
    kicker = "Good for"; dotText = "1"; daysText = "Good for 1 day";
  } else {
    kicker = "Good for"; dotText = String(Math.min(diff, 999)); daysText = `Good for ${diff} days`;
  }
  els.detailKicker.textContent = kicker;
  els.detailDotnum.textContent = dotText;
  els.detailDotnum.setAttribute("aria-label", daysText);
  els.detailDaysText.textContent = daysText;
  els.detailName.textContent = item.name;
  els.detailExpiry.textContent = item.expiryDate ? `Good until ${prettyDate(item.expiryDate)}` : "";
  const bits = [];
  if (item.brand) bits.push(item.brand);
  if (item.place) bits.push(item.place);
  if (item.qty > 1) bits.push(`${item.qty} ×`);
  if (item.purchaseDate) bits.push(`bought ${prettyDate(item.purchaseDate)}`);
  if (item.packagedDate) bits.push(`packed ${prettyDate(item.packagedDate)}`);
  els.detailMeta.textContent = bits.join(" · ");
  els.detailUsedLabel.textContent = item.qty > 1 ? "Used one" : "Used up";

  // Database front photo first (high quality), your pack photo as fallback;
  // a plain letter panel if neither loads. The confirm sheet still shows
  // the pack photo whole — this card is for seeing the product, not dates.
  const src = item.imageHQ || item.image || item.packPhoto || "";
  els.detailFallback.textContent = (item.name.trim()[0] || "?").toUpperCase();
  els.detailFallback.hidden = false;
  els.detailPhoto.hidden = true;
  els.detailPhoto.dataset.fallbackSrc = item.packPhoto && item.packPhoto !== src ? item.packPhoto : "";
  if (src) {
    els.detailPhoto.src = src;
  } else {
    els.detailPhoto.removeAttribute("src");
  }
  els.detail.hidden = false;
  const closeBtn = $("detail-close");
  if (closeBtn) closeBtn.focus({ preventScroll: true });
}

function closeDetail() {
  els.detail.hidden = true;
  currentDetailId = null;
  resetDetailRemove();
  els.detailPhoto.removeAttribute("src");
  els.detailPhoto.hidden = true;
  els.detailFallback.hidden = false;
}

/* ---------- product lookup (Open Food Facts) ---------- */

async function lookupProduct(code) {
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`lookup failed: ${res.status}`);
  const data = await res.json();
  const p = data && data.product;
  if (!p) return { found: false, name: "", brand: "", image: "", imageHQ: "", packagingShape: "" };

  const name = (p.product_name_en || p.product_name || "").trim();
  const brand = (p.brands || "").split(",")[0].trim();
  // Smallest usable photo first: the 100px thumb is plenty for a 44px tile
  // and loads fastest. Database "expiration_date" is deliberately NOT used:
  // it is stale contributor data for someone else's pack, not yours.
  const sel = p.selected_images && p.selected_images.front ? p.selected_images.front : {};
  const image =
    p.image_front_thumb_url ||
    (sel.thumb && (sel.thumb.en || Object.values(sel.thumb)[0])) ||
    p.image_front_small_url ||
    (sel.small && (sel.small.en || Object.values(sel.small)[0])) ||
    p.image_front_url || p.image_url || "";
  // Front-facing packshot for tiles/detail, in the Open Food Facts spec
  // priority order: selected_images.front.display -> large ->
  // image_front_url -> image_url. All URLs come from the API response —
  // never constructed. (White-background quality cannot be reliably
  // classified without inspecting pixels; selected front images are the
  // curated packshots, and white packshots blend into the white cards.
  // Backgrounds are never removed — white packaging parts stay intact.)
  const imageHQ =
    (sel.display && (sel.display.en || Object.values(sel.display)[0])) ||
    (sel.large && (sel.large.en || Object.values(sel.large)[0])) ||
    p.image_front_url ||
    p.image_url || "";

  return {
    found: Boolean(name), name, brand,
    image: /^https:\/\//.test(image) ? image : "",
    imageHQ: /^https:\/\//.test(imageHQ) ? imageHQ : "",
    packagingShape: shapeFromPackagings(p),
  };
}

/* Packaging shape for the tile silhouette: Open Food Facts structured
   `packagings[]` components carry a shape tag (en:jar, en:bottle, …).
   The food-contact component is the container itself; caps/lids/labels
   are minor parts and never the shape. Unknown → "" (default bubble). */
function shapeFromPackagings(p) {
  const list = Array.isArray(p.packagings) ? p.packagings : [];
  const minor = ["cap", "lid", "label", "seal", "film", "sleeve", "fastener", "tie", "ring"];
  const usable = list.filter((x) => x && x.shape && !minor.some((m) => String(x.shape).includes(m)));
  const primary = usable.find((x) => x.food_contact) || usable[0];
  const raw = primary ? String(primary.shape).replace(/^en:/, "") : "";
  if (!raw) return "";
  if (raw.includes("bottle")) return "bottle";
  if (raw.includes("jar")) return "jar";
  if (raw.includes("carton")) return "carton";
  if (raw.includes("tube")) return "tube";
  if (raw.includes("can")) return "can";
  if (raw.includes("box")) return "box";
  if (raw.includes("bag") || raw.includes("pouch") || raw.includes("packet") || raw.includes("sachet")) return "bag";
  if (raw.includes("pot") || raw.includes("tub")) return "tub";
  return "";
}

/* ---------- confirm sheet ---------- */

function setPlace(value) {
  document.querySelectorAll('input[name="place"]').forEach((r) => {
    r.checked = r.value === value;
  });
}

function getPlace() {
  const checked = document.querySelector('input[name="place"]:checked');
  return checked ? checked.value : "Pantry";
}

function updatePhotoCompare() {
  const hasDb = Boolean(sheetDbImage);
  const hasPack = Boolean(sheetPackPhoto);
  els.photoCompare.hidden = !hasDb && !hasPack;
  els.dbFigure.hidden = !hasDb;
  els.packFigure.hidden = !hasPack;
  if (hasDb && els.dbPhoto.getAttribute("src") !== sheetDbImage) els.dbPhoto.src = sheetDbImage;
  if (hasPack && els.packPhoto.getAttribute("src") !== sheetPackPhoto) els.packPhoto.src = sheetPackPhoto;
}

function hideUnlabelledSuggestion() {
  pendingUnlabelled = null;
  els.unlabelledRow.hidden = true;
}

function showUnlabelledSuggestion(cand) {
  pendingUnlabelled = cand;
  const near = cand.context ? ` near “${cand.context}”` : "";
  els.unlabelledText.textContent =
    `Found ${cand.tokenText} (${prettyDate(cand.iso)})${near} — no label. Which date is it?`;
  els.unlabelledRow.hidden = false;
}

function openConfirmSheet(product, existingItem) {
  pending = product;
  editingId = existingItem ? existingItem.id : null;
  expiryTouched = false;
  sheetDbImage = product.image || (existingItem ? (existingItem.image || "") : "");
  sheetDbHQ = product.imageHQ || (existingItem ? (existingItem.imageHQ || "") : "");
  sheetPackPhoto = existingItem ? (existingItem.packPhoto || "") : "";
  els.formError.textContent = "";
  els.lookupNote.textContent = "";
  els.duplicateNote.textContent = "";
  hideUnlabelledSuggestion();

  els.fName.value = product.name || "";
  els.fPurchase.value = existingItem ? (existingItem.purchaseDate || todayISO()) : todayISO();
  els.fExpiry.value = existingItem ? (existingItem.expiryDate || "") : "";
  els.fPackaged.value = existingItem ? (existingItem.packagedDate || "") : "";

  if (!existingItem) {
    // Automatic expiry, best honest source first: GS1 barcode payload,
    // then this product's shelf-life learned from your previous packs.
    const suggested =
      product.suggestedExpiry ||
      suggestedExpiryFor(product.code, els.fPurchase.value);
    if (suggested) {
      els.fExpiry.value = suggested;
      els.lookupNote.textContent =
        "Expiry pre-filled — check the stamp.";
    }
  }

  if (product.image) {
    const preloader = new Image(); // warm the photo while you confirm dates
    preloader.src = product.image;
  }
  els.fQty.value = existingItem ? String(existingItem.qty || 1) : "1";
  setPlace(existingItem ? (existingItem.place || "Pantry") : "Pantry");

  const brandLine = [product.brand, product.code ? `Barcode ${product.code}` : ""]
    .filter(Boolean).join(" · ");
  els.codeLine.textContent = editingId ? "Editing" : brandLine;

  if (!editingId && !product.found && product.code) {
    els.lookupNote.textContent =
      (els.lookupNote.textContent ? els.lookupNote.textContent + " " : "") +
      "Not in the database — name it yourself.";
  }

  if (!editingId && product.code) {
    const existing = items.find((it) => (it.code || "") === product.code);
    if (existing) {
      els.duplicateNote.textContent =
        `Already ${existing.qty} here — saving adds ${els.fQty.value || 1} and updates the dates.`;
    }
  }

  updatePhotoCompare();
  els.confirmSheet.hidden = false;
  els.fName.focus();
  if (document.activeElement === els.fName) els.fName.select();
}

function closeConfirmSheet() {
  els.confirmSheet.hidden = true;
  pending = null;
  editingId = null;
  sheetDbImage = "";
  sheetDbHQ = "";
  sheetPackPhoto = "";
  updatePhotoCompare();
}

function saveFromSheet() {
  const name = els.fName.value.trim();
  if (!name) {
    els.formError.textContent = "Add a name.";
    els.fName.focus();
    return;
  }

  const purchaseDate = els.fPurchase.value || todayISO();
  const expiryDate = els.fExpiry.value || "";
  const packagedDate = els.fPackaged.value || "";
  if (packagedDate && expiryDate && packagedDate >= expiryDate) {
    els.formError.textContent = "Packaged must be before expiry.";
    els.fPackaged.focus();
    return;
  }
  const qty = Math.max(1, parseInt(els.fQty.value, 10) || 1);
  const place = getPlace();

  if (editingId) {
    const item = items.find((it) => it.id === editingId);
    if (item) {
      item.name = name;
      item.purchaseDate = purchaseDate;
      item.expiryDate = expiryDate;
      item.packagedDate = packagedDate;
      item.qty = qty;
      item.place = place;
      if (sheetPackPhoto) item.packPhoto = sheetPackPhoto;
      if (!item.image && sheetDbImage) item.image = sheetDbImage;
      if (!item.imageHQ && sheetDbHQ) item.imageHQ = sheetDbHQ;
      if (pending && pending.packagingShape) item.packagingShape = pending.packagingShape;
    }
    setStatus("Saved.");
  } else {
    const existing = pending && pending.code
      ? items.find((it) => (it.code || "") === pending.code)
      : null;

    if (existing) {
      existing.qty += qty;
      existing.name = name;
      existing.purchaseDate = purchaseDate;
      existing.expiryDate = expiryDate;
      existing.place = place;
      if (!existing.image && pending.image) existing.image = pending.image;
      if (!existing.imageHQ && pending.imageHQ) existing.imageHQ = pending.imageHQ;
      if (sheetPackPhoto) existing.packPhoto = sheetPackPhoto;
      if (packagedDate) existing.packagedDate = packagedDate;
      if (!existing.brand && pending.brand) existing.brand = pending.brand;
      if (pending.packagingShape) existing.packagingShape = pending.packagingShape;
      setStatus(`Added. Now ${existing.qty}.`);
    } else {
      items.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        code: pending ? (pending.code || "") : "",
        name,
        brand: pending ? (pending.brand || "") : "",
        image: pending ? (pending.image || "") : "",
        imageHQ: pending ? (pending.imageHQ || "") : "",
        packagingShape: pending ? (pending.packagingShape || "") : "",
        packPhoto: sheetPackPhoto || "",
        purchaseDate,
        expiryDate,
        packagedDate,
        qty,
        place,
      });
      setStatus("Saved.");
    }
  }

  rememberShelfLife(pending && pending.code ? pending.code : "", purchaseDate, expiryDate);
  saveItems();
  closeConfirmSheet();
  render();
}

async function handleCode(rawCode, source) {
  // GS1 payloads (DataMatrix/QR) carry GTIN + sometimes expiry inside.
  const gs1 = parseGS1(rawCode);
  const code = gs1.gtin || String(rawCode || "").replace(/[\s-]/g, "");
  if (code.length < 6) {
    setStatus("Check the barcode number.");
    return;
  }

  stopScanner();
  setStatus("Looking up…");
  setLoaderVisible(true);

  let product;
  try {
    product = await lookupProduct(code);
  } catch (_) {
    product = { found: false, name: "", brand: "", image: "", imageHQ: "" };
    setStatus("No database connection — add it by hand.");
  }
  setLoaderVisible(false);
  product.code = code;
  if (gs1.expiry) product.suggestedExpiry = gs1.expiry;
  setStatus("");
  openConfirmSheet(product, null);
  // Two-scan flow: a camera barcode scan flows straight into step 2 —
  // show the printed expiry stamp. Typing a code (or a GS1 code that
  // already carried its expiry) leaves the confirm sheet in peace.
  if (source === "camera" && !gs1.expiry) startDateScanner();
}

/* ---------- scanner ---------- */

function loadZXing() {
  if (window.ZXing && window.ZXing.BrowserMultiFormatReader) return Promise.resolve(window.ZXing);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = ZXING_URL;
    script.onload = () => window.ZXing ? resolve(window.ZXing) : reject(new Error("ZXing unavailable"));
    script.onerror = () => reject(new Error("ZXing failed to load"));
    document.head.appendChild(script);
  });
}

async function startScanner() {
  schedulePaddlePreload();
  scanHandled = false;
  els.scannerError.textContent = "";
  els.scanner.hidden = false;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.scannerError.textContent = "Camera unavailable — type the number.";
    return;
  }

  try {
    if ("BarcodeDetector" in window) {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      els.scannerVideo.srcObject = scanStream;
      await els.scannerVideo.play();

      let detector = null;
      try {
        detector = new window.BarcodeDetector({
          formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code", "data_matrix", "aztec"],
        });
      } catch (_) {
        detector = new window.BarcodeDetector();
      }

      const tick = async () => {
        if (scanHandled || els.scanner.hidden) return;
        try {
          const codes = await detector.detect(els.scannerVideo);
          if (codes && codes.length && codes[0].rawValue) {
            scanHandled = true;
            const code = codes[0].rawValue;
            stopScanner();
            handleCode(code, "camera");
            return;
          }
        } catch (_) { /* keep scanning */ }
        scanRaf = requestAnimationFrame(tick);
      };
      scanRaf = requestAnimationFrame(tick);
      return;
    }

    const ZXing = await loadZXing();
    scanReader = new ZXing.BrowserMultiFormatReader();
    els.scannerVideo.srcObject = null;
    scanReader.decodeFromVideoDevice(undefined, els.scannerVideo, (result) => {
      if (result && !scanHandled) {
        scanHandled = true;
        const code = result.getText();
        stopScanner();
        handleCode(code, "camera");
      }
    });
  } catch (_) {
    els.scannerError.textContent =
      "Camera blocked — type the number.";
    stopScanner(true);
  }
}

function stopScanner(keepOverlay) {
  if (scanRaf) cancelAnimationFrame(scanRaf);
  scanRaf = null;
  if (scanReader) {
    try { scanReader.reset(); } catch (_) {}
    scanReader = null;
  }
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  if (els.scannerVideo) els.scannerVideo.srcObject = null;
  if (!keepOverlay) els.scanner.hidden = true;
}

/* ---------- printed-date scanner (OCR via Tesseract.js) ---------- */

function loadTesseract() {
  if (window.Tesseract && window.Tesseract.recognize) return Promise.resolve(window.Tesseract);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TESSERACT_URL;
    script.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error("Tesseract unavailable"));
    script.onerror = () => reject(new Error("Tesseract failed to load"));
    document.head.appendChild(script);
  });
}

function grabFrameCanvas(video) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1600 / (video.videoWidth || 1600));
  canvas.width = Math.max(1, Math.round((video.videoWidth || 1600) * scale));
  canvas.height = Math.max(1, Math.round((video.videoHeight || 1200) * scale));
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Laplacian variance on a downscaled copy: higher means sharper text.
function frameSharpness(source) {
  try {
    const w = 240;
    const h = Math.max(1, Math.round((w * (source.videoHeight || source.height)) / (source.videoWidth || source.width || w)));
    const small = document.createElement("canvas");
    small.width = w;
    small.height = h;
    const sx = small.getContext("2d", { willReadFrequently: true });
    sx.drawImage(source, 0, 0, w, h);
    const d = sx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      gray[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
    let sum = 0;
    let sumSq = 0;
    let n = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const lap = gray[idx - 1] + gray[idx + 1] + gray[idx - w] + gray[idx + w] - 4 * gray[idx];
        sum += lap;
        sumSq += lap * lap;
        n++;
      }
    }
    if (!n) return 0;
    const mean = sum / n;
    return sumSq / n - mean * mean;
  } catch (_) {
    return 0;
  }
}

async function grabBurstFrames(video) {
  const frames = [];
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => setTimeout(r, 140));
    if (!dateStream) break;
    const canvas = grabFrameCanvas(video);
    frames.push({ canvas, score: frameSharpness(canvas) });
  }
  frames.sort((a, b) => b.score - a.score);
  return frames.length ? frames : [{ canvas: grabFrameCanvas(video), score: 0 }];
}

function startSharpnessMeter() {
  stopSharpnessMeter();
  els.sharpRow.hidden = false;
  sharpTimer = setInterval(() => {
    if (!dateStream || els.dateScanner.hidden || !els.dateFrozen.hidden) return;
    const pct = Math.max(0, Math.min(100, Math.round((frameSharpness(els.dateVideo) / 180) * 100)));
    els.sharpFill.style.width = pct + "%";
    els.sharpFill.classList.toggle("sharp-ok", pct >= 60);
  }, 350);
}

function stopSharpnessMeter() {
  if (sharpTimer) {
    clearInterval(sharpTimer);
    sharpTimer = null;
  }
  if (els.sharpRow) els.sharpRow.hidden = true;
  if (els.sharpFill) els.sharpFill.style.width = "0%";
}

async function setupTorch() {
  torchOn = false;
  els.torchBtn.hidden = true;
  els.torchBtn.setAttribute("aria-pressed", "false");
  els.torchBtn.classList.remove("torch-on");
  try {
    const track = dateStream && dateStream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : null;
    if (caps && caps.torch) els.torchBtn.hidden = false;
  } catch (_) { /* torch unsupported here — button stays hidden */ }
}

async function toggleTorch() {
  const track = dateStream && dateStream.getVideoTracks()[0];
  if (!track) return;
  const next = !torchOn;
  try {
    await track.applyConstraints({ advanced: [{ torch: next }] });
    torchOn = next;
    els.torchBtn.setAttribute("aria-pressed", String(torchOn));
    els.torchBtn.classList.toggle("torch-on", torchOn);
  } catch (_) {
    els.torchBtn.hidden = true;
  }
}

async function startDateScanner() {
  schedulePaddlePreload();
  els.dateStatus.textContent = "";
  const label = pending
    ? ([pending.name, pending.brand].filter(Boolean).join(" · ") || pending.code || "")
    : "";
  els.dateProductLine.textContent = label
    ? `${label} — printed date.`
    : "Printed date.";
  els.dateScanner.hidden = false;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.dateStatus.textContent = "Camera unavailable — type the date.";
    return;
  }
  try {
    dateStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
    els.dateVideo.srcObject = dateStream;
    await els.dateVideo.play();
    setupTorch();
    startSharpnessMeter();
  } catch (_) {
    els.dateStatus.textContent = "Camera blocked — type the date.";
    stopDateScanner(true);
  }
}

function stopDateScanner(keepOverlay) {
  stopSharpnessMeter();
  torchOn = false;
  if (dateStream) {
    dateStream.getTracks().forEach((t) => t.stop());
    dateStream = null;
  }
  if (els.dateVideo) els.dateVideo.srcObject = null;
  restoreLiveVideo();
  if (!keepOverlay) {
    els.dateScanner.hidden = true;
    updatePhotoCompare(); // reveal any just-captured pack photo in the sheet
  }
}

function canvasToPhotoDataURL(canvas) {
  // Downsize for on-device storage: longest side 720px, JPEG ~0.72.
  const maxSide = 720;
  const scale = Math.min(1, maxSide / Math.max(canvas.width || 1, canvas.height || 1));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(canvas.width * scale));
  out.height = Math.max(1, Math.round(canvas.height * scale));
  out.getContext("2d").drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL("image/jpeg", 0.72);
}

function preprocessForOcr(canvas) {
  // Inkjet stamps are small and low-contrast: upscale, greyscale, then
  // binarise with an Otsu threshold so the digits go solid black on white.
  const scale = canvas.width < 1200 ? 2 : 1;
  const out = document.createElement("canvas");
  out.width = Math.max(1, canvas.width * scale);
  out.height = Math.max(1, canvas.height * scale);
  const ctx = out.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  try {
    const img = ctx.getImageData(0, 0, out.width, out.height);
    const d = img.data;
    const gray = new Uint8ClampedArray(d.length / 4);
    const hist = new Array(256).fill(0);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      gray[j] = g;
      hist[g]++;
    }
    const total = gray.length;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, maxVar = 0, threshold = 170;
    for (let i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > maxVar) { maxVar = between; threshold = i; }
    }
    let darkCount = 0;
    for (let j = 0; j < gray.length; j++) if (gray[j] < threshold) darkCount++;
    const invert = darkCount / total > 0.6; // dark pack, light text: flip
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      let v = gray[j] < threshold ? 0 : 255;
      if (invert) v = 255 - v;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  } catch (_) {
    // Preprocessing is best-effort; the original canvas is still OCR'd.
  }
  return out;
}

async function ocrTextFromCanvas(canvas) {
  const Tesseract = await loadTesseract();
  const parts = [];
  // Pass 1: original capture. Pass 2: upscaled + contrast-cleaned copy,
  // which rescues faint/small inkjet stamps the first pass misses.
  for (const variant of [canvas, preprocessForOcr(canvas)]) {
    try {
      const { data } = await Tesseract.recognize(variant, "eng");
      if (data && data.text) parts.push(data.text);
    } catch (_) { /* try the next variant */ }
  }
  return parts.join("\n");
}

function normalizeOcrToken(token) {
  let s = String(token || "").toUpperCase();
  // Common inkjet-OCR confusions, only inside tokens that contain a digit.
  if (/\d/.test(s)) {
    s = s.replace(/O/g, "0").replace(/Q/g, "0").replace(/I/g, "1")
         .replace(/L/g, "1").replace(/S/g, "5").replace(/B/g, "8");
  }
  return s;
}

function wordAlpha(word) {
  return String(word.text || "").toUpperCase().replace(/[^A-Z]/g, "");
}

function isTimeToken(word) {
  return /^\d{1,2}:\d{2}(:\d{2})?$/.test(normalizeOcrToken(word.text));
}

function isDateLikeToken(word) {
  const s0 = String(word.text || "").toUpperCase().replace(/^[^0-9A-Z]+|[^0-9A-Z]+$/g, "");
  const s = normalizeOcrToken(s0);
  if (!s || isTimeToken(word)) return false;
  if (MONTHS[s]) return true;
  if (/^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}$/.test(s)) return true;
  if (/^\d{1,2}[\/\-.]\d{4}$/.test(s)) return true;
  if (/^\d{6,8}$/.test(s)) return true;
  return false;
}

function sameRow(a, b, tol) {
  const ac = (a.bbox.y0 + a.bbox.y1) / 2;
  const bc = (b.bbox.y0 + b.bbox.y1) / 2;
  const h = Math.max(1, a.bbox.y1 - a.bbox.y0, b.bbox.y1 - b.bbox.y0);
  return Math.abs(ac - bc) <= (tol || 0.6) * h;
}

function unionBox(a, b) {
  return {
    x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
  };
}

// Find the USE BY (or EXP/BEST) label and the date token that belongs to it
// by position: same row to its right, or the row directly below it.
// This spatial targeting is what stops the PKD date being picked instead.
function targetTitle(labelText, kind) {
  const a = String(labelText || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (a.startsWith("USE")) return "USE BY";
  if (a.startsWith("BEST")) return "BEST BEFORE";
  if (a.startsWith("EXP")) return "EXPIRY";
  if (a.startsWith("PKD")) return "PKD";
  if (a.startsWith("MFG") || a.startsWith("MFD")) return "MFG";
  if (a.startsWith("MANUFACTURED")) return "MANUFACTURED";
  if (a.startsWith("PACKED")) return "PACKED";
  return kind === "packaged" ? "PACKAGED" : "EXPIRY";
}

function boxesOverlap(a, b) {
  return Boolean(a && b && !(a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0));
}

// Global label<->date assignment: EVERY label occurrence competes for its
// nearest date token (same row right, or row below within its column), and
// the best-scoring pair wins. A lone "USE" (e.g. "shake well before use")
// is not an expiry label. With no anchor there is NO assignment — a date
// with no readable title is never silently filed under Expires on.
function findDateTarget(words, kind, excludeBoxes) {
  if (!words || !words.length) return null;
  const boxes = words.map((w) => ({
    word: w, alpha: wordAlpha(w), norm: normalizeOcrToken(w.text), box: w.bbox,
  }));
  const excluded = excludeBoxes || [];

  const packagedKind = kind === "packaged";
  const isAnchorAlpha = (a) => packagedKind
    ? (a.startsWith("PKD") || a.startsWith("MFG") || a.startsWith("MFD") || a.startsWith("PACKED") || a.startsWith("MANUFACTURED"))
    : (a.startsWith("USE") || a.startsWith("EXP") || a.startsWith("BEST") || a === "BBE");

  const rightNeighbor = (i) => {
    let bestN = null;
    boxes.forEach((b, j) => {
      if (j === i) return;
      if (!sameRow(boxes[i].word, b.word, 0.8)) return;
      if (b.box.x0 < boxes[i].box.x1 - 4) return;
      if (!bestN || b.box.x0 < bestN.box.x0) bestN = b;
    });
    return bestN;
  };

  const anchors = [];
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i].alpha;
    if (!isAnchorAlpha(a)) continue;
    const next = rightNeighbor(i);
    const nextAlpha = next ? next.alpha : "";
    // "USE" only counts when BY follows it (spatially, not by array order:
    // PaddleOCR returns detections out of reading order).
    if (!packagedKind && a.startsWith("USE") && a !== "USEBY" && !a.startsWith("USEBY") && a !== "USEY") {
      if (nextAlpha !== "BY" && nextAlpha !== "BYDATE") continue;
    }
    if (!packagedKind && a.startsWith("BEST") && a !== "BESTBEFORE") {
      if (nextAlpha !== "BEFORE" && nextAlpha !== "BY") continue;
    }
    let box = boxes[i].box;
    const labelWords = [boxes[i].word.text];
    const joinNext = next && (
      (packagedKind && (a.startsWith("PACKED") || a.startsWith("MANUFACTURED") ||
        ((a.startsWith("PKD") || a.startsWith("MFG") || a.startsWith("MFD")) &&
         (nextAlpha === "DATE" || nextAlpha === "ON")))) ||
      (!packagedKind && ((a.startsWith("USE") && (nextAlpha === "BY" || nextAlpha === "BYDATE")) ||
        (a.startsWith("BEST") && (nextAlpha === "BEFORE" || nextAlpha === "BY")) ||
        (a.startsWith("EXP") && nextAlpha === "DATE")))
    );
    if (joinNext) {
      box = unionBox(box, next.box);
      labelWords.push(next.word.text);
    }
    anchors.push({ box, labelText: labelWords.join(" ") });
  }
  if (!anchors.length) return null;

  const precededByPackLabel = (candBox) => boxes.some((b) => {
    const isPack = b.alpha.startsWith("PKD") || b.alpha.startsWith("MFG") ||
      b.alpha.startsWith("MFD") || b.alpha.startsWith("PACKED") || b.alpha.startsWith("MANUFACTURED");
    if (!isPack) return false;
    const overlapY = Math.min(candBox.y1, b.box.y1) - Math.max(candBox.y0, b.box.y0);
    const h = Math.max(1, candBox.y1 - candBox.y0);
    return overlapY > 0.3 * h && b.box.x1 <= candBox.x0 + 6 && (candBox.x0 - b.box.x1) < 3 * h;
  });

  let best = null;
  for (const anchor of anchors) {
    boxes.forEach((cand, i) => {
      if (!isDateLikeToken(cand.word) || isTimeToken(cand.word)) return;
      if (excluded.some((b) => boxesOverlap(cand.box, b))) return;
      if (!packagedKind && precededByPackLabel(cand.box)) return;
      const cb = cand.box;
      const ch = Math.max(1, cb.y1 - cb.y0);
      const ccx = (cb.x0 + cb.x1) / 2;
      const ab = anchor.box;
      const ah = Math.max(1, ab.y1 - ab.y0);
      const acx = (ab.x0 + ab.x1) / 2;
      const overlapY = Math.min(cb.y1, ab.y1) - Math.max(cb.y0, ab.y0);
      let score = null;
      if (overlapY > 0.2 * Math.min(ch, ah) && cb.x0 >= ab.x0 - 4) {
        // Same-row-right is primary for expiry labels ("USE BY: <date>"),
        // but for packaged labels the stamped date below the label must
        // win over another column's date sitting to the right.
        score = Math.max(0, cb.x0 - ab.x1) + (packagedKind ? 2000 : 0);
      } else {
        const gap = cb.y0 - ab.y1;
        const aw = Math.max(1, ab.x1 - ab.x0);
        if (gap >= -4 && gap <= 4.5 * ah + 30 && ccx >= ab.x0 - 2.0 * aw && ccx <= ab.x1 + 2.4 * aw) {
          score = 1000 + gap + Math.abs(ccx - acx) * 0.15;
        }
      }
      if (score === null) return;
      if (!best || score < best.score) best = { score, index: i, anchor };
    });
  }

  if (!best) {
    // Split dates read as separate numeric tokens: "28" "5" "2027" — but
    // only accepted when the trio sits in an anchor's row/column.
    for (let i = 0; i + 2 < boxes.length && !best; i++) {
      const trio = [boxes[i], boxes[i + 1], boxes[i + 2]];
      const shapesOk = trio.every((b) => /^\d{1,4}$/.test(b.norm.replace(/[^0-9]/g, "")) && b.norm === b.norm.replace(/[^0-9]/g, ""));
      if (!(shapesOk && sameRow(trio[0].word, trio[1].word, 0.7) && sameRow(trio[1].word, trio[2].word, 0.7) &&
          parseDateInSegment(trio.map((b) => b.norm).join(" "), true))) continue;
      const trioBox = trio.reduce((acc, b) => unionBox(acc, b.box), { ...trio[0].box });
      if (excluded.some((b) => boxesOverlap(trioBox, b))) continue;
      if (!packagedKind && precededByPackLabel(trioBox)) continue;
      for (const anchor of anchors) {
        const ab = anchor.box;
        const ah = Math.max(1, ab.y1 - ab.y0);
        const overlapY = Math.min(trioBox.y1, ab.y1) - Math.max(trioBox.y0, ab.y0);
        const gap = trioBox.y0 - ab.y1;
        const aw = Math.max(1, ab.x1 - ab.x0);
        const ccx = (trioBox.x0 + trioBox.x1) / 2;
        const near = (overlapY > 0.2 * Math.min(trioBox.y1 - trioBox.y0, ah) && trioBox.x0 >= ab.x0 - 4) ||
          (gap >= -4 && gap <= 4.5 * ah + 30 && ccx >= ab.x0 - 2.0 * aw && ccx <= ab.x1 + 2.4 * aw);
        if (near) {
          best = { score: 3000, index: i + 1, anchor };
          break;
        }
      }
    }
  }
  if (!best) return null;

  // Expand over adjacent date-fragment words on the same row.
  const isFragment = (b) =>
    /^[\d\/\-.]+$/.test(b.norm) || Boolean(MONTHS[b.norm]) || /^\d{1,2}$/.test(b.norm);
  let lo = best.index;
  let hi = best.index;
  while (lo > 0 && sameRow(boxes[lo].word, boxes[lo - 1].word, 0.7) &&
         isFragment(boxes[lo - 1]) && !isTimeToken(boxes[lo - 1].word)) lo--;
  while (hi < boxes.length - 1 && sameRow(boxes[hi].word, boxes[hi + 1].word, 0.7) &&
         isFragment(boxes[hi + 1]) && !isTimeToken(boxes[hi + 1].word)) hi++;
  let tokenBox = boxes[lo].box;
  const tokenWords = [];
  let tokenScore = boxes[lo].word.confidence || 0;
  for (let i = lo; i <= hi; i++) {
    tokenBox = unionBox(tokenBox, boxes[i].box);
    tokenWords.push(boxes[i].word.text);
    tokenScore = Math.min(tokenScore, boxes[i].word.confidence || 0);
  }

  return {
    box: unionBox(best.anchor.box, tokenBox),
    tokenBox,
    tokenText: tokenWords.join(" "),
    tokenScore,
    score: best.score,
    labelText: best.anchor.labelText,
    title: targetTitle(best.anchor.labelText, kind),
  };
}

// Global fallback: cluster OCR words into text lines (tolerating slant),
// keep only lines relevant to dates (labelled or date-bearing), and pair a
// label with its date — same line, or the line directly below it.
// Decorative lines ("Music Time", packet art text) have no dates/labels
// and are filtered out by construction.
// Resolve expiry vs packaged claims on the same words: if both titles
// picked the same token, the closer label (lower score) keeps it and the
// other title re-searches with that token excluded. One date, one title.
function targetsFromWords(words) {
  let target = findDateTarget(words, "expiry");
  let packagedTarget = findDateTarget(words, "packaged");
  if (target && packagedTarget && boxesOverlap(target.tokenBox, packagedTarget.tokenBox)) {
    if ((target.score || 0) <= (packagedTarget.score || 0)) {
      packagedTarget = findDateTarget(words, "packaged", [target.tokenBox]);
    } else {
      target = findDateTarget(words, "expiry", [packagedTarget.tokenBox]);
    }
  }
  return { target, packagedTarget };
}

// Dates with no readable title nearby: surfaced to the user as
// "where does this belong?" instead of being silently filed anywhere.
function findUnlabelledDates(words, assignedBoxes) {
  const assigned = assignedBoxes || [];
  const cands = [];
  (words || []).forEach((w) => {
    if (!isDateLikeToken(w) || isTimeToken(w)) return;
    if (assigned.some((b) => boxesOverlap(w.bbox, b))) return;
    const iso = parseDateInSegment(normalizeOcrToken(w.text), true);
    if (!iso) return;
    const cx = (w.bbox.x0 + w.bbox.x1) / 2;
    const cy = (w.bbox.y0 + w.bbox.y1) / 2;
    const h = Math.max(1, w.bbox.y1 - w.bbox.y0);
    const near = (words || [])
      .filter((o) => o !== w &&
        Math.abs(((o.bbox.y0 + o.bbox.y1) / 2) - cy) <= 2.2 * h &&
        Math.abs(((o.bbox.x0 + o.bbox.x1) / 2) - cx) <= 4 * h)
      .sort((a, b) => (a.bbox.y0 - b.bbox.y0) || (a.bbox.x0 - b.bbox.x0))
      .slice(0, 6)
      .map((o) => o.text)
      .join(" ");
    cands.push({ iso, tokenText: w.text, box: w.bbox, context: near, confidence: w.confidence || 0 });
  });
  cands.sort((a, b) => b.confidence - a.confidence);
  return cands[0] || null;
}

function parseLabelledExpiryOnly(text) {
  if (!text) return "";
  const raw = String(text).toUpperCase();
  const ctxRe = /(USE\s*BY|USEBY|BEST\s*BEFORE|BEST\s*BY|EXPIRY|EXP|BBE|BB)(?![A-Z])[^0-9]{0,18}([0-9][0-9A-Z\-\/\.\s]{2,32})/g;
  let m;
  while ((m = ctxRe.exec(raw)) !== null) {
    const iso = parseDateInSegment(m[2], true);
    if (iso) return iso;
  }
  return "";
}

function findLineBandTarget(words) {
  if (!words || !words.length) return null;
  const sorted = [...words].sort((a, b) => (a.bbox.y0 - b.bbox.y0) || (a.bbox.x0 - b.bbox.x0));
  const lines = [];
  for (const w of sorted) {
    const cy = (w.bbox.y0 + w.bbox.y1) / 2;
    const h = Math.max(1, w.bbox.y1 - w.bbox.y0);
    let line = lines[lines.length - 1];
    if (!line || Math.abs(cy - line.cy) > 0.75 * Math.max(h, line.h)) {
      line = { words: [], cy, h, box: { ...w.bbox } };
      lines.push(line);
    }
    line.words.push(w);
    line.box = unionBox(line.box, w.bbox);
    line.cy = line.words.reduce((s, v) => s + (v.bbox.y0 + v.bbox.y1) / 2, 0) / line.words.length;
    line.h = Math.max(1, line.box.y1 - line.box.y0);
  }
  lines.forEach((l) => l.words.sort((a, b) => a.bbox.x0 - b.bbox.x0));

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    let labelBox = null;
    let labelText = "";
    for (let wi = 0; wi < line.words.length; wi++) {
      const a = wordAlpha(line.words[wi]);
      if (a.startsWith("USE") || a === "EXP" || a === "EXPIRY" || a === "BEST") {
        labelBox = line.words[wi].bbox;
        labelText = line.words[wi].text;
        if ((a.startsWith("USE") || a === "BEST") && wi + 1 < line.words.length &&
            sameRow(line.words[wi], line.words[wi + 1], 0.9)) {
          labelBox = unionBox(labelBox, line.words[wi + 1].bbox);
          labelText += " " + line.words[wi + 1].text;
        }
        break;
      }
    }
    if (!labelBox) continue;

    let cand = line.words.find((w) =>
      w.bbox.x0 >= labelBox.x0 - 4 && isDateLikeToken(w) && !isTimeToken(w));
    let candLine = line;
    if (!cand && li + 1 < lines.length) {
      const next = lines[li + 1];
      const gap = next.box.y0 - line.box.y1;
      if (gap >= -4 && gap <= 3 * Math.max(1, line.box.y1 - line.box.y0) + 30) {
        const acx = (labelBox.x0 + labelBox.x1) / 2;
        cand = next.words
          .filter((w) => isDateLikeToken(w) && !isTimeToken(w))
          .sort((a, b) =>
            Math.abs(((a.bbox.x0 + a.bbox.x1) / 2) - acx) -
            Math.abs(((b.bbox.x0 + b.bbox.x1) / 2) - acx))[0];
        if (cand) candLine = next;
      }
    }
    if (!cand) continue;

    const idx = candLine.words.indexOf(cand);
    const isFrag = (w) => {
      const s = normalizeOcrToken(w.text);
      return /^[\d\/\-.]+$/.test(s) || Boolean(MONTHS[s]) || /^\d{1,2}$/.test(s);
    };
    let lo = idx;
    let hi = idx;
    while (lo > 0 && isFrag(candLine.words[lo - 1]) && !isTimeToken(candLine.words[lo - 1])) lo--;
    while (hi < candLine.words.length - 1 && isFrag(candLine.words[hi + 1]) && !isTimeToken(candLine.words[hi + 1])) hi++;
    let tokenBox = candLine.words[lo].bbox;
    const tokenWords = [];
    for (let k = lo; k <= hi; k++) {
      tokenBox = unionBox(tokenBox, candLine.words[k].bbox);
      tokenWords.push(candLine.words[k].text);
    }
    return {
      box: unionBox(labelBox, tokenBox),
      tokenBox,
      tokenText: tokenWords.join(" "),
      tokenScore: cand.confidence || 0,
      labelText,
      title: targetTitle(labelText, "expiry"),
    };
  }
  return null;
}

function labelledTitleInText(text, kind) {
  const raw = String(text || "").toUpperCase();
  const re = kind === "packaged"
    ? /(MANUFACTURED|PACKED|PKD|MFG|MFD)/
    : /(USE\s*BY|BEST\s*BEFORE|BEST\s*BY|EXPIRY|EXP|BBE)/;
  const m = raw.match(re);
  return m ? targetTitle(m[0], kind) : "";
}

function parsePackagedDate(text) {
  if (!text) return "";
  const raw = String(text).toUpperCase();
  const ctxRe = /(PKD|MFG|MFD|PACKED|MANUFACTURED)(?![A-Z])[^0-9]{0,18}([0-9][0-9A-Z\-\/\.\s]{2,32})/g;
  let m;
  while ((m = ctxRe.exec(raw)) !== null) {
    const iso = parseDateInSegment(m[2], true);
    if (iso) return iso;
  }
  return "";
}

function cropCanvasToBox(canvas, box) {
  const padX = (box.x1 - box.x0) * 0.35 + 14;
  const padY = (box.y1 - box.y0) * 0.9 + 12;
  const x0 = Math.max(0, Math.floor(box.x0 - padX));
  const y0 = Math.max(0, Math.floor(box.y0 - padY));
  const x1 = Math.min(canvas.width, Math.ceil(box.x1 + padX));
  const y1 = Math.min(canvas.height, Math.ceil(box.y1 + padY));
  const out = document.createElement("canvas");
  out.width = Math.max(1, x1 - x0);
  out.height = Math.max(1, y1 - y0);
  out.getContext("2d").drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

// The reading pipeline: locate (pass 1 words) -> target box -> crop just
// that region -> clean it -> read the crop -> parse. Hooks drive the lens UI.
const PADDLEOCR_URL = "https://cdn.jsdelivr.net/npm/@paddleocr/paddleocr-js@0.4.2/+esm";
let paddleOcrPromise = null;

const ENGINE_CACHE_KEY = "pantryticker.enginecache.v1";

function loadPaddleOcr() {
  if (!paddleOcrPromise) {
    paddleOcrPromise = (async () => {
      const mod = await import(PADDLEOCR_URL);
      const P = mod.PaddleOCR || mod.default;
      if (!P || typeof P.create !== "function") throw new Error("PaddleOCR unavailable");
      const ocr = await P.create({ lang: "en", ocrVersion: "PP-OCRv5", ortOptions: { backend: "auto" } });
      try {
        localStorage.setItem(ENGINE_CACHE_KEY, JSON.stringify({ engine: "PP-OCRv5", at: new Date().toISOString() }));
      } catch (_) {}
      return ocr;
    })();
    paddleOcrPromise.catch(() => { paddleOcrPromise = null; });
  }
  return paddleOcrPromise;
}

// Warm the engine while the user is aiming the camera / scanning the
// barcode, so the capture tap itself never waits on a download. The
// service worker (sw.js) persists the CDN assets in Cache Storage;
// request persistent storage so the cache is not evicted under pressure.
function schedulePaddlePreload() {
  if (!paddleOcrPromise) {
    loadPaddleOcr().catch(() => {});
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
    } catch (_) {}
  }
}

function updateEngineNote() {
  let cached = false;
  try { cached = Boolean(localStorage.getItem(ENGINE_CACHE_KEY)); } catch (_) {}
  els.engineNote.textContent = cached
    ? "OCR model saved on this device."
    : "OCR model downloads once, then stays here.";
}

async function paddleWords(ocr, canvas) {
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas blob failed"))), "image/jpeg", 0.9);
  });
  const results = await ocr.predict(blob);
  const items = (results && results[0] && results[0].items) || [];
  return items
    .filter((it) => it && it.text && Array.isArray(it.poly) && it.poly.length)
    .map((it) => {
      const xs = it.poly.map((p) => p[0]);
      const ys = it.poly.map((p) => p[1]);
      return {
        text: it.text,
        confidence: Math.round((it.score || 0) * 100),
        bbox: {
          x0: Math.min(...xs), y0: Math.min(...ys),
          x1: Math.max(...xs), y1: Math.max(...ys),
        },
      };
    });
}

// Primary engine: PaddleOCR (scene-text detection built for real-world
// photos: skew, gloss, clutter). Falls back to the tuned Tesseract
// global pipeline below if the CDN/model load or prediction fails.
async function processStampCanvas(canvas, hooks) {
  hooks = hooks || {};
  let ocr = null;
  try {
    if (hooks.onLoading) hooks.onLoading();
    ocr = await loadPaddleOcr();
  } catch (_) {
    ocr = null;
  }

  if (ocr) {
    try {
      const words = await paddleWords(ocr, canvas);
      let { target, packagedTarget } = targetsFromWords(words);
      if (!target) {
        target = findLineBandTarget(words);
        if (target && packagedTarget && boxesOverlap(target.tokenBox, packagedTarget.tokenBox)) {
          packagedTarget = findDateTarget(words, "packaged", [target.tokenBox]);
        }
      }
      const bandBox = target && packagedTarget
        ? unionBox(target.box, packagedTarget.box)
        : (target ? target.box : (packagedTarget ? packagedTarget.box : null));
      const displayTarget = bandBox ? {
        box: bandBox,
        tokenBox: target ? target.tokenBox : null,
        tokenText: target ? target.tokenText : "",
        labelText: target ? target.labelText : "",
        title: target ? target.title : "",
      } : null;
      if (hooks.onTarget) hooks.onTarget(displayTarget);
      await animationPause(550);

      const region = target ? target.box
        : (packagedTarget ? packagedTarget.box
        : { x0: 0, y0: canvas.height * 0.3, x1: canvas.width, y1: canvas.height * 0.7 });
      if (hooks.onReading) hooks.onReading();
      let cropText = "";
      try {
        const cropWords = await paddleWords(ocr, cropCanvasToBox(canvas, region));
        cropText = cropWords.map((w) => w.text).join("\n");
      } catch (_) { /* token reconstruction below may still work */ }

      let iso = "";
      if (target) {
        // Spatially-associated token first: text order in a crop can put a
        // neighbouring column's date before this label's own date.
        if (target.tokenText) iso = parsePrintedDate(`${target.labelText} ${target.tokenText}`);
        if (!iso) iso = parsePrintedDate(cropText);
      }
      let packagedIso = "";
      if (packagedTarget && packagedTarget.tokenText) {
        packagedIso = parsePackagedDate(`${packagedTarget.labelText} ${packagedTarget.tokenText}`);
      }
      if (!packagedIso && packagedTarget && region === packagedTarget.box) {
        packagedIso = parsePackagedDate(cropText);
      }
      if (!packagedIso && !packagedTarget) {
        packagedIso = parsePackagedDate(cropText);
      }
      if (!iso && !target && !packagedTarget) {
        // No spatial label association: only a visibly labelled date in
        // the crop text may claim the expiry field — never a bare date.
        iso = parseLabelledExpiryOnly(cropText);
      }
      const unlabelled = !iso
        ? findUnlabelledDates(words, [target ? target.tokenBox : null, packagedTarget ? packagedTarget.tokenBox : null].filter(Boolean))
        : null;

      if (iso || packagedIso) {
        return {
          iso,
          packagedIso,
          useByTitle: target ? (target.title || "USE BY") : labelledTitleInText(cropText, "expiry"),
          packagedTitle: packagedTarget ? (packagedTarget.title || "PKD") : labelledTitleInText(cropText, "packaged"),
          text: cropText,
          target,
          packagedTarget,
          unlabelled,
        };
      }
      // Paddle found nothing usable: fall through to Tesseract pipeline.
    } catch (_) {
      // Fall through to Tesseract pipeline.
    }
  }

  return processWithTesseract(canvas, hooks);
}

async function processWithTesseract(canvas, hooks) {
  hooks = hooks || {};
  const Tesseract = await loadTesseract();

  // Global scan first: OCR the WHOLE frame twice (original + cleaned).
  // Word positions from both passes feed the generic label/date filters,
  // so no packet layout is assumed in advance.
  const wordSets = [];
  const texts = [];
  for (const variant of [canvas, preprocessForOcr(canvas)]) {
    try {
      const { data } = await Tesseract.recognize(variant, "eng");
      if (data.words && data.words.length) {
        const sx = canvas.width / variant.width;
        const sy = canvas.height / variant.height;
        wordSets.push(data.words.map((w) => ({
          ...w,
          bbox: { x0: w.bbox.x0 * sx, y0: w.bbox.y0 * sy, x1: w.bbox.x1 * sx, y1: w.bbox.y1 * sy },
        })));
      }
      if (data.text) texts.push(data.text);
    } catch (_) { /* try the next variant */ }
  }

  let target = null;
  let packagedTarget = null;
  for (const ws of wordSets) {
    const pair = targetsFromWords(ws);
    if (!target && pair.target) target = pair.target;
    if (!packagedTarget && pair.packagedTarget) packagedTarget = pair.packagedTarget;
    if (target && packagedTarget) break;
  }
  if (!target) {
    for (const ws of wordSets) {
      const lb = findLineBandTarget(ws);
      if (lb) {
        target = lb;
        if (packagedTarget && boxesOverlap(target.tokenBox, packagedTarget.tokenBox)) {
          packagedTarget = null;
          for (const ws2 of wordSets) {
            const alt = findDateTarget(ws2, "packaged", [target.tokenBox]);
            if (alt) { packagedTarget = alt; break; }
          }
        }
        break;
      }
    }
  }

  const bandBox = target && packagedTarget
    ? unionBox(target.box, packagedTarget.box)
    : (target ? target.box : (packagedTarget ? packagedTarget.box : null));
  const displayTarget = bandBox ? {
    box: bandBox,
    tokenBox: target ? target.tokenBox : null,
    tokenText: target ? target.tokenText : "",
    labelText: target ? target.labelText : "",
    title: target ? target.title : "",
  } : null;
  if (hooks.onTarget) hooks.onTarget(displayTarget);
  await animationPause(550);

  const region = target ? target.box
    : (packagedTarget ? packagedTarget.box
    : { x0: 0, y0: canvas.height * 0.3, x1: canvas.width, y1: canvas.height * 0.7 });
  const cleaned = preprocessForOcr(cropCanvasToBox(canvas, region));
  if (hooks.onReading) hooks.onReading();

  let regionText = "";
  try {
    const Tesseract = await loadTesseract();
    const { data } = await Tesseract.recognize(cleaned, "eng");
    regionText = data.text || "";
  } catch (_) { /* token reconstruction below may still work */ }

  let iso = "";
  if (target) {
    // Spatially-associated token first — crop text order can sequence a
    // neighbouring column's date before this label's own date.
    if (target.tokenText) iso = parsePrintedDate(`${target.labelText} ${target.tokenText}`);
    if (!iso) iso = parsePrintedDate(regionText);
  }
  let packagedIso = "";
  if (packagedTarget && packagedTarget.tokenText) {
    packagedIso = parsePackagedDate(`${packagedTarget.labelText} ${packagedTarget.tokenText}`);
  }
  if (!packagedIso && packagedTarget && region === packagedTarget.box) {
    packagedIso = parsePackagedDate(regionText);
  }
  if (!iso && !target && !packagedTarget) {
    // No located label anywhere: only a visibly labelled date in the
    // cleaned crop may claim expiry — never a bare date token.
    iso = parseLabelledExpiryOnly(regionText);
  }
  if (!packagedIso && !packagedTarget) {
    // Labelled PKD/MFG date in the globally scanned text (user confirms
    // every detected date against the pack photo before saving).
    packagedIso = parsePackagedDate(texts.join("\n")) || parsePackagedDate(regionText);
  }
  let unlabelled = null;
  if (!iso) {
    for (const ws of wordSets) {
      unlabelled = findUnlabelledDates(ws, [target ? target.tokenBox : null, packagedTarget ? packagedTarget.tokenBox : null].filter(Boolean));
      if (unlabelled) break;
    }
  }
  return {
    iso,
    packagedIso,
    useByTitle: target ? (target.title || "USE BY") : labelledTitleInText(regionText, "expiry"),
    packagedTitle: packagedTarget ? (packagedTarget.title || "PKD") : labelledTitleInText(regionText + "\n" + texts.join("\n"), "packaged"),
    text: regionText || texts.join("\n"),
    target,
    packagedTarget,
    unlabelled,
  };
}

function positionBox(el, box, canvasWidth, canvasHeight) {
  el.style.left = `${(box.x0 / canvasWidth) * 100}%`;
  el.style.top = `${(box.y0 / canvasHeight) * 100}%`;
  el.style.width = `${((box.x1 - box.x0) / canvasWidth) * 100}%`;
  el.style.height = `${((box.y1 - box.y0) / canvasHeight) * 100}%`;
}

function showFrozenFrame(canvas) {
  els.dateFrozen.src = canvasToPhotoDataURL(canvas);
  els.dateStage.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  els.dateFrozen.hidden = false;
  els.dateFrozen.classList.remove("reading");
  els.scanTarget.hidden = true;
  els.foundBox.hidden = true;
  els.guideFrame.hidden = true;
  els.dateVideo.hidden = true;
}

function restoreLiveVideo() {
  els.dateFrozen.hidden = true;
  els.dateFrozen.classList.remove("reading");
  els.scanTarget.hidden = true;
  els.foundBox.hidden = true;
  els.dateStage.style.aspectRatio = "";
  els.guideFrame.hidden = false;
  els.dateVideo.hidden = false;
}

async function imageFileToCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("decode failed"));
      img.src = url;
    });
    const naturalW = img.naturalWidth || 1600;
    const naturalH = img.naturalHeight || 1200;
    const scale = Math.min(1, 1600 / Math.max(naturalW, naturalH));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(naturalW * scale));
    canvas.height = Math.max(1, Math.round(naturalH * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Test path: upload a pack photo (downloaded or from the gallery) and run
// exactly the same targeted pipeline as a live capture — for checking
// products not in hand. Nothing here is product-specific.
async function handleUploadedImageFile(file) {
  if (!file) return;
  schedulePaddlePreload();
  let canvas;
  try {
    canvas = await imageFileToCanvas(file);
  } catch (_) {
    setStatus("Use a JPG or PNG photo.");
    return;
  }
  if (els.confirmSheet.hidden) {
    openConfirmSheet({ code: "", name: "", brand: "", image: "", found: false }, null);
  }
  els.dateScanner.hidden = false;
  els.dateStatus.textContent = "Reading photo…";
  try {
    await processCapturedCanvas(canvas, [{ canvas, score: 0 }], false);
  } catch (_) {
    els.dateStatus.textContent = "Read failed. Photo kept — type the dates.";
    setLoaderVisible(false);
    stopDateScanner();
  }
}

function openPhotoLightbox(src) {
  if (!src) return;
  els.lightboxImg.src = src;
  els.photoLightbox.hidden = false;
}

function closePhotoLightbox() {
  els.photoLightbox.hidden = true;
  els.lightboxImg.removeAttribute("src");
}

async function capturePrintedDate() {
  const btn = $("date-capture");
  if (!dateStream) return;
  btn.disabled = true;
  try {
    els.dateStatus.textContent = "Capturing…";
    const frames = await grabBurstFrames(els.dateVideo);
    await processCapturedCanvas(frames[0].canvas, frames, true);
  } catch (_) {
    els.dateStatus.textContent = "Read failed. Photo kept — type the date.";
    if (dateStream) restoreLiveVideo();
  } finally {
    setLoaderVisible(false);
    btn.disabled = false;
  }
}

// Shared by live camera capture and uploaded test images: freeze, target,
// clean, read, validate, then present detected dates for confirmation.
async function processCapturedCanvas(canvas, frames, liveInset) {
    // Keep this very photo: it becomes the item's pack photo and stays
    // visible in the confirm sheet, so the stamp can be checked by eye.
    sheetPackPhoto = canvasToPhotoDataURL(canvas);
    updatePhotoCompare();

    // Freeze the frame in the lens, target the stamp, go grayscale+
    // contrast while the targeted crop is cleaned and read, then
    // highlight the exact token that was read before storing it.
    setLoaderVisible(true);
    showFrozenFrame(canvas);
    let result = await processStampCanvas(canvas, {
      onLoading: () => {
        els.dateStatus.textContent = "Loading OCR (once)…";
      },
      onTarget: (target) => {
        if (target) {
          positionBox(els.scanTarget, target.box, canvas.width, canvas.height);
          els.scanTarget.hidden = false;
        }
        els.dateStatus.textContent = target
          ? "Date found — reading…"
          : "No stamp found — trying the middle…";
      },
      onReading: () => {
        els.dateFrozen.classList.add("reading");
      },
    });

    // Consensus: if the sharpest frame found nothing, or its date token
    // was low-confidence, read the next-best frame too and compare.
    let secondIso = "";
    const lowConfidence = !result.target ||
      typeof result.target.tokenScore !== "number" || result.target.tokenScore < 75;
    if ((!result.iso || lowConfidence) && frames[1]) {
      els.dateStatus.textContent = "Trying another frame…";
      try {
        const second = await processStampCanvas(frames[1].canvas, {});
        if (second.iso) secondIso = second.iso;
        if (!result.iso && second.iso) result = second;
        if (!result.packagedIso && second.packagedIso) result.packagedIso = second.packagedIso;
        if (!result.packagedTitle && second.packagedTitle) result.packagedTitle = second.packagedTitle;
      } catch (_) { /* the sharpest frame's result stands */ }
    }

    // Validation, pharma-style: a packaged date that does not precede the
    // expiry date is a misread, never a fact — blank it and warn.
    let validationWarning = "";
    if (result.iso && result.packagedIso && result.packagedIso >= result.iso) {
      validationWarning = "Packaged can't be after expiry — left blank.";
      result.packagedIso = "";
    }
    if (result.iso && secondIso && secondIso !== result.iso) {
      validationWarning += `${validationWarning ? " " : ""}Frames disagree on USE BY (${prettyDate(result.iso)} vs ${prettyDate(secondIso)}) — check the packet.`;
    }
    // A "expiry" date before the bought-on date is almost certainly a
    // manufacturing/packaged date wearing the wrong title (a real
    // failure): demote it to an unlabelled suggestion instead of filing it.
    let suspectUnlabelled = null;
    if (result.iso && result.iso < els.fPurchase.value) {
      suspectUnlabelled = {
        iso: result.iso,
        tokenText: result.target ? result.target.tokenText : result.iso,
        context: result.target ? result.target.labelText : "",
      };
      validationWarning += `${validationWarning ? " " : ""}That date is before Bought on — likely the packaged date. Not saved as expiry.`;
      result.iso = "";
    }

    const isoDate = result.iso ? parseISODate(result.iso) : null;
    const isoPlausible = Boolean(isoDate && plausibleYear(isoDate.getFullYear()));
    if (isoPlausible) {
      setLoaderVisible(false);
      els.fExpiry.value = result.iso;
      expiryTouched = true;
      if (result.packagedIso) els.fPackaged.value = result.packagedIso;
      if (result.target) {
        positionBox(els.foundBox, result.target.tokenBox || result.target.box, canvas.width, canvas.height);
        els.foundBox.hidden = false;
      }
      els.dateStatus.textContent = result.target && result.target.tokenText
        ? `Found "${result.target.tokenText}" — saving…`
        : "Date found — saving…";
      await animationPause(700);
      stopDateScanner();
      const detected = [`${result.useByTitle || "USE BY"} — ${prettyDate(result.iso)}`];
      if (result.packagedIso) {
        detected.push(`${result.packagedTitle || "PKD"} — ${prettyDate(result.packagedIso)}`);
      }
      els.lookupNote.textContent =
        `Detected: ${detected.join(" · ")}. Check the packet.` +
        (validationWarning ? ` ${validationWarning}` : "");
      setStatus("Date read.");
    } else if (result.packagedIso || suspectUnlabelled || result.unlabelled) {
      setLoaderVisible(false);
      if (result.packagedIso) els.fPackaged.value = result.packagedIso;
      const cand = suspectUnlabelled || result.unlabelled;
      if (cand) showUnlabelledSuggestion(cand);
      els.dateStatus.textContent = cand
        ? `Found ${cand.tokenText} — confirm below.`
        : `Found ${result.packagedTitle || "PKD"} ${prettyDate(result.packagedIso)} — no expiry read. Recapture or type it.`;
      await animationPause(650);
      if (liveInset) restoreLiveVideo();
      const parts = [];
      if (result.packagedIso) {
        parts.push(`Detected: ${result.packagedTitle || "PKD"} — ${prettyDate(result.packagedIso)}.`);
      }
      if (cand) {
        parts.push(`Found ${cand.tokenText} (${prettyDate(cand.iso)}) — no label. Tap below to say which.`);
      }
      els.lookupNote.textContent =
        parts.join(" ") + (validationWarning ? ` ${validationWarning}` : "");
    } else {
      setLoaderVisible(false);
      els.dateStatus.textContent =
        "No date read. Closer to the stamp, more light — or type it. Photo kept.";
      await animationPause(650);
      if (liveInset) restoreLiveVideo();
    }
}

/* ---------- theme / settings ---------- */

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function storedTheme() {
  const v = localStorage.getItem(THEME_KEY);
  return v === "light" || v === "dark" || v === "system" ? v : "system";
}

function applyTheme() {
  const setting = storedTheme();
  const resolved = setting === "system" ? (systemDark.matches ? "dark" : "light") : setting;
  document.documentElement.dataset.theme = resolved;
  document.querySelectorAll('input[name="theme"]').forEach((r) => {
    r.checked = r.value === setting;
  });
}

systemDark.addEventListener("change", () => {
  if (storedTheme() === "system") applyTheme();
});

/* ---------- events ---------- */

els.dbPhoto.addEventListener("error", () => { els.dbFigure.hidden = true; });
els.packPhoto.addEventListener("error", () => { els.packFigure.hidden = true; });

$("scan-btn").addEventListener("click", startScanner);
$("scanner-close").addEventListener("click", () => stopScanner());
$("scan-date-btn").addEventListener("click", startDateScanner);
$("date-scanner-close").addEventListener("click", () => stopDateScanner());
$("date-capture").addEventListener("click", capturePrintedDate);
$("date-manual-btn").addEventListener("click", () => stopDateScanner());
$("torch-btn").addEventListener("click", toggleTorch);
$("upload-test-btn").addEventListener("click", () => $("upload-test-input").click());
$("upload-test-input").addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  handleUploadedImageFile(file);
});
$("date-upload-btn").addEventListener("click", () => $("date-upload-input").click());
$("date-upload-input").addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  handleUploadedImageFile(file);
});
els.packPhoto.addEventListener("click", () => openPhotoLightbox(sheetPackPhoto));

$("detail-close").addEventListener("click", closeDetail);
els.detailPhoto.addEventListener("load", () => {
  els.detailPhoto.hidden = false;
  els.detailFallback.hidden = true;
});
els.detailPhoto.addEventListener("error", () => {
  const fb = els.detailPhoto.dataset.fallbackSrc;
  if (fb) {
    els.detailPhoto.dataset.fallbackSrc = "";
    els.detailPhoto.src = fb;
  } else {
    els.detailPhoto.hidden = true;
    els.detailFallback.hidden = false;
  }
});
$("detail-edit").addEventListener("click", () => {
  const item = items.find((it) => it.id === currentDetailId);
  if (!item) return;
  closeDetail();
  openConfirmSheet({
    code: item.code || "", name: item.name, brand: item.brand || "",
    image: item.image || "", imageHQ: item.imageHQ || "",
    packagingShape: item.packagingShape || "", found: true,
  }, item);
});
els.detailUsed.addEventListener("click", () => {
  const item = items.find((it) => it.id === currentDetailId);
  if (!item) return;
  item.qty -= 1;
  if (item.qty <= 0) items = items.filter((it) => it.id !== item.id);
  saveItems();
  render();
  closeDetail();
});
els.detailRemove.addEventListener("click", () => {
  if (!detailRemoveArmed) {
    detailRemoveArmed = true;
    els.detailRemoveLabel.textContent = "Tap again to remove";
    detailRemoveTimer = setTimeout(resetDetailRemove, 3000);
    return;
  }
  const id = currentDetailId;
  items = items.filter((it) => it.id !== id);
  saveItems();
  render();
  closeDetail();
  setStatus("Removed.");
});
$("lightbox-close").addEventListener("click", closePhotoLightbox);
els.photoLightbox.addEventListener("click", (e) => {
  if (e.target === els.photoLightbox || e.target === els.lightboxImg) closePhotoLightbox();
});
$("unlabelled-as-expiry").addEventListener("click", () => {
  if (!pendingUnlabelled) return;
  els.fExpiry.value = pendingUnlabelled.iso;
  expiryTouched = true;
  els.lookupNote.textContent = "Set as Expires on — check the packet.";
  hideUnlabelledSuggestion();
});
$("unlabelled-as-packaged").addEventListener("click", () => {
  if (!pendingUnlabelled) return;
  els.fPackaged.value = pendingUnlabelled.iso;
  els.lookupNote.textContent = "Set as Packaged on — check the packet.";
  hideUnlabelledSuggestion();
});

$("manual-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = $("manual-code").value;
  $("manual-code").value = "";
  handleCode(code, "manual");
});

$("scanner-manual-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (scanHandled) return;
  const code = $("scanner-code").value;
  $("scanner-code").value = "";
  scanHandled = true;
  stopScanner();
  handleCode(code, "manual");
});

els.fExpiry.addEventListener("input", () => { expiryTouched = true; });
els.fPurchase.addEventListener("change", () => {
  if (editingId || expiryTouched || !pending) return;
  const suggested =
    pending.suggestedExpiry || suggestedExpiryFor(pending.code, els.fPurchase.value);
  if (suggested) els.fExpiry.value = suggested;
});

$("confirm-cancel").addEventListener("click", closeConfirmSheet);
$("confirm-save").addEventListener("click", saveFromSheet);
els.confirmSheet.addEventListener("click", (e) => {
  if (e.target === els.confirmSheet) closeConfirmSheet();
});

$("open-settings").addEventListener("click", () => {
  updateEngineNote();
  els.settingsSheet.hidden = false;
});
$("settings-close").addEventListener("click", () => {
  els.settingsSheet.hidden = true;
});
els.settingsSheet.addEventListener("click", (e) => {
  if (e.target === els.settingsSheet) els.settingsSheet.hidden = true;
});
document.querySelectorAll('input[name="theme"]').forEach((r) => {
  r.addEventListener("change", () => {
    if (r.checked) {
      localStorage.setItem(THEME_KEY, r.value);
      applyTheme();
    }
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!els.photoLightbox.hidden) closePhotoLightbox();
  else if (!els.detail.hidden) closeDetail();
  else if (!els.dateScanner.hidden) stopDateScanner();
  else if (!els.confirmSheet.hidden) closeConfirmSheet();
  else if (!els.settingsSheet.hidden) els.settingsSheet.hidden = true;
  else if (!els.scanner.hidden) stopScanner();
});

/* ---------- init ---------- */

/* One-time upgrade for items saved before packaging shapes existed:
   items with a barcode but no packagingShape field yet get one silent
   lookup (success or failure, the field is then set — never re-asked). */
async function backfillPackagingShapes() {
  const pendingItems = items.filter((it) => it.code && it.packagingShape === undefined);
  if (!pendingItems.length) return;
  let changed = false;
  for (const item of pendingItems) {
    try {
      const p = await lookupProduct(item.code);
      item.packagingShape = p.packagingShape || "";
    } catch (_) {
      item.packagingShape = "";
    }
    changed = true;
  }
  if (changed) {
    saveItems();
    render();
  }
}

applyTheme();
updateEngineNote();
render();
backfillPackagingShapes();
