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
  fQty: $("f-qty"),
  settingsSheet: $("settings-sheet"),
  dateScanner: $("date-scanner"),
  dateVideo: $("date-video"),
  dateStatus: $("date-status"),
  dateProductLine: $("date-product-line"),
  photoCompare: $("photo-compare"),
  dbFigure: $("db-figure"),
  dbPhoto: $("db-photo"),
  packFigure: $("pack-figure"),
  packPhoto: $("pack-photo"),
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
let sheetDbImage = "";    // database photo shown in confirm sheet
let sheetPackPhoto = "";  // user's captured pack photo (data URL) for this sheet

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
      setStatus("Saved — oldest pack photo dropped (device storage full). Dates are safe.");
    }
  }
  setStatus("Could not save on this device (storage unavailable).");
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

function parseDateInSegment(segment, allowCompact) {
  const s = " " + String(segment || "").toUpperCase() + " ";
  let mm;

  // 12 JAN 27 / 12-JAN-2027
  mm = s.match(/(\d{1,2})[\s\-\.](JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*[\s\-\.\/]*(\d{2,4})/);
  if (mm && MONTHS[mm[2]]) {
    const iso = validISODate(expandYear(mm[3].length === 2 ? mm[3] : mm[3].slice(2)), MONTHS[mm[2]], Number(mm[1]));
    if (iso) return iso;
  }
  // JAN 2027 -> last day of that month (packs print month-year like this)
  mm = s.match(/(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*[\s\-\.\/]*(\d{4})/);
  if (mm && MONTHS[mm[1]]) {
    const iso = lastDayISO(Number(mm[2]), MONTHS[mm[1]]);
    if (iso) return iso;
  }
  // DD/MM/YYYY with slashes, dots, dashes OR SPACES between the parts.
  // Indian inkjet stamps often print "28 5 2027", and OCR drops slashes.
  mm = s.match(/\b(\d{1,2})[\s\/\-.]+(\d{1,2})[\s\/\-.]+(\d{2,4})\b/);
  if (mm) {
    const y = mm[3].length === 2 ? expandYear(mm[3]) : Number(mm[3]);
    const iso = tryDMY(Number(mm[1]), Number(mm[2]), y);
    if (iso) return iso;
  }
  if (allowCompact) {
    // Compact/grouped stamps, only trusted next to a USE BY / EXP label:
    // 28052027 (DDMMYYYY), 3010 2026 (DDMM YYYY), 285 2027 (DD M YYYY with
    // the slash lost), 280527 (DDMMYY).
    mm = s.match(/\b(\d{2})[\s\/\-\.]*(\d{2})[\s\/\-\.]*(\d{4})\b/);
    if (mm) { const iso = validISODate(Number(mm[3]), Number(mm[2]), Number(mm[1])); if (iso) return iso; }
    mm = s.match(/\b(\d{2})[\s\/\-\.]*(\d)[\s\/\-\.]*(\d{4})\b/);
    if (mm) { const iso = validISODate(Number(mm[3]), Number(mm[2]), Number(mm[1])); if (iso) return iso; }
    mm = s.match(/\b(\d)(\d{2})[\s\/\-\.]*(\d{4})\b/);
    if (mm) { const iso = validISODate(Number(mm[3]), Number(mm[2]), Number(mm[1])); if (iso) return iso; }
    mm = s.match(/\b(\d{2})(\d{2})(\d{2})\b/);
    if (mm) { const iso = validISODate(expandYear(mm[3]), Number(mm[2]), Number(mm[1])); if (iso) return iso; }
  }
  // MM/YYYY or MM-YY -> last day of month
  mm = s.match(/\b(0?[1-9]|1[0-2])[\s\/\-.]+(\d{4})\b/);
  if (mm) {
    const iso = lastDayISO(Number(mm[2]), Number(mm[1]));
    if (iso && parseISODate(iso) >= new Date(2000, 0, 1)) return iso;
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
  els.count.textContent = sorted.length
    ? `${sorted.length} item${sorted.length === 1 ? "" : "s"}`
    : "";

  for (const item of sorted) {
    els.items.appendChild(renderItem(item));
  }
}

function renderItem(item) {
  const li = document.createElement("li");
  li.className = "item";

  // The user's own pack photo is the item's face; database photo is fallback.
  const primarySrc = item.packPhoto || item.image || "";
  const fallbackSrc = item.packPhoto && item.image ? item.image : "";
  const thumb = document.createElement(primarySrc ? "img" : "div");
  thumb.className = primarySrc ? "thumb" : "thumb thumb-fallback";
  if (primarySrc) {
    thumb.src = primarySrc;
    if (fallbackSrc) thumb.dataset.fallback = fallbackSrc;
    thumb.alt = item.packPhoto ? `${item.name} — your pack photo` : "";
    thumb.loading = "lazy";
    thumb.addEventListener("error", () => {
      if (thumb.dataset.fallback) {
        thumb.src = thumb.dataset.fallback;
        delete thumb.dataset.fallback;
        return;
      }
      const fb = document.createElement("div");
      fb.className = "thumb thumb-fallback";
      fb.textContent = (item.name.trim()[0] || "?").toUpperCase();
      thumb.replaceWith(fb);
    });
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
  bits.push(item.expiryDate ? `expires ${prettyDate(item.expiryDate)}` : "no expiry set");
  if (item.brand) bits.push(item.brand);
  meta.textContent = bits.join(" · ");

  const actions = document.createElement("div");
  actions.className = "item-actions";

  const usedBtn = makeTextButton(item.qty > 1 ? "Used one" : "Used up", () => {
    item.qty -= 1;
    if (item.qty <= 0) items = items.filter((it) => it.id !== item.id);
    saveItems();
    render();
  });

  const editBtn = makeTextButton("Edit dates", () => openConfirmSheet({
    code: item.code || "",
    name: item.name,
    brand: item.brand || "",
    image: item.image || "",
    found: true,
  }, item));

  const removeBtn = makeTextButton("Remove", null);
  let armed = false;
  let armTimer = null;
  removeBtn.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      removeBtn.textContent = "Tap again to remove";
      removeBtn.classList.add("confirm-remove");
      armTimer = setTimeout(() => {
        armed = false;
        removeBtn.textContent = "Remove";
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
  main.append(name, meta, actions);

  const days = document.createElement("span");
  days.className = "days" + (diff !== null && diff <= 2 ? " soon" : "") + (diff === null ? " none" : "");
  days.textContent = daysLabel(diff);

  li.append(thumb, main, days);
  return li;
}

function makeTextButton(label, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

function setStatus(text) {
  els.status.textContent = text || "";
}

/* ---------- product lookup (Open Food Facts) ---------- */

async function lookupProduct(code) {
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`lookup failed: ${res.status}`);
  const data = await res.json();
  const p = data && data.product;
  if (!p) return { found: false, name: "", brand: "", image: "" };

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

  return { found: Boolean(name), name, brand, image: /^https:\/\//.test(image) ? image : "" };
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

function openConfirmSheet(product, existingItem) {
  pending = product;
  editingId = existingItem ? existingItem.id : null;
  expiryTouched = false;
  sheetDbImage = product.image || (existingItem ? (existingItem.image || "") : "");
  sheetPackPhoto = existingItem ? (existingItem.packPhoto || "") : "";
  els.formError.textContent = "";
  els.lookupNote.textContent = "";
  els.duplicateNote.textContent = "";

  els.fName.value = product.name || "";
  els.fPurchase.value = existingItem ? (existingItem.purchaseDate || todayISO()) : todayISO();
  els.fExpiry.value = existingItem ? (existingItem.expiryDate || "") : "";

  if (!existingItem) {
    // Automatic expiry, best honest source first: GS1 barcode payload,
    // then this product's shelf-life learned from your previous packs.
    const suggested =
      product.suggestedExpiry ||
      suggestedExpiryFor(product.code, els.fPurchase.value);
    if (suggested) {
      els.fExpiry.value = suggested;
      els.lookupNote.textContent =
        "Expiry pre-filled — please glance at the pack stamp and adjust if it differs.";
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
  els.codeLine.textContent = editingId ? "Editing saved item" : brandLine;

  if (!editingId && !product.found && product.code) {
    els.lookupNote.textContent =
      (els.lookupNote.textContent ? els.lookupNote.textContent + " " : "") +
      "Not in Open Food Facts yet — name it yourself. (Contributing it back comes later; nothing is uploaded now.)";
  }

  if (!editingId && product.code) {
    const existing = items.find((it) => (it.code || "") === product.code);
    if (existing) {
      els.duplicateNote.textContent =
        `You already have ${existing.qty} — saving adds ${els.fQty.value || 1} more and updates the dates.`;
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
  sheetPackPhoto = "";
  updatePhotoCompare();
}

function saveFromSheet() {
  const name = els.fName.value.trim();
  if (!name) {
    els.formError.textContent = "Give it a name first — even a short one helps future-you.";
    els.fName.focus();
    return;
  }

  const purchaseDate = els.fPurchase.value || todayISO();
  const expiryDate = els.fExpiry.value || "";
  const qty = Math.max(1, parseInt(els.fQty.value, 10) || 1);
  const place = getPlace();

  if (editingId) {
    const item = items.find((it) => it.id === editingId);
    if (item) {
      item.name = name;
      item.purchaseDate = purchaseDate;
      item.expiryDate = expiryDate;
      item.qty = qty;
      item.place = place;
      if (sheetPackPhoto) item.packPhoto = sheetPackPhoto;
      if (!item.image && sheetDbImage) item.image = sheetDbImage;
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
      if (sheetPackPhoto) existing.packPhoto = sheetPackPhoto;
      if (!existing.brand && pending.brand) existing.brand = pending.brand;
      setStatus(`Added — now ${existing.qty} in total.`);
    } else {
      items.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        code: pending ? (pending.code || "") : "",
        name,
        brand: pending ? (pending.brand || "") : "",
        image: pending ? (pending.image || "") : "",
        packPhoto: sheetPackPhoto || "",
        purchaseDate,
        expiryDate,
        qty,
        place,
      });
      setStatus("Saved. Done — nothing else to do here.");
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
    setStatus("That doesn't look like a full barcode — check the number and try again.");
    return;
  }

  stopScanner();
  setStatus("Looking up…");

  let product;
  try {
    product = await lookupProduct(code);
  } catch (_) {
    product = { found: false, name: "", brand: "", image: "" };
    setStatus("Couldn't reach the product database — you can still add it by hand.");
  }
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
  scanHandled = false;
  els.scannerError.textContent = "";
  els.scanner.hidden = false;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.scannerError.textContent = "Camera isn't available here — type the barcode number instead.";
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
      "Couldn't start the camera (permission denied, or this browser can't scan). Type the number instead — it works just as well.";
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

async function startDateScanner() {
  els.dateStatus.textContent = "";
  const label = pending
    ? ([pending.name, pending.brand].filter(Boolean).join(" · ") || pending.code || "")
    : "";
  els.dateProductLine.textContent = label
    ? `For ${label} — show its printed expiry stamp.`
    : "Show the printed expiry stamp.";
  els.dateScanner.hidden = false;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.dateStatus.textContent = "Camera isn't available here — type the date instead.";
    return;
  }
  try {
    dateStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
    els.dateVideo.srcObject = dateStream;
    await els.dateVideo.play();
  } catch (_) {
    els.dateStatus.textContent = "Couldn't start the camera (permission denied?). Type the date instead.";
    stopDateScanner(true);
  }
}

function stopDateScanner(keepOverlay) {
  if (dateStream) {
    dateStream.getTracks().forEach((t) => t.stop());
    dateStream = null;
  }
  if (els.dateVideo) els.dateVideo.srcObject = null;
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

async function capturePrintedDate() {
  const btn = $("date-capture");
  if (!dateStream) return;
  btn.disabled = true;
  els.dateStatus.textContent = "Reading the date… (first read downloads the OCR engine, ~seconds)";
  try {
    const video = els.dateVideo;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / (video.videoWidth || 1600));
    canvas.width = Math.max(1, Math.round((video.videoWidth || 1600) * scale));
    canvas.height = Math.max(1, Math.round((video.videoHeight || 1200) * scale));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);

    // Keep this very photo: it becomes the item's pack photo and stays
    // visible in the confirm sheet, so the stamp can be checked by eye.
    sheetPackPhoto = canvasToPhotoDataURL(canvas);
    updatePhotoCompare();

    const iso = parsePrintedDate(await ocrTextFromCanvas(canvas));
    if (iso) {
      els.fExpiry.value = iso;
      expiryTouched = true;
      stopDateScanner();
      els.lookupNote.textContent = "Date read from your pack photo — check it matches the stamp.";
      setStatus("Expiry read from the pack.");
    } else {
      els.dateStatus.textContent =
        "Couldn't read a date there. Get closer, add light, recapture — or type the date. Your photo is kept either way.";
    }
  } catch (_) {
    els.dateStatus.textContent = "Reading failed (network/OCR unavailable). Your photo is kept — type the date instead.";
  } finally {
    btn.disabled = false;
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
  if (!els.dateScanner.hidden) stopDateScanner();
  else if (!els.confirmSheet.hidden) closeConfirmSheet();
  else if (!els.settingsSheet.hidden) els.settingsSheet.hidden = true;
  else if (!els.scanner.hidden) stopScanner();
});

/* ---------- init ---------- */

applyTheme();
render();
