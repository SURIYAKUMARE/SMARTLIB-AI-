import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  cancelDiscoverySession,
  discoverBookPipeline,
} from "@/services/bookDiscoveryEngine";
import type { DiscoverySessionSnapshot } from "@/types";

export const runtime = "nodejs";

const discoverSchema = z.object({
  action: z.enum(["discover", "stop"]).optional().default("discover"),
  discoveryId: z.string().trim().max(80).optional(),
  accessionNumber: z.string().trim().max(64).optional(),
  barcode: z.string().trim().min(1).max(120).optional(),
  format: z.string().trim().max(32).nullable().optional(),
  deepMode: z.boolean().optional().default(false),
});

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit(
    `discover:${auth.ctx.userId ?? "workstation"}`,
    60,
    60_000
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many discovery requests. Please wait a moment." },
      { status: 429 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = discoverSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid discovery payload.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.action === "stop") {
    const id = parsed.data.discoveryId;
    if (!id) {
      return NextResponse.json({ error: "discoveryId is required to stop." }, { status: 400 });
    }
    const cancelled = await cancelDiscoverySession(id, auth.ctx.supabase);
    return NextResponse.json({ cancelled, discoveryId: id });
  }

  if (!parsed.data.barcode) {
    return NextResponse.json(
      { error: "Scanned barcode or ISBN is required." },
      { status: 400 }
    );
  }

  const discoveryId =
    parsed.data.discoveryId ||
    `disc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const { searchParams } = new URL(request.url);
  const wantsStream =
    searchParams.get("stream") === "1" ||
    request.headers.get("accept")?.includes("application/x-ndjson");

  if (!wantsStream) {
    const result = await discoverBookPipeline({
      rawBarcode: parsed.data.barcode,
      accessionNumber: parsed.data.accessionNumber,
      hintedFormat: parsed.data.format,
      supabase: auth.ctx.supabase,
      actorId: auth.ctx.userId,
      discoveryId,
      deepMode: parsed.data.deepMode,
      signal: request.signal,
    });
    return NextResponse.json(result);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const writeEvent = (event: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // Stream closed by client
        }
      };

      try {
        const result = await discoverBookPipeline({
          rawBarcode: parsed.data.barcode!,
          accessionNumber: parsed.data.accessionNumber,
          hintedFormat: parsed.data.format,
          supabase: auth.ctx.supabase,
          actorId: auth.ctx.userId,
          discoveryId,
          deepMode: parsed.data.deepMode,
          signal: request.signal,
          onProgress: (snap: DiscoverySessionSnapshot) => {
            writeEvent({ type: "progress", snapshot: snap });
          },
        });
        writeEvent({ type: "complete", result });
      } catch (err) {
        writeEvent({
          type: "error",
          error: err instanceof Error ? err.message : "Discovery pipeline error",
        });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Discovery-Id": discoveryId,
    },
  });
}
