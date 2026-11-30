import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import { getSupabaseEnv } from "@/lib/supabase/config";

export async function GET() {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  const { data, error } = await auth.ctx.supabase
    .from("profiles")
    .select("*")
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    users: data ?? [],
    canInviteUsers: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
  });
}

export async function PATCH(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  let body: { id?: string; role?: "administrator" | "librarian"; is_active?: boolean; full_name?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!body.id) {
    return NextResponse.json({ error: "User ID is required." }, { status: 400 });
  }

  if (body.id === auth.ctx.userId && body.is_active === false) {
    return NextResponse.json(
      { error: "You cannot deactivate your own administrator account." },
      { status: 400 }
    );
  }

  const updateData: Record<string, unknown> = {};
  if (body.role === "administrator" || body.role === "librarian") updateData.role = body.role;
  if (typeof body.is_active === "boolean") updateData.is_active = body.is_active;
  if (typeof body.full_name === "string" && body.full_name.trim()) {
    updateData.full_name = body.full_name.trim();
  }

  const { data, error } = await auth.ctx.supabase
    .from("profiles")
    .update(updateData)
    .eq("id", body.id)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  await auth.ctx.supabase.from("audit_logs").insert({
    actor_id: auth.ctx.userId,
    action: "update_staff_profile",
    entity_type: "profile",
    entity_id: body.id,
    details: updateData,
  });

  return NextResponse.json({ success: true, user: data });
}

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceRoleKey) {
    return NextResponse.json(
      {
        error:
          "Server-side SUPABASE_SERVICE_ROLE_KEY is not configured. Create staff accounts from the Supabase Auth Dashboard or add SUPABASE_SERVICE_ROLE_KEY on the server.",
        code: "SERVICE_ROLE_NOT_CONFIGURED",
      },
      { status: 501 }
    );
  }

  let body: { email?: string; password?: string; full_name?: string; role?: "administrator" | "librarian" };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const email = body.email?.trim();
  const password = body.password?.trim();
  const fullName = body.full_name?.trim() || "";
  const role = body.role === "administrator" ? "administrator" : "librarian";

  if (!email || !password || password.length < 8) {
    return NextResponse.json(
      { error: "Valid email and password (minimum 8 characters) are required." },
      { status: 400 }
    );
  }

  const { url } = getSupabaseEnv();
  const adminClient = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName, role },
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  await auth.ctx.supabase.from("audit_logs").insert({
    actor_id: auth.ctx.userId,
    action: "create_staff_user",
    entity_type: "profile",
    entity_id: data.user?.id ?? null,
    details: { email, role, fullName },
  });

  return NextResponse.json({ success: true, userId: data.user?.id }, { status: 201 });
}
