# SmartLib AI — Smart Library Barcode & Accession Management System

Production full-stack library accessioning, dual barcode scanning, automated ISBN cataloging, and exact Excel template management system built with **Next.js App Router**, **TypeScript**, **Tailwind CSS**, **Supabase PostgreSQL & Auth**, **ZXing Browser**, **Google Books & Open Library APIs**, and **ExcelJS**.

---

## Core Workflow

1. **Accession Number First**: Staff enter or auto-increment the unique physical Accession Number (numeric or alphanumeric, preserving leading zeros such as `000125` or `LIB-2026-001`). Duplicate Accession Numbers are detected immediately before scanning unlocks.
2. **Dual Barcode Scanning + Manual Entry**:
   - **Barcode Machine (HID Keyboard-Wedge)**: Supports wired USB, 2.4GHz wireless USB, USB OTG, and Bluetooth HID scanners with configurable `Enter`, `Tab`, or manual submit suffixes.
   - **Phone Camera / Webcam**: Real-time camera scanning via `@zxing/browser` and `MediaDevices` API with rear-camera preference, camera switching, torch/flashlight toggle (when supported), autofocus, sound/haptics, barcode image upload, and automatic camera resource cleanup.
   - **Manual Entry**: Type or paste ISBN-10, ISBN-13, or library barcodes.
3. **Multi-Source Barcode Lookup, Learning DB & Photo OCR**:
   - Validates ISBN-10 / ISBN-13 checksums, converts ISBN-10 ↔ ISBN-13, preserves raw scanned barcodes verbatim (even on checksum failures), and distinguishes `invalid_checksum`, `not_found`, `api_auth_error`, `api_quota_exceeded`, `network_error`, `incomplete_metadata`, and `non_isbn_unmapped`.
   - Server-side lookup priority: **Learned Barcode Mappings (`barcode_mappings`) → Local Verified Catalogue → ISBN Cache → Google Books API → Open Library API (Books, Editions, Authors, Works) → Library of Congress → Crossref → Internet Archive**.
   - **Scan Book Photos Fallback**: Free client-side OCR via `tesseract.js` with canvas contrast/rotation preprocessing plus optional server-side `GEMINI_API_KEY` Vision extraction for Front Cover, Back Cover, Title Page, Copyright Page, Last Page, and Purchase Invoice (keeping printed MRP strictly separate from library purchase price).
   - Verifies edition ISBN match strictly, displays per-field source provenance, and highlights conflicts and low-confidence OCR values before saving to permanently teach `barcode_mappings`.
4. **Exact 24-Field Excel Form & Export**:
   - Populates and verifies all 24 exact columns matching `templates/book template.xlsx` (`book template.xlsx`), leaving unavailable fields blank (never fabricating Call Numbers, Editions, Volumes, Publisher Places, or Purchase Prices).
   - Saves atomically via PostgreSQL RPC `save_book_copy_transaction`, supports **Save and Scan Next** with Accession Number auto-increment, **Bulk Entry** session defaults, **Offline Draft Queue** via IndexedDB, **Excel Import**, and **Exact Original Template Excel Export**.

---

## Project Structure

- `app/` — Next.js App Router pages (`/dashboard`, `/scan`, `/books`, `/books/[id]`, `/bulk-entry`, `/import`, `/export`, `/history`, `/scanner-test`, `/reports`, `/settings`, `/users`) and REST API routes (`app/api/`). Direct workstation access opens straight to `/dashboard` without a login gate.
- `components/` — Reusable UI primitives (`ui/`), layout (`AppShell.tsx`, `AuthenticatedPageShell.tsx`), scanners (`AccessionNumberInput.tsx`, `ScannerModeSelector.tsx`, `CameraScanner.tsx`, `HardwareScanner.tsx`, `ManualScanner.tsx`, `ScannerTest.tsx`), and book/Excel workflows (`BookDetailsForm.tsx`, `BookPreviewCard.tsx`, `BulkEntryPanel.tsx`, `ExcelImport.tsx`, `ExcelExport.tsx`).
- `services/` — `isbnNormalizer.ts`, `barcodeValidator.ts`, `googleBooksService.ts`, `openLibraryService.ts`, `bookLookupService.ts`, `excelImportService.ts`, `excelExportService.ts`, `offlineSyncService.ts`.
- `lib/` — Supabase SSR clients (`lib/supabase/`), auth & role helpers (`lib/auth/`), accession utilities (`lib/barcode/`), Excel constants/mappers (`lib/excel/`), validation (`lib/validation/`), and rate limiting.
- `templates/book template.xlsx` — Preserved original 24-column Excel template (`Sheet1`, `Sheet2`, `Sheet3`, blank Row 1, headers on Row 2).
- `supabase/migrations/001_initial_schema.sql` — Complete PostgreSQL schema, indexes, triggers, transactional save RPC, Row Level Security policies, and initial department/location defaults.
- `tests/` — Vitest unit & integration tests plus Playwright E2E responsive UI checks.

---

## Local Development Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Supabase Database & Auth

1. Create a free-tier project at [https://supabase.com](https://supabase.com).
2. Open the **SQL Editor** in your Supabase dashboard and run:
   - `supabase/migrations/001_initial_schema.sql`
   - `supabase/migrations/002_direct_workstation_access.sql` (if upgrading an earlier install)
   - `supabase/migrations/003_advanced_identification.sql` (adds expanded metadata sources for Internet Archive / Library of Congress / Crossref / OCR / Gemini Vision and auto-learns `barcode_mappings`)
3. Copy `.env.example` to `.env.local` and fill in your credentials:

```env
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
GOOGLE_BOOKS_API_KEY=
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.5-flash
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

> **Note**: `GOOGLE_BOOKS_API_KEY`, `GEMINI_API_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are optional and strictly server-side. Client-side book photo OCR works completely free via `tesseract.js` without `GEMINI_API_KEY`.

### 3. Run Locally

```bash
npm run dev
```

Open `http://localhost:3000` — it launches directly into the SmartLib AI Dashboard.

---

## Testing & Verification

```bash
# TypeScript check
npm run typecheck

# ESLint check
npm run lint

# Unit & integration tests (ISBN validation, barcode engine, Excel template roundtrip, API auth/RBAC)
npm test

# Production build
npm run build

# Playwright E2E responsive checks (requires Chromium browser binaries)
npx playwright test
```

---

## Vercel Deployment

1. Push the repository to GitHub/GitLab/Bitbucket.
2. Import the project in **Vercel**.
3. Configure the Environment Variables in Vercel Project Settings:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `GOOGLE_BOOKS_API_KEY` (optional)
   - `NEXT_PUBLIC_APP_URL` (`https://your-project.vercel.app`)
   - `SUPABASE_SERVICE_ROLE_KEY` (optional, server-only)
4. Deploy. HTTPS is enabled automatically by Vercel, which is required by mobile browsers for `navigator.mediaDevices.getUserMedia` camera barcode scanning.

---

## Physical Hardware & Mobile Camera Testing Notes

- **Phone Camera Scanning**: Requires HTTPS (or `localhost` during local testing). Test on real Android Chrome and iOS Safari devices via your Vercel HTTPS deployment.
- **USB & Bluetooth HID Barcode Scanners**: Configure the physical scanner in **HID Keyboard Emulation** mode with an **Enter** (Carriage Return) or **Tab** suffix matching **Settings → Hardware Scanner Suffix**. Scanners locked in RS-232 serial or proprietary vendor modes must be switched to HID mode using the manufacturer's configuration barcodes.
