import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { lookupBookByBarcode, searchBooksByText } from "@/services/bookLookupService";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit(`lookup:${auth.ctx.userId ?? "workstation"}`, 90, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many lookup requests. Please wait a moment and try again." },
      { status: 429 }
    );
  }

  const { searchParams } = new URL(request.url);
  const barcode = searchParams.get("barcode")?.trim();
  const format = searchParams.get("format")?.trim() || null;
  const query = searchParams.get("q")?.trim();
  const edition = searchParams.get("edition")?.trim() || undefined;
  const publisher = searchParams.get("publisher")?.trim() || undefined;
  const searchType = (searchParams.get("type")?.trim() || "general") as
    | "title"
    | "author"
    | "publisher"
    | "isbn"
    | "edition"
    | "general";

  if (barcode) {
    const result = await lookupBookByBarcode(barcode, {
      hintedFormat: format,
      supabase: auth.ctx.supabase,
    });
    return NextResponse.json(result, {
      status: result.lookupStatus ? 200 : result.error ? 400 : 200,
    });
  }

  if (query) {
    const searchResult = await searchBooksByText(query, searchType, auth.ctx.supabase, {
      edition,
      publisher,
    });
    return NextResponse.json(searchResult);
  }

  return NextResponse.json(
    { error: "Provide either `barcode` or `q` search query parameter." },
    { status: 400 }
  );
}
