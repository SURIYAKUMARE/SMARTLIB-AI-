import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { validateAccessionNumber } from "@/lib/barcode/accession";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const raw = searchParams.get("accession") ?? "";
  const validation = validateAccessionNumber(raw);

  if (!validation.valid) {
    return NextResponse.json(
      {
        valid: false,
        available: false,
        accessionNumber: validation.value,
        error: validation.error,
        existingCopy: null,
      },
      { status: 400 }
    );
  }

  const { supabase } = auth.ctx;
  const { data: existing, error } = await supabase
    .from("book_copies")
    .select(
      "id, accession_number, department, location, book_type, verification_status, date_of_entry, state, book:books(id, title, subtitle, authors, isbn_13, publisher_name, publisher_year, cover_url)"
    )
    .eq("accession_number", validation.value)
    .maybeSingle();

  if (error) {
    const cleanMsg = /<!doctype|<html/i.test(error.message)
      ? "Received HTML instead of JSON from Supabase. Check that NEXT_PUBLIC_SUPABASE_URL is set to https://<project-ref>.supabase.co."
      : error.message;
    return NextResponse.json(
      { error: `Failed to verify Accession Number: ${cleanMsg}` },
      { status: 500 }
    );
  }

  return NextResponse.json({
    valid: true,
    available: !existing,
    accessionNumber: validation.value,
    existingCopy: existing ?? null,
  });
}
