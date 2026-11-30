import { NextResponse } from "next/server";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import type { LibrarySettings } from "@/types";

export async function GET() {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase, userId } = auth.ctx;

  const [libraryRowRes, userRowRes, deptsRes, locsRes] = await Promise.all([
    supabase.from("user_settings").select("*").eq("scope", "library").maybeSingle(),
    userId
      ? supabase
          .from("user_settings")
          .select("*")
          .eq("scope", "user")
          .eq("user_id", userId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from("departments").select("id, name, code, is_active").order("name"),
    supabase
      .from("library_locations")
      .select("id, name, floor_or_wing, is_active")
      .order("name"),
  ]);

  const lib = libraryRowRes.data;
  const usr = userRowRes.data;

  const merged: LibrarySettings = {
    library_name: lib?.library_name ?? "College Central Library",
    library_logo_url: lib?.library_logo_url ?? null,
    default_book_type: lib?.default_book_type ?? "Book",
    state_options: lib?.state_options ?? [
      "Available",
      "Good",
      "New",
      "Reference Only",
      "Damaged",
      "Binding",
      "Missing",
    ],
    default_state: lib?.default_state ?? "Available",
    accession_auto_increment:
      usr?.accession_auto_increment ?? lib?.accession_auto_increment ?? true,
    accession_prefix: usr?.accession_prefix ?? lib?.accession_prefix ?? "",
    preferred_scanner_mode:
      usr?.preferred_scanner_mode ?? lib?.preferred_scanner_mode ?? "hardware",
    hardware_scanner_suffix:
      usr?.hardware_scanner_suffix ?? lib?.hardware_scanner_suffix ?? "enter",
    scanner_sound_enabled:
      usr?.scanner_sound_enabled ?? lib?.scanner_sound_enabled ?? true,
    scanner_vibration_enabled:
      usr?.scanner_vibration_enabled ?? lib?.scanner_vibration_enabled ?? true,
    default_timezone: lib?.default_timezone ?? "Asia/Kolkata",
    ai_mode: lib?.ai_mode === "advanced_ai" ? "advanced_ai" : "free",
    advanced_ai_approved: Boolean(lib?.advanced_ai_approved),
    daily_paid_request_limit:
      typeof lib?.daily_paid_request_limit === "number" ? lib.daily_paid_request_limit : 50,
    session_defaults: usr?.session_defaults ?? lib?.session_defaults ?? {},
    departments: deptsRes.data ?? [],
    locations: locsRes.data ?? [],
  };

  return NextResponse.json(merged);
}

export async function PATCH(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase, userId, profile } = auth.ctx;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // Handle department or location mutations (Admin only)
  if (body.action === "add_department") {
    const forbidden = requireRole(profile, ["administrator"]);
    if (forbidden) return forbidden;
    const name = String(body.name ?? "").trim();
    const code = String(body.code ?? "").trim() || null;
    if (!name) return NextResponse.json({ error: "Department name is required." }, { status: 400 });
    const { data, error } = await supabase
      .from("departments")
      .insert({ name, code })
      .select()
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ success: true, department: data });
  }

  if (body.action === "delete_department") {
    const forbidden = requireRole(profile, ["administrator"]);
    if (forbidden) return forbidden;
    const id = String(body.id ?? "");
    const { error } = await supabase.from("departments").delete().eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ success: true });
  }

  if (body.action === "add_location") {
    const forbidden = requireRole(profile, ["administrator"]);
    if (forbidden) return forbidden;
    const name = String(body.name ?? "").trim();
    const floor = String(body.floor_or_wing ?? "").trim() || null;
    if (!name) return NextResponse.json({ error: "Location name is required." }, { status: 400 });
    const { data, error } = await supabase
      .from("library_locations")
      .insert({ name, floor_or_wing: floor })
      .select()
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ success: true, location: data });
  }

  if (body.action === "delete_location") {
    const forbidden = requireRole(profile, ["administrator"]);
    if (forbidden) return forbidden;
    const id = String(body.id ?? "");
    const { error } = await supabase.from("library_locations").delete().eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ success: true });
  }

  // Library-wide settings (Administrator only)
  const libraryFields: Record<string, unknown> = {};
  if (body.library_name !== undefined) libraryFields.library_name = String(body.library_name).trim();
  if (body.library_logo_url !== undefined) libraryFields.library_logo_url = body.library_logo_url || null;
  if (body.default_book_type !== undefined) libraryFields.default_book_type = body.default_book_type;
  if (body.state_options !== undefined) libraryFields.state_options = body.state_options;
  if (body.default_state !== undefined) libraryFields.default_state = body.default_state;
  if (body.default_timezone !== undefined) libraryFields.default_timezone = body.default_timezone;
  if (body.ai_mode === "free" || body.ai_mode === "advanced_ai") {
    libraryFields.ai_mode = body.ai_mode;
  }
  if (body.advanced_ai_approved !== undefined) {
    libraryFields.advanced_ai_approved = Boolean(body.advanced_ai_approved);
  }
  if (body.daily_paid_request_limit !== undefined) {
    const n = Number(body.daily_paid_request_limit);
    if (Number.isFinite(n) && n >= 1 && n <= 5000) {
      libraryFields.daily_paid_request_limit = Math.round(n);
    }
  }

  if (Object.keys(libraryFields).length > 0) {
    const forbidden = requireRole(profile, ["administrator"]);
    if (forbidden) return forbidden;

    const { data: existingLib } = await supabase
      .from("user_settings")
      .select("id")
      .eq("scope", "library")
      .maybeSingle();

    if (existingLib) {
      const { error } = await supabase
        .from("user_settings")
        .update(libraryFields)
        .eq("id", existingLib.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    } else {
      const { error } = await supabase
        .from("user_settings")
        .insert({ scope: "library", ...libraryFields });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    }
  }

  // Personal / workstation preferences (any active staff)
  const userFields: Record<string, unknown> = {};
  if (body.accession_auto_increment !== undefined)
    userFields.accession_auto_increment = Boolean(body.accession_auto_increment);
  if (body.accession_prefix !== undefined)
    userFields.accession_prefix = String(body.accession_prefix).trim();
  if (body.preferred_scanner_mode !== undefined)
    userFields.preferred_scanner_mode = body.preferred_scanner_mode;
  if (body.hardware_scanner_suffix !== undefined)
    userFields.hardware_scanner_suffix = body.hardware_scanner_suffix;
  if (body.scanner_sound_enabled !== undefined)
    userFields.scanner_sound_enabled = Boolean(body.scanner_sound_enabled);
  if (body.scanner_vibration_enabled !== undefined)
    userFields.scanner_vibration_enabled = Boolean(body.scanner_vibration_enabled);
  if (body.session_defaults !== undefined)
    userFields.session_defaults = body.session_defaults;

  if (Object.keys(userFields).length > 0) {
    if (userId) {
      const { data: existingUser } = await supabase
        .from("user_settings")
        .select("id")
        .eq("scope", "user")
        .eq("user_id", userId)
        .maybeSingle();

      if (existingUser) {
        const { error } = await supabase
          .from("user_settings")
          .update(userFields)
          .eq("id", existingUser.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      } else {
        const { error } = await supabase
          .from("user_settings")
          .insert({ scope: "user", user_id: userId, ...userFields });
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      }
    } else {
      const { data: existingLib } = await supabase
        .from("user_settings")
        .select("id")
        .eq("scope", "library")
        .maybeSingle();

      if (existingLib) {
        const { error } = await supabase
          .from("user_settings")
          .update(userFields)
          .eq("id", existingLib.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      } else {
        const { error } = await supabase
          .from("user_settings")
          .insert({ scope: "library", ...userFields });
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      }
    }
  }

  return NextResponse.json({ success: true });
}
