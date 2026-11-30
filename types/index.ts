export type UserRole = "administrator" | "librarian";

export type ScannerMode = "camera" | "hardware" | "manual";

export type HardwareScannerSuffix = "enter" | "tab" | "none";

export type VerificationStatus = "verified" | "pending_verification" | "unmatched";

export type BookTypeOption = "Book" | "Ref";

export type MetadataSource =
  | "local_db"
  | "isbn_cache"
  | "excel_import"
  | "google_books"
  | "open_library"
  | "merged"
  | "manual";

export type FieldStatus =
  | "auto_filled"
  | "verified"
  | "manual"
  | "missing"
  | "conflicting";

export type BarcodeFormat =
  | "ISBN-13"
  | "ISBN-10"
  | "EAN-13"
  | "EAN-8"
  | "UPC-A"
  | "CODE-128"
  | "CODE-39"
  | "QR-CODE"
  | "UNKNOWN";

export interface Profile {
  id: string;
  full_name: string;
  email: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface BookRecord {
  id: string;
  isbn_13: string | null;
  isbn_10: string | null;
  title: string;
  subtitle: string | null;
  authors: string[];
  page_count: number | null;
  edition: string | null;
  volume: string | null;
  publisher_name: string | null;
  publisher_year: string | null;
  publisher_place: string | null;
  subjects: string[];
  keywords: string[];
  description: string | null;
  language: string | null;
  cover_url: string | null;
  metadata_source: MetadataSource;
  field_sources: Record<string, MetadataSource | "manual">;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CopyOverrides {
  title?: string | null;
  subtitle?: string | null;
  authors?: string[] | null;
  page_count?: number | null;
  edition?: string | null;
  volume?: string | null;
  publisher_name?: string | null;
  publisher_year?: string | null;
  publisher_place?: string | null;
  subject_name?: string | null;
  keyword?: string | null;
  extra_authors?: string[] | null;
}

export interface BookCopyRecord {
  id: string;
  book_id: string;
  accession_number: string;
  raw_scanned_barcode: string | null;
  call_number: string | null;
  price: number | null;
  department: string | null;
  location: string | null;
  book_type: BookTypeOption | null;
  bill_number: string | null;
  bill_date: string | null;
  date_of_entry: string;
  state: string | null;
  copy_overrides: CopyOverrides;
  verification_status: VerificationStatus;
  created_by: string | null;
  verified_by: string | null;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  book?: BookRecord;
}

/**
 * Exact 24-field DTO representing one book copy aligned with book template.xlsx.
 */
export interface ExcelBookEntry {
  accessionNumber: string;
  title: string;
  subTitle: string;
  author1: string;
  auth2: string;
  auth3: string;
  callNumber: string;
  page: string;
  price: string;
  edition: string;
  volume: string;
  dateOfEntry: string;
  isbn13: string;
  publisherName: string;
  publisherYear: string;
  publisherPlace: string;
  subjectName: string;
  keyword: string;
  department: string;
  location: string;
  bookType: BookTypeOption | "";
  billNumber: string;
  billDate: string;
  state: string;
}

export interface MetadataConflict {
  field: string;
  label: string;
  values: Array<{
    source: MetadataSource;
    value: string;
  }>;
}

export interface NormalizedBookMetadata {
  isbn_13: string | null;
  isbn_10: string | null;
  title: string;
  subtitle: string | null;
  authors: string[];
  page_count: number | null;
  edition: string | null;
  volume: string | null;
  publisher_name: string | null;
  publisher_year: string | null;
  publisher_place: string | null;
  subjects: string[];
  keywords: string[];
  description: string | null;
  language: string | null;
  cover_url: string | null;
  metadata_source: MetadataSource;
  field_sources: Record<string, MetadataSource | "manual">;
  conflicts: MetadataConflict[];
}

export interface BookLookupResponse {
  found: boolean;
  barcode: string;
  detectedFormat: BarcodeFormat;
  isIsbn: boolean;
  isbn13: string | null;
  isbn10: string | null;
  source: MetadataSource | "none";
  matchedBookId: string | null;
  existingCopiesCount: number;
  metadata: NormalizedBookMetadata | null;
  warnings: string[];
  error?: string;
}

export interface SessionDefaultsConfig {
  department: { enabled: boolean; value: string };
  location: { enabled: boolean; value: string };
  bookType: { enabled: boolean; value: BookTypeOption };
  billNumber: { enabled: boolean; value: string };
  billDate: { enabled: boolean; value: string };
  state: { enabled: boolean; value: string };
  dateOfEntry: { enabled: boolean; value: string };
}

export interface LibrarySettings {
  library_name: string;
  library_logo_url: string | null;
  default_book_type: BookTypeOption;
  state_options: string[];
  default_state: string;
  accession_auto_increment: boolean;
  accession_prefix: string;
  preferred_scanner_mode: ScannerMode;
  hardware_scanner_suffix: HardwareScannerSuffix;
  scanner_sound_enabled: boolean;
  scanner_vibration_enabled: boolean;
  default_timezone: string;
  session_defaults: Partial<SessionDefaultsConfig>;
  departments: Array<{ id: string; name: string; code: string | null; is_active: boolean }>;
  locations: Array<{ id: string; name: string; floor_or_wing: string | null; is_active: boolean }>;
}

export interface OfflineDraftRecord {
  id: string;
  accessionNumber: string;
  rawScannedBarcode: string | null;
  detectedFormat: BarcodeFormat | null;
  scannerMode: ScannerMode;
  entry: ExcelBookEntry;
  extraAuthors: string[];
  coverUrl: string | null;
  metadataSource: MetadataSource;
  fieldSources: Record<string, MetadataSource | "manual">;
  verificationStatus: VerificationStatus;
  createdAt: string;
  syncStatus: "pending" | "syncing" | "conflict" | "error";
  syncError?: string;
}

export interface ScanHistoryItem {
  id: string;
  accession_number: string | null;
  raw_barcode: string;
  detected_format: string | null;
  normalized_isbn_13: string | null;
  normalized_isbn_10: string | null;
  book_id: string | null;
  book_copy_id: string | null;
  book_title: string | null;
  scanner_mode: string;
  metadata_source: string | null;
  scan_result: string;
  verification_status: string | null;
  error_message: string | null;
  scanned_by: string | null;
  staff_name?: string | null;
  scanned_at: string;
}

export interface DashboardStatsResponse {
  configured: boolean;
  totalBooks: number;
  totalUniqueIsbns: number;
  scannedToday: number;
  scannedThisWeek: number;
  verifiedBooks: number;
  pendingVerification: number;
  unmatchedBarcodes: number;
  departmentDistribution: Array<{ department: string; count: number }>;
  recentScans: ScanHistoryItem[];
  recentExports: Array<{
    id: string;
    filename: string;
    filter_type: string;
    record_count: number;
    created_at: string;
  }>;
}
