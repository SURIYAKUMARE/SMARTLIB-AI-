import { redirect } from "next/navigation";
import { getOptionalServerSession } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { AppShell } from "@/components/layout/AppShell";
import type { UserRole } from "@/types";

export async function AuthenticatedPageShell({
  children,
  requiredRoles,
}: {
  children: React.ReactNode;
  requiredRoles?: UserRole[];
}) {
  const session = await getOptionalServerSession();

  if (session.configured && !session.user) {
    redirect("/login");
  }

  if (session.user && requiredRoles && !requiredRoles.includes(session.user.role)) {
    redirect("/dashboard?error=forbidden");
  }

  let libraryName = "College Central Library";
  if (session.configured && session.user) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      const { data } = await supabase
        .from("user_settings")
        .select("library_name")
        .eq("scope", "library")
        .maybeSingle();
      if (data?.library_name) {
        libraryName = data.library_name;
      }
    }
  }

  return (
    <AppShell
      user={session.user}
      configured={session.configured}
      libraryName={libraryName}
    >
      {children}
    </AppShell>
  );
}
