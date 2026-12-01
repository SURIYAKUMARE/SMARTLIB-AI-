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
  | "internet_archive"
  | "library_of_congress"
  | "crossref"
  | "worldcat"
  | "isbndb"
  | "inflibnet_indcat"
  | "indian_isbn_agency"
  | "publisher_site"
  | "university_library"
  | "google_search"
  | "gemini_research"
  | "openai_research"
  | "ocr"
  | "gemini_vision"
  | "openai_vision"
  | "ocr_merged"
  | "merged"
  | "manual";

export type AiOperatingMode = "free" | "advanced_ai";

export type ProviderRunState =
  | "waiting"
  | "searching"
  | "found"
  | "partial_match"
  | "not_found"
  | "unavailable"
  | "api_error"
  | "skipped";

export type DiscoveryStageKey =
  | "local_db"
  | "google_books"
  | "open_library"
  | "google_search"
  | "additional_databases"
  | "gemini_research"
  | "openai_research"
  | "field_research"
  | "book_photo_scanner"
  | "ocr"
  | "secondary_search"
  | "metadata_verification"
  | "ready";

export interface DiscoveryStageStatus {
  key: DiscoveryStageKey;
  label: string;
  activeLabel: string;
  state: ProviderRunState;
  message?: string;
  sourceUrl?: string;
  startedAt?: string;
  completedAt?: string;
}

export type MetadataExtractionVersion = "v1.0" | "v2.0-semantic-pipeline";

export type FieldEvidenceType =
  | "physical_photo"
  | "authoritative_catalogue"
  | "publisher_record"
  | "retailer_listing"
  | "ai_grounded_citation"
  | "ai_consensus_unverified"
  | "librarian_correction"
  | "manual";

export type FieldVerificationLabel =
  | "Verified"
  | "Extracted from image"
  | "Online match"
  | "Needs review"
  | "Missing"
  | "Not applicable";

export interface FieldProvenance {
  value: string;
  originalOcrText?: string;
  sourceProvider: MetadataSource | "manual";
  sourceUrl?: string;
  imageReference?: string;
  evidence?: string;
  evidenceType?: FieldEvidenceType;
  verificationStatus:
    | "verified"
    | "evidence_backed"
    | "ocr_extracted"
    | "inferred"
    | "needs_review"
    | "manual";
  verificationLabel?: FieldVerificationLabel;
  conflictStatus: "none" | "conflicting" | "resolved";
  retrievedAt: string;
}

export interface MissingFieldRecommendation {
  fieldKey: string;
  colNum: number;
  label: string;
  recommendedPhoto?: OcrPageType;
  actionHint: string;
}

export interface DataCompletionSummary {
  totalFields: number;
  autoRetrievedCount: number;
  verifiedCount: number;
  manualCount: number;
  missingCount: number;
  notApplicableCount: number;
  applicableFieldsCount: number;
  completionPercentage: number;
  recommendations: MissingFieldRecommendation[];
}

export interface SourceReference {
  provider: MetadataSource | "manual";
  label: string;
  url?: string;
  title?: string;
  snippet?: string;
  retrievedAt: string;
}

export type EditionMatchVerdict =
  | "exact_edition_match"
  | "partial_match"
  | "edition_mismatch"
  | "unverified";

export interface SecondarySearchCandidate {
  metadata: NormalizedBookMetadata;
  bookId?: string;
  verdict: EditionMatchVerdict;
  matchReasons: string[];
  mismatchReasons: string[];
  sourceUrl?: string;
}

export interface ProviderAvailability {
  provider: MetadataSource;
  label: string;
  configured: boolean;
  enabled: boolean;
  billable: boolean;
  requiresAdminApproval: boolean;
  state: "ready" | "missing_key" | "disabled" | "admin_approval_required" | "quota_exhausted";
  model?: string;
  dailyUsed: number;
  dailyLimit: number;
  note?: string;
}

export type LookupStatus =
  | "found"
  | "incomplete_metadata"
  | "invalid_checksum"
  | "not_found"
  | "api_invalid_request"
  | "api_auth_error"
  | "api_quota_exceeded"
  | "network_error"
  | "non_isbn_unmapped";

export type ProviderErrorCategory =
  | "invalid_request"
  | "auth_error"
  | "permission_or_quota"
  | "rate_limit"
  | "server_error"
  | "network_error";

export interface ProviderStatus {
  provider: MetadataSource;
  label: string;
  status:
    | "found"
    | "not_found"
    | "invalid_request"
    | "auth_error"
    | "quota_exceeded"
    | "network_error"
    | "server_error"
    | "skipped";
  httpStatus?: number;
  errorCategory?: ProviderErrorCategory;
  message?: string;
}

export type FieldStatus =
  | "auto_filled"
  | "verified"
  | "manual"
  | "missing"
  | "not_applicable"
  | "conflicting"
  | "low_confidence";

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

export type OcrPageType =
  | "front_cover"
  | "back_cover"
  | "title_page"
  | "copyright_page"
  | "table_of_contents"
  | "last_page"
  | "purchase_invoice";

export type OcrConfidenceLevel = "high" | "medium" | "low";

export interface OcrBoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLineBlock {
  text: string;
  bbox?: OcrBoundingBox;
  height?: number;
  confidence?: number;
  pageType: OcrPageType;
  imageWidth?: number;
  imageHeight?: number;
}

export interface OcrFieldResult {
  value: string;
  confidence: OcrConfidenceLevel;
  sourcePage: OcrPageType;
  originalOcrText?: string;
  evidence?: string;
}

export interface OcrExtractionResult {
  rawTextByPage: Array<{
    pageType: OcrPageType;
    text: string;
    confidence: number;
    rotationApplied: number;
    imageWidth?: number;
    imageHeight?: number;
    lines?: OcrLineBlock[];
  }>;
  combinedText: string;
  title?: OcrFieldResult;
  subtitle?: OcrFieldResult;
  authors: string[];
  editors?: string[];
  translators?: string[];
  authorsConfidence?: OcrConfidenceLevel;
  isbn13?: OcrFieldResult;
  isbn10?: OcrFieldResult;
  publisherName?: OcrFieldResult;
  publisherYear?: OcrFieldResult;
  reprintYear?: OcrFieldResult;
  publisherPlace?: OcrFieldResult;
  edition?: OcrFieldResult;
  volume?: OcrFieldResult;
  seriesName?: OcrFieldResult;
  pageCount?: OcrFieldResult;
  callNumber?: OcrFieldResult;
  subjectName?: OcrFieldResult;
  keywords: string[];
  language?: string | null;
  detectedMrp?: string | null;
  invoicePrice?: OcrFieldResult;
  billNumber?: OcrFieldResult;
  billDate?: OcrFieldResult;
  lowConfidenceFields: string[];
  conflictingFields?: string[];
  missingFields?: string[];
  fieldEvidence?: Record<
    string,
    {
      originalOcrText?: string;
      sourcePage?: OcrPageType;
      evidence?: string;
      status?: FieldVerificationLabel;
    }
  >;
  coverMismatchDetected?: boolean;
  coverMismatchReason?: string | null;
  extractionVersion?: MetadataExtractionVersion;
  verificationReport?: TwoPassVerificationReport;
  engine:
    | "tesseract"
    | "gemini_vision"
    | "openai_vision"
    | "tesseract+gemini"
    | "tesseract+openai"
    | "tesseract+vision";
  suggestedTitleQuery: string;
  suggestedAuthorQuery: string;
}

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
  editors?: string[];
  translators?: string[];
  series_name?: string | null;
  reprint_year?: string | null;
  metadata_extraction_version?: string | null;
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
  not_applicable_fields?: string[] | null;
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
  editors?: string[];
  translators?: string[];
  page_count: number | null;
  edition: string | null;
  volume: string | null;
  series_name?: string | null;
  publisher_name: string | null;
  publisher_year: string | null;
  reprint_year?: string | null;
  publisher_place: string | null;
  subjects: string[];
  keywords: string[];
  description: string | null;
  language: string | null;
  cover_url: string | null;
  metadata_source: MetadataSource;
  field_sources: Record<string, MetadataSource | "manual">;
  conflicts: MetadataConflict[];
  lowConfidenceFields?: string[];
  notApplicableFields?: string[];
  fieldProvenance?: Record<string, FieldProvenance>;
  sourceUrls?: SourceReference[];
  extractionVersion?: MetadataExtractionVersion;
}

export interface TwoPassVerificationIssue {
  field: string;
  severity: "error" | "warning" | "info";
  code:
    | "title_equals_author"
    | "author_in_title"
    | "title_in_author"
    | "isbn_in_title"
    | "year_in_author"
    | "publisher_in_author"
    | "duplicate_authors"
    | "editor_or_translator_as_author"
    | "reprint_year_as_publication_year"
    | "isbn_edition_mismatch"
    | "cover_mismatch"
    | "unsupported_claim"
    | "missing_critical_field"
    | "translated_non_english_title"
    | "unverified_ai_only";
  message: string;
  suggestedValue?: string | string[] | null;
  evidence?: string;
}

export interface TwoPassVerificationReport {
  verified: boolean;
  verifierProvider: "rule_engine" | "gemini" | "openai" | "gemini+openai";
  hasExternalOrPhysicalEvidence: boolean;
  issues: TwoPassVerificationIssue[];
  autoCorrectedFields: Array<{
    field: string;
    previousValue: string;
    correctedValue: string;
    reason: string;
    evidence: string;
  }>;
  checkedAt: string;
}

export interface MetadataCorrectionRecord {
  id?: string;
  book_id?: string | null;
  book_copy_id?: string | null;
  isbn_13?: string | null;
  edition?: string | null;
  raw_barcode?: string | null;
  field_name: string;
  previous_value: string | null;
  corrected_value: string | null;
  previous_source?: string | null;
  extraction_version?: string | null;
  corrected_by?: string | null;
  created_at?: string;
}

export type MetadataAuditIssueCode =
  | "author_as_title"
  | "duplicate_authors"
  | "missing_title"
  | "untitled_placeholder"
  | "invalid_isbn"
  | "isbn_in_title"
  | "conflicting_edition"
  | "publisher_as_author"
  | "year_in_author"
  | "outdated_extraction_version";

export interface MetadataAuditFlaggedRecord {
  copyId: string;
  bookId: string;
  accessionNumber: string;
  rawScannedBarcode: string | null;
  verificationStatus: VerificationStatus;
  metadataSource: MetadataSource;
  extractionVersion: string | null;
  issues: Array<{
    code: MetadataAuditIssueCode;
    severity: "high" | "medium" | "low";
    field: string;
    message: string;
  }>;
  currentEntry: ExcelBookEntry;
  extraAuthors: string[];
}

export interface MetadataAuditProposal {
  copyId: string;
  bookId: string;
  accessionNumber: string;
  currentEntry: ExcelBookEntry;
  proposedEntry: ExcelBookEntry;
  changedFields: Array<{
    field: keyof ExcelBookEntry;
    label: string;
    oldValue: string;
    proposedValue: string;
    evidence: string;
    sourceUrl?: string;
  }>;
  verificationReport?: TwoPassVerificationReport;
  sourceReferences: SourceReference[];
  canAutoApply: boolean;
  warnings: string[];
}

export interface BookLookupResponse {
  found: boolean;
  lookupStatus: LookupStatus;
  barcode: string;
  rawBarcode: string;
  detectedFormat: BarcodeFormat;
  isIsbn: boolean;
  checksumValid: boolean;
  isbn13: string | null;
  isbn10: string | null;
  source: MetadataSource | "none";
  matchedBookId: string | null;
  existingCopiesCount: number;
  metadata: NormalizedBookMetadata | null;
  providerStatuses: ProviderStatus[];
  stages?: DiscoveryStageStatus[];
  discoveryId?: string;
  discoveryMethod?: string;
  requiresPhotoFallback?: boolean;
  sourceReferences?: SourceReference[];
  operatingMode?: AiOperatingMode;
  verificationReport?: TwoPassVerificationReport;
  missingFields: string[];
  warnings: string[];
  error?: string;
}

export interface DiscoverySessionSnapshot {
  discoveryId: string;
  barcode: string;
  status: "running" | "completed" | "cancelled" | "failed" | "needs_photos";
  stages: DiscoveryStageStatus[];
  result?: BookLookupResponse;
  error?: string;
  updatedAt: string;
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
  ai_mode?: AiOperatingMode;
  advanced_ai_approved?: boolean;
  daily_paid_request_limit?: number;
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

export type BulkQueueItemStatus =
  | "queued"
  | "researching"
  | "ready_for_review"
  | "needs_photos"
  | "failed"
  | "saved";

export interface BulkResearchQueueItem {
  id: string;
  accessionNumber: string;
  rawBarcode: string;
  detectedFormat: BarcodeFormat;
  status: BulkQueueItemStatus;
  discoveryId?: string;
  lookupStatus?: LookupStatus;
  title?: string;
  authors?: string[];
  metadata?: NormalizedBookMetadata | null;
  entrySnapshot?: ExcelBookEntry;
  warnings?: string[];
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}
