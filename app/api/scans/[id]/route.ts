import { NextResponse } from "next/server";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import { deleteScanHistoryByIds } from "@/lib/db/scanDeletion";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  const { id } = await context.params;
  const deleted = await deleteScanHistoryByIds(auth.ctx.supabase, auth.ctx.userId, [id]);

  if (deleted.error) {
    return NextResponse.json(
      { error: deleted.error },
      { status: deleted.statusCode ?? 500 }
    );
  }

  if (!deleted.result || deleted.result.deletedCount === 0) {
    return NextResponse.json({ error: "Scan record not found." }, { status: 404 });
  }

  return NextResponse.json({ success: true, deletedId: id });
}
