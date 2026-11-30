import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { ScanPageClient } from "@/components/scanner/ScanPageClient";

export const dynamic = "force-dynamic";

export default async function ScanPage() {
  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
            Scan &amp; Register Book
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Enter the library Accession Number first, then scan with Phone Camera, USB/Bluetooth
            Barcode Machine, or Manual Entry.
          </p>
        </div>
        <ScanPageClient />
      </div>
    </AuthenticatedPageShell>
  );
}
