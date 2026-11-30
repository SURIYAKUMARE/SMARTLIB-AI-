export function normalizeSupabaseUrl(raw?: string | null): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";

  // Auto-convert Supabase Studio dashboard URLs (e.g. https://supabase.com/dashboard/project/<ref>)
  // into the actual Supabase API URL (https://<ref>.supabase.co)
  const dashboardMatch = trimmed.match(
    /^https?:\/\/(?:app\.)?supabase\.com\/dashboard\/project\/([a-z0-9-]+)/i
  );
  if (dashboardMatch?.[1]) {
    return `https://${dashboardMatch[1]}.supabase.co`;
  }

  return trimmed.replace(/\/+$/, "");
}

export function isSupabaseConfigured(): boolean {
  const url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  return Boolean(url && anonKey && /^https?:\/\//i.test(url));
}

export function getSupabaseEnv(): { url: string; anonKey: string } {
  const url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  return { url, anonKey };
}
