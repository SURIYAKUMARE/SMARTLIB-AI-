import { expect, test } from "@playwright/test";

test.describe("SmartLib AI UI & Responsive Verification", () => {
  test("health endpoint reports status ok", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.app).toBe("SmartLib AI");
  });

  test("root and /login redirect directly to dashboard without a login gate on desktop and mobile", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByRole("heading", { name: /Library Digitization Overview/i })
    ).toBeVisible();

    await page.goto("/login");
    await expect(page).toHaveURL(/\/dashboard$/);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
    expect(pageErrors).toEqual([]);
  });

  test("scan workflow locks barcode scanner until Accession Number is valid, preserves Accession across mode switches, and populates 24-field form", async ({
    page,
  }) => {
    await page.route("**/api/settings*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          library_name: "College Central Library",
          library_logo_url: null,
          default_book_type: "Book",
          state_options: ["Available", "Good", "New", "Reference Only"],
          default_state: "Available",
          accession_auto_increment: true,
          accession_prefix: "",
          preferred_scanner_mode: "hardware",
          hardware_scanner_suffix: "enter",
          scanner_sound_enabled: true,
          scanner_vibration_enabled: true,
          default_timezone: "Asia/Kolkata",
          ai_mode: "free",
          advanced_ai_approved: false,
          daily_paid_request_limit: 50,
          session_defaults: {},
          departments: [],
          locations: [],
        }),
      });
    });

    await page.route("**/api/accession/check*", async (route) => {
      const url = new URL(route.request().url());
      const accession = url.searchParams.get("accession") ?? "";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          valid: true,
          available: true,
          accessionNumber: accession,
          existingCopy: null,
        }),
      });
    });

    const mockBookPayload = {
      found: true,
      lookupStatus: "found",
      barcode: "9780134685991",
      rawBarcode: "9780134685991",
      detectedFormat: "ISBN-13",
      isIsbn: true,
      checksumValid: true,
      isbn13: "9780134685991",
      isbn10: "0134685997",
      source: "google_books",
      matchedBookId: null,
      existingCopiesCount: 0,
      missingFields: [],
      warnings: [],
      providerStatuses: [{ provider: "google_books", label: "Google Books", status: "found" }],
      stages: [
        { key: "local_db", label: "Local Database", activeLabel: "Searching", state: "not_found" },
        { key: "google_books", label: "Google Books", activeLabel: "Searching", state: "found" },
        { key: "open_library", label: "Open Library", activeLabel: "Searching", state: "skipped" },
        { key: "ready", label: "Book Details Ready", activeLabel: "Ready", state: "found" },
      ],
      metadata: {
        isbn_13: "9780134685991",
        isbn_10: "0134685997",
        title: "Effective Java",
        subtitle: "Third Edition",
        authors: ["Joshua Bloch"],
        page_count: 412,
        edition: "3rd",
        volume: null,
        publisher_name: "Addison-Wesley Professional",
        publisher_year: "2018",
        publisher_place: "Boston",
        subjects: ["Computer Science"],
        keywords: ["Java"],
        description: null,
        language: "en",
        cover_url: null,
        metadata_source: "google_books",
        field_sources: { title: "google_books", authors: "google_books" },
        conflicts: [],
      },
    };

    await page.route("**/api/books/lookup*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockBookPayload),
      });
    });

    await page.route("**/api/books/discover*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockBookPayload),
      });
    });

    await page.goto("/scan");
    await expect(
      page.getByRole("heading", { name: /Scan & Register Book/i })
    ).toBeVisible();

    const accInput = page.getByLabel("Accession Number");
    const hwInput = page.getByLabel("Hardware Barcode Scanner Input");
    await expect(accInput).toBeVisible();
    await expect(hwInput).toBeDisabled();

    await accInput.fill("000125");
    await expect(hwInput).toBeEnabled({ timeout: 5000 });

    // Dual Camera Mode Toggle check (LEFT Barcode Scan default -> RIGHT AI Book Scan -> Back)
    await page.getByRole("button", { name: /Phone Camera/i }).click();
    const barcodeRadio = page.getByRole("radio", { name: /Barcode Scan/i });
    const aiBookRadio = page.getByRole("radio", { name: /AI Book Scan/i });
    await expect(barcodeRadio).toHaveAttribute("aria-checked", "true");
    await expect(aiBookRadio).toHaveAttribute("aria-checked", "false");
    await expect(page.getByRole("button", { name: /Start Camera/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Upload Barcode Image/i })).toBeVisible();

    await aiBookRadio.click();
    await expect(aiBookRadio).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: /Capture Front Cover/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Upload Front Cover/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Capture Back Cover/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Upload Back Cover/i })).toBeVisible();
    await expect(accInput).toHaveValue("000125");

    await barcodeRadio.click();
    await expect(barcodeRadio).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: /Start Camera/i })).toBeVisible();

    await page.getByRole("button", { name: /Manual Entry/i }).click();
    await expect(accInput).toHaveValue("000125");

    const manualInput = page.getByLabel("Manual ISBN or Barcode");
    await manualInput.fill("9780134685991");
    await page.getByRole("button", { name: /Fetch Book Details/i }).click();

    await expect(page.getByRole("heading", { name: "Effective Java" })).toBeVisible();
    await expect(page.getByText("Data Completion Dashboard (24 Excel Fields)")).toBeVisible();
    await expect(page.getByRole("button", { name: /Find Missing Details/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Deep AI Research/i })).toBeVisible();
    await expect(page.getByLabel(/#1\s*Accession Number/i)).toHaveValue("000125");
    await expect(page.getByLabel(/#13\s*ISBN 13/i)).toHaveValue("9780134685991");
    await expect(page.getByRole("button", { name: /Save and Scan Next/i }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Save and Scan Next/i }).last()).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
  });

  test("scanner-test, bulk-entry, import, export, and settings pages render responsively with zero runtime crashes", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.route("**/api/providers/status*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ policy: { mode: "free", advancedAiApproved: false }, providers: [] }),
      });
    });
    await page.route("**/api/settings*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          library_name: "College Central Library",
          library_logo_url: null,
          default_book_type: "Book",
          state_options: ["Available", "Good", "New", "Reference Only"],
          default_state: "Available",
          accession_auto_increment: true,
          accession_prefix: "",
          preferred_scanner_mode: "hardware",
          hardware_scanner_suffix: "enter",
          scanner_sound_enabled: true,
          scanner_vibration_enabled: true,
          default_timezone: "Asia/Kolkata",
          ai_mode: "free",
          advanced_ai_approved: false,
          daily_paid_request_limit: 50,
          session_defaults: {},
          departments: [],
          locations: [],
        }),
      });
    });

    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    for (const route of ["/scanner-test", "/bulk-entry", "/import", "/export", "/settings"]) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      if (route === "/bulk-entry") {
        await expect(
          page.getByText(/Background Research & Pending Verification Queue/i)
        ).toBeVisible({ timeout: 15000 });
        await expect(page.getByRole("button", { name: /Export Session Batch/i })).toBeVisible();
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflow).toBe(false);
    }

    expect(pageErrors).toEqual([]);
  });

  test("displays structured fallback UI (Retry Search, Search by Title, Scan Book Photos, Upload Book Images, Enter Details Manually) while preserving Accession Number", async ({
    page,
  }) => {
    await page.route("**/api/accession/check*", async (route) => {
      const url = new URL(route.request().url());
      const accession = url.searchParams.get("accession") ?? "";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          valid: true,
          available: true,
          accessionNumber: accession,
          existingCopy: null,
        }),
      });
    });

    const fallbackPayload = {
      found: false,
      lookupStatus: "invalid_checksum",
      barcode: "9780134685990",
      rawBarcode: "9780134685990",
      detectedFormat: "ISBN-13",
      isIsbn: true,
      checksumValid: false,
      isbn13: null,
      isbn10: null,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      requiresPhotoFallback: true,
      warnings: [
        "Checksum mismatch detected on printed barcode.",
        "We could not identify this book using its barcode. Capture the book covers to continue AI research.",
      ],
      providerStatuses: [],
      stages: [
        { key: "local_db", label: "Local Database", activeLabel: "Searching", state: "not_found" },
        { key: "google_books", label: "Google Books", activeLabel: "Searching", state: "skipped" },
        { key: "book_photo_scanner", label: "Book Photo Scanner", activeLabel: "Waiting for images", state: "searching" },
      ],
      missingFields: ["Title", "Authors"],
      metadata: null,
    };

    await page.route("**/api/books/lookup*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(fallbackPayload),
      });
    });

    await page.route("**/api/books/discover*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(fallbackPayload),
      });
    });

    await page.goto("/scan");
    const accInput = page.getByLabel("Accession Number");
    await accInput.fill("000999");

    await page.getByRole("button", { name: /Manual Entry/i }).click();
    await page.getByLabel("Manual ISBN or Barcode").fill("9780134685990");
    await page.getByRole("button", { name: /Fetch Book Details/i }).click();

    await expect(page.getByText("Invalid ISBN Checksum")).toBeVisible();
    await expect(
      page.getByText("Intelligent Multi-Source Discovery Progress")
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Retry Search/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Search by Title/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Scan Book Photos/i }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Upload Book Images/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Enter Details Manually/i })).toBeVisible();

    // Preserved Accession Number and verbatim raw barcode in 24-field form
    await expect(page.getByLabel(/#1\s*Accession Number/i)).toHaveValue("000999");
    await expect(page.getByLabel(/#13\s*ISBN 13/i)).toHaveValue("9780134685990");

    // Automatic fallback switches Dual Mode Toggle RIGHT -> AI Book Scan without horizontal overflow
    await expect(page.getByRole("radio", { name: /AI Book Scan/i })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect(
      page.getByRole("heading", { name: /AI Book Photo Scanner/i })
    ).toBeVisible();
    await expect(page.getByLabel("OCR Book Language")).toBeVisible();
    await expect(page.getByText("Front Cover", { exact: true })).toBeVisible();
    await expect(page.getByText("Back Cover", { exact: true })).toBeVisible();
    await expect(
      page.getByLabel("Additional page type").locator('option[value="table_of_contents"]')
    ).toHaveText(/Table of Contents/i);
    await expect(page.getByRole("button", { name: /^Camera$/i }).first()).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
  });

  test("searches by Title & Author under Manual Entry and auto-fills all 24 Excel fields using AI", async ({
    page,
  }) => {
    await page.route("**/api/accession/check*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          valid: true,
          available: true,
          accessionNumber: "000777",
          existingCopy: null,
        }),
      });
    });

    let capturedSearchBody: Record<string, unknown> | null = null;
    await page.route("**/api/books/search*", async (route) => {
      capturedSearchBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          queriesExecuted: ['"Effective Java" "Joshua Bloch"'],
          providerStatuses: [
            { provider: "google_books", label: "Google Books", status: "found" },
            { provider: "open_library", label: "Open Library", status: "found" },
            { provider: "gemini_research", label: "Gemini AI Research", status: "found" },
          ],
          candidates: [
            {
              verdict: "exact_edition_match",
              matchReasons: ["Strong title match", "Author name aligns"],
              mismatchReasons: [],
              metadata: {
                isbn_13: "9780134685991",
                isbn_10: "0134685997",
                title: "Effective Java",
                subtitle: "Third Edition",
                authors: ["Joshua Bloch"],
                page_count: 416,
                edition: "3rd Edition",
                volume: null,
                publisher_name: "Addison-Wesley",
                publisher_year: "2018",
                publisher_place: "Boston",
                subjects: ["Programming Languages"],
                keywords: ["Java", "Software Engineering"],
                description: null,
                language: "en",
                cover_url: null,
                metadata_source: "gemini_research",
                field_sources: { title: "gemini_research", page_count: "open_library" },
                conflicts: [],
              },
            },
          ],
          mergedMetadata: {
            isbn_13: "9780134685991",
            isbn_10: "0134685997",
            title: "Effective Java",
            subtitle: "Third Edition",
            authors: ["Joshua Bloch"],
            page_count: 416,
            edition: "3rd Edition",
            volume: null,
            publisher_name: "Addison-Wesley",
            publisher_year: "2018",
            publisher_place: "Boston",
            subjects: ["Programming Languages"],
            keywords: ["Java", "Software Engineering"],
            description: null,
            language: "en",
            cover_url: null,
            metadata_source: "gemini_research",
            field_sources: {
              title: "gemini_research",
              authors: "google_books",
              page_count: "open_library",
            },
            conflicts: [],
          },
          fieldProvenance: {},
          sourceReferences: [],
          warnings: [],
        }),
      });
    });

    await page.goto("/scan");
    await page.getByLabel("Accession Number").fill("000777");
    await page.getByRole("button", { name: /Manual Entry/i }).click();

    await expect(page.getByLabel("Book Title")).toBeEnabled({ timeout: 5000 });
    await page.getByLabel("Book Title").fill("Effective Java");
    await page.getByLabel("Author Name").fill("Joshua Bloch");
    await page.getByRole("button", { name: /Search & AI Fill Details/i }).click();

    await expect.poll(() => capturedSearchBody?.mode).toBe("title_author_ai");
    expect(capturedSearchBody?.title).toBe("Effective Java");
    expect(capturedSearchBody?.author).toBe("Joshua Bloch");

    await expect(page.getByLabel(/#1\s*Accession Number/i)).toHaveValue("000777");
    await expect(page.getByLabel(/#2\s*Title/i)).toHaveValue("Effective Java");
    await expect(page.getByLabel(/#3\s*Sub-Title/i)).toHaveValue("Third Edition");
    await expect(page.getByLabel(/#4\s*Author 1/i)).toHaveValue("Joshua Bloch");
    await expect(page.getByLabel(/#8\s*Page/i)).toHaveValue("416");
    await expect(page.getByLabel(/#10\s*Edition/i)).toHaveValue("3rd Edition");
    await expect(page.getByLabel(/#13\s*ISBN 13/i)).toHaveValue("9780134685991");
    await expect(page.getByLabel(/#14\s*Publisher Name/i)).toHaveValue("Addison-Wesley");
    await expect(page.getByLabel(/#15\s*Publisher Year/i)).toHaveValue("2018");
    await expect(page.getByLabel(/#16\s*Publisher Place/i)).toHaveValue("Boston");
    await expect(page.getByLabel(/#17\s*Subject Name/i)).toHaveValue("Programming Languages");
  });

  test("All Books catalogue supports Clear Filters, Clear Selection, Delete Selected, and Clear & Delete All", async ({
    page,
  }) => {
    let catalogRows = [
      {
        id: "copy-e2e-1",
        book_id: "book-e2e-1",
        accession_number: "000111",
        department: "CSE",
        location: "Main Stack",
        book_type: "Book",
        date_of_entry: "2026-12-01",
        verification_status: "verified",
        excelEntry: {
          accessionNumber: "000111",
          title: "Effective Java",
          subTitle: "",
          author1: "Joshua Bloch",
          auth2: "",
          auth3: "",
          callNumber: "",
          page: "416",
          price: "",
          edition: "3rd",
          volume: "",
          dateOfEntry: "2026-12-01",
          isbn13: "9780134685991",
          publisherName: "Addison-Wesley",
          publisherYear: "2018",
          publisherPlace: "Boston",
          subjectName: "Computer Science",
          keyword: "Java",
          department: "CSE",
          location: "Main Stack",
          bookType: "Book",
          billNumber: "",
          billDate: "",
          state: "Available",
        },
      },
      {
        id: "copy-e2e-2",
        book_id: "book-e2e-2",
        accession_number: "000112",
        department: "CSE",
        location: "Main Stack",
        book_type: "Book",
        date_of_entry: "2026-12-01",
        verification_status: "verified",
        excelEntry: {
          accessionNumber: "000112",
          title: "Clean Code",
          subTitle: "",
          author1: "Robert C. Martin",
          auth2: "",
          auth3: "",
          callNumber: "",
          page: "464",
          price: "",
          edition: "1st",
          volume: "",
          dateOfEntry: "2026-12-01",
          isbn13: "9780132350884",
          publisherName: "Prentice Hall",
          publisherYear: "2008",
          publisherPlace: "",
          subjectName: "Software Engineering",
          keyword: "Clean Code",
          department: "CSE",
          location: "Main Stack",
          bookType: "Book",
          billNumber: "",
          billDate: "",
          state: "Available",
        },
      },
    ];

    const deletePayloads: Array<Record<string, unknown>> = [];
    await page.route("**/api/books**", async (route) => {
      const req = route.request();
      if (req.method() === "DELETE") {
        const body = req.postDataJSON() as Record<string, unknown>;
        deletePayloads.push(body);
        if (body.action === "delete_selected") {
          const ids = new Set((body.ids as string[]) ?? []);
          catalogRows = catalogRows.filter((r) => !ids.has(r.id));
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ success: true, deletedCount: ids.size }),
          });
          return;
        }
        if (body.action === "delete_all") {
          const cnt = catalogRows.length;
          catalogRows = [];
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ success: true, deletedCount: cnt }),
          });
          return;
        }
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: catalogRows,
          total: catalogRows.length,
          page: 1,
          pageSize: 25,
          totalPages: catalogRows.length > 0 ? 1 : 0,
        }),
      });
    });

    await page.goto("/books");
    await expect(page.getByText("Effective Java")).toBeVisible();
    await expect(page.getByText("Clean Code")).toBeVisible();

    // Clear Filters convenience control
    const searchInput = page.getByPlaceholder(/Search by Accession/i);
    await searchInput.fill("Java");
    await expect(page.getByRole("button", { name: /Clear Filters/i })).toBeVisible();
    await page.getByRole("button", { name: /Clear Filters/i }).click();
    await expect(searchInput).toHaveValue("");

    // Select 1 book -> Delete Selected
    await page.getByLabel("Select Accession 000111").click();
    await expect(page.getByRole("button", { name: /Clear Selection \(1\)/i })).toBeVisible();
    await page.getByRole("button", { name: /Delete Selected \(1\)/i }).click();
    await page.getByRole("button", { name: /Confirm Delete Selected \(1\)/i }).click();

    await expect.poll(() => deletePayloads.length).toBeGreaterThanOrEqual(1);
    expect(deletePayloads[0]).toEqual({
      action: "delete_selected",
      ids: ["copy-e2e-1"],
    });
    await expect(page.getByText("Clean Code")).toBeVisible();

    // Clear & Delete All
    await page.getByRole("button", { name: /Clear & Delete All/i }).click();
    await page.getByLabel("Type DELETE ALL to confirm").fill("DELETE ALL");
    await page.getByRole("button", { name: /^Delete All Books$/i }).click();

    await expect.poll(() => deletePayloads.length).toBeGreaterThanOrEqual(2);
    expect(deletePayloads[1]).toMatchObject({
      action: "delete_all",
      confirmText: "DELETE ALL",
    });
    await expect(page.getByText("No book records matched")).toBeVisible();
  });

  test("Scan History supports Clear Filters, single delete, Delete Selected, and Clear & Delete All", async ({
    page,
  }) => {
    let scanRows = [
      {
        id: "scan-e2e-1",
        accession_number: "000301",
        raw_barcode: "9780134685991",
        normalized_isbn_13: "9780134685991",
        book_title: "Effective Java",
        scanner_mode: "hardware",
        metadata_source: "google_books",
        scan_result: "saved",
        staff_name: "Admin",
        scanned_at: "2026-12-01T10:00:00Z",
      },
      {
        id: "scan-e2e-2",
        accession_number: "000302",
        raw_barcode: "9780132350884",
        normalized_isbn_13: "9780132350884",
        book_title: "Clean Code",
        scanner_mode: "manual",
        metadata_source: "open_library",
        scan_result: "matched",
        staff_name: "Admin",
        scanned_at: "2026-12-01T10:05:00Z",
      },
    ];

    const deletePayloads: Array<Record<string, unknown>> = [];
    await page.route("**/api/scans**", async (route) => {
      const req = route.request();
      const url = req.url();
      if (req.method() === "DELETE") {
        if (url.match(/\/api\/scans\/[^?]+$/)) {
          const id = url.split("/api/scans/")[1];
          deletePayloads.push({ action: "delete_single", id });
          scanRows = scanRows.filter((s) => s.id !== id);
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ success: true, deletedId: id }),
          });
          return;
        }
        const body = req.postDataJSON() as Record<string, unknown>;
        deletePayloads.push(body);
        if (body.action === "delete_selected") {
          const ids = new Set((body.ids as string[]) ?? []);
          scanRows = scanRows.filter((s) => !ids.has(s.id));
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ success: true, deletedCount: ids.size }),
          });
          return;
        }
        if (body.action === "delete_all") {
          const cnt = scanRows.length;
          scanRows = [];
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ success: true, deletedCount: cnt }),
          });
          return;
        }
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: scanRows,
          total: scanRows.length,
          page: 1,
          pageSize: 30,
          totalPages: scanRows.length > 0 ? 1 : 0,
        }),
      });
    });

    await page.goto("/history");
    await expect(page.getByText("Effective Java")).toBeVisible();
    await expect(page.getByText("Clean Code")).toBeVisible();

    // Clear Filters
    const searchBox = page.getByPlaceholder(/Search Accession #, Barcode/i);
    await searchBox.fill("Java");
    await expect(page.getByRole("button", { name: /Clear Filters/i })).toBeVisible();
    await page.getByRole("button", { name: /Clear Filters/i }).click();
    await expect(searchBox).toHaveValue("");

    // Select 1 scan row -> Delete Selected
    await page.getByLabel("Select scan 000301").click();
    await page.getByRole("button", { name: /Delete Selected \(1\)/i }).click();
    await page.getByRole("button", { name: /Confirm Delete Selected \(1\)/i }).click();

    await expect.poll(() => deletePayloads.length).toBeGreaterThanOrEqual(1);
    expect(deletePayloads[0]).toEqual({
      action: "delete_selected",
      ids: ["scan-e2e-1"],
    });
    await expect(page.getByText("Clean Code")).toBeVisible();

    // Clear & Delete All
    await page.getByRole("button", { name: /Clear & Delete All/i }).click();
    await page.getByLabel("Type DELETE ALL scan history").fill("DELETE ALL");
    await page.getByRole("button", { name: /^Delete All Scan History$/i }).click();

    await expect.poll(() => deletePayloads.length).toBeGreaterThanOrEqual(2);
    expect(deletePayloads[1]).toEqual({
      action: "delete_all",
      confirmText: "DELETE ALL",
    });
    await expect(page.getByText("No scan events recorded")).toBeVisible();
  });

  test("Admin Metadata Audit workflow: inspects flagged anomalies, previews side-by-side proposal, and requires explicit approval before applying", async ({
    page,
  }) => {
    let appliedCount = 0;

    await page.route("**/api/admin/metadata-audit**", async (route) => {
      const req = route.request();
      if (req.method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            totalScanned: 2,
            flaggedCount: appliedCount > 0 ? 0 : 1,
            highSeverityCount: appliedCount > 0 ? 0 : 1,
            outdatedCount: appliedCount > 0 ? 0 : 1,
            records:
              appliedCount > 0
                ? []
                : [
                    {
                      copyId: "audit-copy-1",
                      bookId: "audit-book-1",
                      accessionNumber: "000909",
                      rawScannedBarcode: "9780134685991",
                      verificationStatus: "pending_verification",
                      metadataSource: "ocr",
                      extractionVersion: "legacy-v1",
                      issues: [
                        {
                          code: "author_as_title",
                          severity: "high",
                          field: "title",
                          message:
                            'Title ("Joshua Bloch") is identical to Author ("Joshua Bloch").',
                        },
                      ],
                      extraAuthors: [],
                      currentEntry: {
                        accessionNumber: "000909",
                        title: "Joshua Bloch",
                        subTitle: "",
                        author1: "Joshua Bloch",
                        auth2: "",
                        auth3: "",
                        callNumber: "005.133 BLO",
                        page: "416",
                        price: "650.00",
                        edition: "3rd Edition",
                        volume: "",
                        dateOfEntry: "2026-10-01",
                        isbn13: "9780134685991",
                        publisherName: "Addison-Wesley",
                        publisherYear: "2018",
                        publisherPlace: "Boston",
                        subjectName: "Java",
                        keyword: "Java",
                        department: "CSE",
                        location: "Main",
                        bookType: "Book",
                        billNumber: "INV-909",
                        billDate: "2026-09-28",
                        state: "Good",
                      },
                    },
                  ],
          }),
        });
        return;
      }

      const body = req.postDataJSON() as Record<string, unknown>;
      if (body.action === "reanalyze") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            proposal: {
              copyId: "audit-copy-1",
              bookId: "audit-book-1",
              accessionNumber: "000909",
              canAutoApply: false,
              warnings: [],
              sourceReferences: [
                {
                  provider: "library_of_congress",
                  label: "Library of Congress",
                  url: "https://loc.gov/item/9780134685991",
                  retrievedAt: "2026-12-01T00:00:00Z",
                },
              ],
              changedFields: [
                {
                  field: "title",
                  label: "Title",
                  oldValue: "Joshua Bloch",
                  proposedValue: "Effective Java",
                  evidence: "Verified via Library of Congress ISBN 9780134685991",
                  sourceUrl: "https://loc.gov/item/9780134685991",
                },
              ],
              currentEntry: {
                accessionNumber: "000909",
                title: "Joshua Bloch",
                subTitle: "",
                author1: "Joshua Bloch",
                auth2: "",
                auth3: "",
                callNumber: "005.133 BLO",
                page: "416",
                price: "650.00",
                edition: "3rd Edition",
                volume: "",
                dateOfEntry: "2026-10-01",
                isbn13: "9780134685991",
                publisherName: "Addison-Wesley",
                publisherYear: "2018",
                publisherPlace: "Boston",
                subjectName: "Java",
                keyword: "Java",
                department: "CSE",
                location: "Main",
                bookType: "Book",
                billNumber: "INV-909",
                billDate: "2026-09-28",
                state: "Good",
              },
              proposedEntry: {
                accessionNumber: "000909",
                title: "Effective Java",
                subTitle: "",
                author1: "Joshua Bloch",
                auth2: "",
                auth3: "",
                callNumber: "005.133 BLO",
                page: "416",
                price: "650.00",
                edition: "3rd Edition",
                volume: "",
                dateOfEntry: "2026-10-01",
                isbn13: "9780134685991",
                publisherName: "Addison-Wesley",
                publisherYear: "2018",
                publisherPlace: "Boston",
                subjectName: "Java",
                keyword: "Java",
                department: "CSE",
                location: "Main",
                bookType: "Book",
                billNumber: "INV-909",
                billDate: "2026-09-28",
                state: "Good",
              },
            },
          }),
        });
        return;
      }

      if (body.action === "apply") {
        appliedCount++;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true }),
        });
      }
    });

    await page.goto("/audit");
    await expect(page.getByText(/Metadata Audit & Cleanup/i)).toBeVisible();
    await expect(page.getByText("000909")).toBeVisible();
    await expect(page.getByText("Author in Title")).toBeVisible();

    await page.getByRole("button", { name: /Re-Analyze & Review/i }).click();
    await expect(
      page.getByText(/Side-by-Side Correction Review — Accession #000909/i)
    ).toBeVisible();
    await expect(page.getByText("Effective Java")).toBeVisible();

    await page.getByRole("button", { name: /Approve & Save Correction/i }).click();
    await expect.poll(() => appliedCount).toBe(1);
    await expect(page.getByText(/No matching anomalies detected/i)).toBeVisible();
  });
});
