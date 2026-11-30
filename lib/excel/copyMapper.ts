import type { BookCopyRecord, BookRecord, ExcelBookEntry } from "@/types";

export function mapBookCopyToExcelEntry(
  copy: BookCopyRecord & { book?: BookRecord | null }
): ExcelBookEntry {
  const book = copy.book ?? null;
  const overrides = copy.copy_overrides ?? {};

  const authors =
    (Array.isArray(overrides.authors) && overrides.authors.length > 0
      ? overrides.authors
      : book?.authors) ?? [];

  const pageVal = overrides.page_count ?? book?.page_count ?? null;
  const subjectVal = overrides.subject_name ?? book?.subjects?.[0] ?? "";
  const keywordVal =
    overrides.keyword ??
    (book?.keywords && book.keywords.length > 0
      ? book.keywords.join(", ")
      : book?.subjects && book.subjects.length > 1
        ? book.subjects.slice(1).join(", ")
        : "");

  return {
    accessionNumber: copy.accession_number ?? "",
    title: overrides.title ?? book?.title ?? "",
    subTitle: overrides.subtitle ?? book?.subtitle ?? "",
    author1: authors[0] ?? "",
    auth2: authors[1] ?? "",
    auth3: authors[2] ?? "",
    callNumber: copy.call_number ?? "",
    page: pageVal !== null && pageVal !== undefined ? String(pageVal) : "",
    price:
      copy.price !== null && copy.price !== undefined && !Number.isNaN(Number(copy.price))
        ? Number(copy.price).toFixed(2)
        : "",
    edition: overrides.edition ?? book?.edition ?? "",
    volume: overrides.volume ?? book?.volume ?? "",
    dateOfEntry: copy.date_of_entry ? String(copy.date_of_entry).slice(0, 10) : "",
    isbn13: book?.isbn_13 ?? "",
    publisherName: overrides.publisher_name ?? book?.publisher_name ?? "",
    publisherYear: overrides.publisher_year ?? book?.publisher_year ?? "",
    publisherPlace: overrides.publisher_place ?? book?.publisher_place ?? "",
    subjectName: subjectVal ?? "",
    keyword: keywordVal ?? "",
    department: copy.department ?? "",
    location: copy.location ?? "",
    bookType: copy.book_type ?? "",
    billNumber: copy.bill_number ?? "",
    billDate: copy.bill_date ? String(copy.bill_date).slice(0, 10) : "",
    state: copy.state ?? "",
  };
}
