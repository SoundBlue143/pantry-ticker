# PantryTicker

A calm, minimal pantry web app: scan a barcode, confirm the bought/expiry
dates, and see what's expiring soon — so food gets used, not wasted.

**Built on Principle Zero** (see the workspace `MEMORY.md`): enter, get the
answer, leave. No feed, no streaks, no notifications engineered to hook you.
Success = food and money saved, *not* time spent in the app.

## MVP (this version)

Plain HTML/CSS/JS — no build step.

- **Barcode-first input:** camera scanning via the browser `BarcodeDetector`
  API, falling back to the open-source ZXing library. Typing the number
  always works too.
- **Lookup:** the barcode encodes only the product ID (GTIN), so it's looked
  up in the open [Open Food Facts](https://world.openfoodfacts.org) database
  to prefill name/brand/photo. Unknown products are named by hand.
- **One tiny confirmation:** bought-on date (defaults to today, editable),
  expiry date from the pack, quantity, and Pantry/Fridge/Freezer.
- **Expiry, as automatic as honesty allows** (a barcode alone never contains
  the printed date, and database expiry fields are stale): GS1 payloads are
  parsed when present; a "Read expiry date from pack" button OCRs the printed
  stamp (Tesseract.js); and shelf-life learned from *your* previous packs of
  the same barcode pre-fills a suggestion you glance-check against the stamp.
  Product photos use the smallest Open Food Facts image, preloaded at lookup.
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
