import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Profile, UserRole } from "@/types";

export interface AuthenticatedContext {
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
  userId: string;
  email: string;
  profile: Profile;
}

export async function getAuthenticatedContext(): Promise<
  | { ok: true; ctx: AuthenticatedContext }
  | { ok: false; response: NextResponse; status: number }
> {
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      status: 503,
      response: NextResponse.json(
        {
          error: "Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.",
          code: "SUPABASE_NOT_CONFIGURED",
        },
        { status: 503 }
      ),
    };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      ok: false,
      status: 503,
      response: NextResponse.json(
        { error: "Database client unavailable", code: "SUPABASE_UNAVAILABLE" },
        { status: 503 }
      ),
    };
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      ok: false,
      status: 401,
      response: NextResponse.json(
        { error: "Authentication required. Please sign in.", code: "UNAUTHORIZED" },
        { status: 401 }
      ),
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (profileError || !profile) {
    return {
      ok: false,
      status: 403,
      response: NextResponse.json(
        {
          error: "Library staff profile not found. Contact an administrator.",
          code: "PROFILE_MISSING",
        },
        { status: 403 }
      ),
    };
  }

  if (!profile.is_active) {
    return {
      ok: false,
      status: 403,
      response: NextResponse.json(
        {
          error: "Your staff account has been deactivated. Contact an administrator.",
          code: "ACCOUNT_INACTIVE",
        },
        { status: 403 }
      ),
    };
  }

  return {
    ok: true,
    ctx: {
      supabase,
      userId: user.id,
      email: user.email ?? profile.email,
      profile: profile as Profile,
    },
  };
}

export function requireRole(
  profile: Profile,
  allowedRoles: UserRole[]
): NextResponse | null {
  if (!allowedRoles.includes(profile.role)) {
    return NextResponse.json(
      {
        error: "Forbidden: you do not have permission for this action.",
        code: "FORBIDDEN",
      },
      { status: 403 }
    );
  }
  return null;
}

export async function getOptionalServerSession(): Promise<{
  configured: boolean;
  user: AuthenticatedContext["profile"] | null;
}> {
  if (!isSupabaseConfigured()) {
    return { configured: false, user: null };
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { configured: false, user: null };

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { configured: true, user: null };

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (!profile || !profile.is_active) {
    return { configured: true, user: null };
  }

  return { configured: true, user: profile as Profile };
}
