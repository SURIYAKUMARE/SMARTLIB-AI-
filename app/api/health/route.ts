import { NextResponse } from "next/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export async function GET() {
  return NextResponse.json({
    status: "ok",
    app: "SmartLib AI",
    supabaseConfigured: isSupabaseConfigured(),
    googleBooksKeyConfigured: Boolean(process.env.GOOGLE_BOOKS_API_KEY?.trim()),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    timestamp: new Date().toISOString(),
  });
}
