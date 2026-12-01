import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import {
  cancelDiscoverySession,
  getDiscoverySession,
  getDurableDiscoverySession,
} from "@/services/bookDiscoveryEngine";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const discoveryId = searchParams.get("id")?.trim();
  if (!discoveryId) {
    return NextResponse.json({ error: "Missing `id` query parameter." }, { status: 400 });
  }

  const snapshot =
    getDiscoverySession(discoveryId) ??
    (await getDurableDiscoverySession(discoveryId, auth.ctx.supabase));
  if (!snapshot) {
    return NextResponse.json({ error: "Discovery session not found." }, { status: 404 });
  }

  return NextResponse.json(snapshot);
}

export async function DELETE(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const discoveryId = searchParams.get("id")?.trim();
  if (!discoveryId) {
    return NextResponse.json({ error: "Missing `id` query parameter." }, { status: 400 });
  }

  const cancelled = await cancelDiscoverySession(discoveryId, auth.ctx.supabase);
  return NextResponse.json({ cancelled, discoveryId });
}
