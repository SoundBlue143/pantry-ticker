# PantryTicker

A calm, minimal pantry web app: scan a barcode, confirm the bought/expiry
dates, and see what's expiring soon — so food gets used, not wasted.

**Built on Principle Zero** (see the workspace `MEMORY.md`): enter, get the
answer, leave. No feed, no streaks, no notifications engineered to hook you.
Success = food and money saved, *not* time spent in the app.

## MVP (this version)

Plain HTML/CSS/JS — no build step.

**Build: v0.8.0 — functionality test** (footer-labelled in the app).
Adds image-upload testing (main screen + stamp scanner): upload any pack
photo and the identical targeted pipeline reads it — nothing is hard-coded
to any product. Tap your pack photo in the confirm sheet to view it enlarged;
tap a list thumbnail to reopen its dates.
Title↔date association is now global and strict: every label occurrence
(USE BY / EXPIRY / PKD / MFD…) competes for its nearest date token by
position, each token is claimed by at most one title, and a date with no
readable label is **never** auto-filed — it is offered as an unlabelled
suggestion ("which date is it?") with nearby-word context. A detected
"expiry" before the bought-on date is demoted the same way (it is almost
certainly the manufacturing date). Retained from v0.6: factory/native
capture guidance (guide frame, sharpness meter, torch), burst capture with
sharpest-frame + second-frame consensus, pharma-style validation
(packaged must precede expiry), PaddleOCR preload + Service Worker
Cache-First engine caching, and v0.5.1 parser hardening.
Primary OCR is now PaddleOCR (PP-OCRv5 via ONNX Runtime Web, lazy-loaded
from CDN on first capture) — a scene-text detector built for real photos
(skew, gloss, clutter) — with the tuned Tesseract global pipeline kept as
fallback. The whole frame is OCR'd; relevant label/date
lines are filtered from decoration ("Music Time", packet art) generically;
the stamp line band is auto-cropped, cleaned (grayscale+contrast), and
re-read. Detected fields are presented for confirmation — title + date
(e.g. `USE BY — 28 May 2027`, `PKD — 30 Oct 2026`) beside your pack photo —
with manual **Expires on** and **Packaged on** fields always available.
Parsing handles `USE BY` labels, spaced dates (`28 5 2027`), compact dates
(`285 2027`, `3010 2026`), ignores time lines, and never guesses PKD/MFG
dates as expiry.

- **Barcode-first input:** camera scanning via the browser `BarcodeDetector`
  API, falling back to the open-source ZXing library. Typing the number
  always works too.
- **Lookup:** the barcode encodes only the product ID (GTIN), so it's looked
  up in the open [Open Food Facts](https://world.openfoodfacts.org) database
  to prefill name/brand/photo. Unknown products are named by hand.
- **One tiny confirmation:** bought-on date (defaults to today, editable),
  expiry date from the pack, quantity, and Pantry/Fridge/Freezer.
- **Two-scan flow:** scan the barcode (name/brand/database photo come from
  Open Food Facts), then show the printed expiry stamp to the camera — a
  camera barcode scan flows straight into this step. Tesseract.js OCR reads
  the date, and **the very photo you took is kept as the item's pack photo**:
  the confirm sheet shows the database photo and your pack photo side by
  side, so you can verify the product *and* read the stamp yourself. GS1
  payloads are also parsed when present, and shelf-life learned from *your*
  previous packs pre-fills a suggestion. (A barcode alone never contains the
  printed date, and database expiry fields are stale — hence the second scan.)
  Product photos from the database use the smallest image, preloaded at lookup.
- **Ticker list:** items sorted by soonest expiry, with calm "expires today /
  tomorrow / in N days" labels. Mark items used, edit dates, or remove them.
- **Settings → Appearance:** calm light / calm dark / system. Default view
  stays minimal either way.
- **Private by default:** items live in `localStorage` on your device. No
  account, no tracking.

## Run / deploy

Open `index.html` through any static server (camera needs HTTPS or
localhost). Deployed on Vercel; pushes to `main` auto-deploy.

## Roadmap

- "Use this today" recipe suggestion (Mealie) for soonest-expiring items
- Receipt scan (Tesseract OCR) as a bulk-add alternative
- Optional gentle expiry digest (off by default)
- Polished rebuild in Next.js/React, borrowing minimal components from
  galleries like 21st.dev / Uiverse — same Principle Zero, prettier quiet.
