import { expect, test } from "@playwright/test";

test.describe("SmartLib AI UI & Responsive Verification", () => {
  test("health endpoint reports status ok", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.app).toBe("SmartLib AI");
  });

  test("login page renders cleanly on desktop and mobile without horizontal overflow", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "SmartLib AI" })).toBeVisible();
    await expect(page.getByLabel("Staff Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
    expect(pageErrors).toEqual([]);
  });

  test("scan workflow locks barcode scanner until Accession Number is valid, preserves Accession across mode switches, and populates 24-field form", async ({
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

    await page.route("**/api/books/lookup*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          found: true,
          barcode: "9780134685991",
          detectedFormat: "ISBN-13",
          isIsbn: true,
          isbn13: "9780134685991",
          isbn10: "0134685997",
          source: "google_books",
          matchedBookId: null,
          existingCopiesCount: 0,
          warnings: [],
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
        }),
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

    // Enter zero-padded Accession Number -> scanner unlocks
    await accInput.fill("000125");
    await expect(hwInput).toBeEnabled({ timeout: 5000 });

    // Switch modes without losing Accession Number
    await page.getByRole("button", { name: /Manual Entry/i }).click();
    await expect(accInput).toHaveValue("000125");

    const manualInput = page.getByLabel("Manual ISBN or Barcode");
    await manualInput.fill("9780134685991");
    await page.getByRole("button", { name: /Fetch Book Details/i }).click();

    // Verify book preview & 24-field form populated
    await expect(page.getByRole("heading", { name: "Effective Java" })).toBeVisible();
    await expect(page.getByLabel(/#1\s*Accession Number/i)).toHaveValue("000125");
    await expect(page.getByLabel(/#13\s*ISBN 13/i)).toHaveValue("9780134685991");
    await expect(page.getByRole("button", { name: /Save and Scan Next/i })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
  });

  test("scanner-test, bulk-entry, import, export, and settings pages render responsively with zero runtime crashes", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    for (const route of ["/scanner-test", "/bulk-entry", "/import", "/export", "/settings"]) {
      await page.goto(route);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflow).toBe(false);
    }

    expect(pageErrors).toEqual([]);
  });
});
