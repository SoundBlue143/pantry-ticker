/* PantryTicker MVP — vanilla JS.
   Flow: scan barcode -> Open Food Facts lookup -> user confirms bought/expiry
   dates only -> saved on this device (localStorage). No accounts, no feed,
   nothing engineered to keep you here. */

"use strict";

const ITEMS_KEY = "pantryticker.items.v1";
const THEME_KEY = "pantryticker.theme.v1";
const ZXING_URL = "https://unpkg.com/@zxing/library@0.20.0/umd/index.min.js";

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
};

let items = loadItems();
let pending = null;      // { code, name, brand, image, found }
let editingId = null;    // item id when editing, else null
let scanStream = null;
let scanReader = null;
let scanRaf = null;
let scanHandled = false;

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
  try {
    localStorage.setItem(ITEMS_KEY, JSON.stringify(items));
  } catch (_) {
    setStatus("Could not save on this device (storage unavailable).");
  }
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

  const thumb = document.createElement(item.image ? "img" : "div");
  thumb.className = item.image ? "thumb" : "thumb thumb-fallback";
  if (item.image) {
    thumb.src = item.image;
    thumb.alt = "";
    thumb.loading = "lazy";
    thumb.addEventListener("error", () => {
      const fb = document.createElement("div");
      fb.className = "thumb thumb-fallback";
      fb.textContent = (item.name.trim()[0] || "?").toUpperCase();
      thumb.replaceWith(fb);
    }, { once: true });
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
  const image =
    p.image_front_small_url || p.image_front_url || p.image_url ||
    (p.selected_images && p.selected_images.front &&
     p.selected_images.front.display && p.selected_images.front.display.small) || "";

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

function openConfirmSheet(product, existingItem) {
  pending = product;
  editingId = existingItem ? existingItem.id : null;
  els.formError.textContent = "";
  els.lookupNote.textContent = "";
  els.duplicateNote.textContent = "";

  els.fName.value = product.name || "";
  els.fPurchase.value = existingItem ? (existingItem.purchaseDate || todayISO()) : todayISO();
  els.fExpiry.value = existingItem ? (existingItem.expiryDate || "") : "";
  els.fQty.value = existingItem ? String(existingItem.qty || 1) : "1";
  setPlace(existingItem ? (existingItem.place || "Pantry") : "Pantry");

  const brandLine = [product.brand, product.code ? `Barcode ${product.code}` : ""]
    .filter(Boolean).join(" · ");
  els.codeLine.textContent = editingId ? "Editing saved item" : brandLine;

  if (!editingId && !product.found && product.code) {
    els.lookupNote.textContent =
      "Not in Open Food Facts yet — name it yourself. (Contributing it back comes later; nothing is uploaded now.)";
  }

  if (!editingId && product.code) {
    const existing = items.find((it) => (it.code || "") === product.code);
    if (existing) {
      els.duplicateNote.textContent =
        `You already have ${existing.qty} — saving adds ${els.fQty.value || 1} more and updates the dates.`;
    }
  }

  els.confirmSheet.hidden = false;
  els.fName.focus();
  if (document.activeElement === els.fName) els.fName.select();
}

function closeConfirmSheet() {
  els.confirmSheet.hidden = true;
  pending = null;
  editingId = null;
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
      if (!existing.brand && pending.brand) existing.brand = pending.brand;
      setStatus(`Added — now ${existing.qty} in total.`);
    } else {
      items.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        code: pending ? (pending.code || "") : "",
        name,
        brand: pending ? (pending.brand || "") : "",
        image: pending ? (pending.image || "") : "",
        purchaseDate,
        expiryDate,
        qty,
        place,
      });
      setStatus("Saved. Done — nothing else to do here.");
    }
  }

  saveItems();
  closeConfirmSheet();
  render();
}

async function handleCode(rawCode) {
  const code = String(rawCode || "").replace(/[\s-]/g, "");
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
  setStatus("");
  openConfirmSheet(product, null);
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
          formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39"],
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
            handleCode(code);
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
        handleCode(code);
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

$("scan-btn").addEventListener("click", startScanner);
$("scanner-close").addEventListener("click", () => stopScanner());

$("manual-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = $("manual-code").value;
  $("manual-code").value = "";
  handleCode(code);
});

$("scanner-manual-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (scanHandled) return;
  const code = $("scanner-code").value;
  $("scanner-code").value = "";
  scanHandled = true;
  stopScanner();
  handleCode(code);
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
  if (!els.confirmSheet.hidden) closeConfirmSheet();
  else if (!els.settingsSheet.hidden) els.settingsSheet.hidden = true;
  else if (!els.scanner.hidden) stopScanner();
});

/* ---------- init ---------- */

applyTheme();
render();
