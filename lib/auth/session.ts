import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSupabaseEnv, isSupabaseConfigured } from "@/lib/supabase/config";
import type { Profile, UserRole } from "@/types";

export interface AuthenticatedContext {
  supabase: SupabaseClient;
  userId: string | null;
  email: string;
  profile: Profile;
}

const DEFAULT_WORKSTATION_PROFILE: Profile = {
  id: "workstation-operator",
  full_name: "Library Workstation",
  email: "library@workstation.local",
  role: "administrator",
  is_active: true,
  created_at: "2026-11-30T00:00:00Z",
  updated_at: "2026-11-30T00:00:00Z",
};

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
          error:
            "Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.",
          code: "SUPABASE_NOT_CONFIGURED",
        },
        { status: 503 }
      ),
    };
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const { url } = getSupabaseEnv();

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
  } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));

  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();

    if (profile && !profile.is_active) {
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

    const resolvedProfile = (profile as Profile | null) ?? {
      ...DEFAULT_WORKSTATION_PROFILE,
      id: user.id,
      email: user.email ?? DEFAULT_WORKSTATION_PROFILE.email,
      full_name: user.email ?? DEFAULT_WORKSTATION_PROFILE.full_name,
    };

    return {
      ok: true,
      ctx: {
        supabase,
        userId: user.id,
        email: user.email ?? resolvedProfile.email,
        profile: resolvedProfile,
      },
    };
  }

  // Direct workstation mode (no login wall): use server-side service role if configured, else server anon client
  const activeClient: SupabaseClient = serviceRoleKey
    ? createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : supabase;

  return {
    ok: true,
    ctx: {
      supabase: activeClient,
      userId: null,
      email: DEFAULT_WORKSTATION_PROFILE.email,
      profile: DEFAULT_WORKSTATION_PROFILE,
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
  user: Profile;
}> {
  if (!isSupabaseConfigured()) {
    return { configured: false, user: DEFAULT_WORKSTATION_PROFILE };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { configured: false, user: DEFAULT_WORKSTATION_PROFILE };
  }

  const {
    data: { user },
  } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));

  if (!user) {
    return { configured: true, user: DEFAULT_WORKSTATION_PROFILE };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (profile && profile.is_active) {
    return { configured: true, user: profile as Profile };
  }

  return { configured: true, user: DEFAULT_WORKSTATION_PROFILE };
}
