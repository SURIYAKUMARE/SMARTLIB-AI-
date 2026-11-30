import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { ScannerTestPageClient } from "@/components/scanner/ScannerTestPageClient";

export const dynamic = "force-dynamic";

export default async function ScannerTestPage() {
  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Scanner Test</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Verify Phone Camera, USB Barcode Machine, Bluetooth HID Scanner, and Manual ISBN
            validation without saving records.
          </p>
        </div>
        <ScannerTestPageClient />
      </div>
    </AuthenticatedPageShell>
  );
}
