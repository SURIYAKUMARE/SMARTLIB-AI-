import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { ExportPageClient } from "@/components/books/ExportPageClient";

export const dynamic = "force-dynamic";

export default async function ExportPage() {
  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Excel Export</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Download completed library book registers using the untouched original{" "}
            <span className="font-mono">book template.xlsx</span> workbook.
          </p>
        </div>
        <ExportPageClient />
      </div>
    </AuthenticatedPageShell>
  );
}
