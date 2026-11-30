import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { buildProviderAvailabilityList } from "@/lib/ai/config";

export const runtime = "nodejs";

export async function GET() {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const summary = await buildProviderAvailabilityList(auth.ctx.supabase);
  return NextResponse.json(summary);
}
