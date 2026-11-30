import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { ExcelImport } from "@/components/books/ExcelImport";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Excel Import</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Import existing library registers (.xlsx or .csv), map columns, preview duplicates,
            and store permanent records cleanly.
          </p>
        </div>
        <ExcelImport />
      </div>
    </AuthenticatedPageShell>
  );
}
