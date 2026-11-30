import { describe, expect, it } from "vitest";
import { normalizeSupabaseUrl } from "@/lib/supabase/config";

describe("normalizeSupabaseUrl", () => {
  it("converts Supabase Studio dashboard URLs to API project URLs", () => {
    expect(
      normalizeSupabaseUrl("https://supabase.com/dashboard/project/clxwglqqabntrjjtcsym")
    ).toBe("https://clxwglqqabntrjjtcsym.supabase.co");
    expect(
      normalizeSupabaseUrl(
        "https://supabase.com/dashboard/project/clxwglqqabntrjjtcsym/settings/api"
      )
    ).toBe("https://clxwglqqabntrjjtcsym.supabase.co");
  });

  it("preserves valid Supabase API URLs and trims trailing slashes", () => {
    expect(normalizeSupabaseUrl("https://clxwglqqabntrjjtcsym.supabase.co/")).toBe(
      "https://clxwglqqabntrjjtcsym.supabase.co"
    );
  });
});
