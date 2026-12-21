// delimitedText.ts — comma- and tab-separated text, written once for a writer and its reader:
// quoting a field (RFC 4180: a field holding the delimiter, a quote or a line break is wrapped in
// quotes, with each quote in it doubled), splitting text into records and records into fields,
// and choosing between comma and tab.
//
// Until 2026-12 the metadata table's writer (ui/EditableMetaTable.tsx) and reader
// (engine/metadata.ts) each wrote their own: the writer left the header unquoted and did not quote
// a carriage return or a tab, and the reader chose tab-separated by counting tabs inside quoted
// fields, so a column named "time, h" or "group<TAB>A" and a value holding a carriage return read
// back as other columns and rows.
//
// The reader's rules are the metadata reader's as they were: a field is quoted only when a quote
// opens it (after any spaces), so a quote further into a field (5" dish) is a character.

/** Characters that make a field need quoting, for either delimiter. */
const NEEDS_QUOTES = /[",\t\n\r]/;

/** `value` wrapped in quotes, each quote in it doubled. */
export function quote(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** A field as written: wrapped in quotes, each quote doubled, when it holds a comma, tab, quote or line break. */
export function quoteField(value: string): string {
  return NEEDS_QUOTES.test(value) ? quote(value) : value;
}

/**
 * The quoted text `text` opens with (after any spaces), unquoted, and the text after its closing
 * quote; null when `text` does not open with a quote or the quote is not closed.
 */
export function takeQuoted(text: string): { value: string; rest: string } | null {
  const start = text.length - text.trimStart().length;
  if (text[start] !== '"') return null;
  let value = "";
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] !== '"') value += text[i];
    else if (text[i + 1] === '"') {
      value += '"';
      i++;
    } else return { value, rest: text.slice(i + 1) };
  }
  return null;
}

/**
 * A record without the delimiters a spreadsheet pads it with ("a,b,,,"): trailing commas,
 * semicolons and tabs, and the spaces among them. For records whose last field never ends in a
 * delimiter, such as the hierarchy CSV's comment lines.
 */
export function withoutPadding(record: string): string {
  return record.replace(/[,;\t ]+$/, "");
}

/** One record: its fields quoted where they need it and joined by `delim`. */
export function joinRecord(fields: readonly string[], delim: "," | "\t" = ","): string {
  return fields.map(quoteField).join(delim);
}

/**
 * Split text into records at line breaks (LF, CR or CRLF) outside a quoted field, so a quoted field
 * holding a line break (a spreadsheet cell with Alt-Enter) stays inside its record. A field is
 * quoted only when the quote opens it; a quote further into a field does not join the records
 * after. The records keep their quotes, for splitFields.
 */
export function splitRecords(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  let cellStart = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        cur += '""';
        i++;
      } else {
        if (c === '"') inQuotes = false;
        cur += c;
      }
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      out.push(cur);
      cur = "";
      cellStart = true;
    } else {
      if (c === '"' && cellStart) inQuotes = true;
      cellStart = c === "," || c === "\t" || (cellStart && c === " ");
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Split one record into its fields at `delim`, unquoting quoted fields. A field is quoted only
 * when the quote opens it (after any spaces). Fields are returned as read, untrimmed.
 */
export function splitFields(record: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  let cellStart = true;
  for (let i = 0; i < record.length; i++) {
    const c = record[i];
    if (inQuotes) {
      if (c === '"') {
        if (record[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += c;
    } else if (c === '"' && cellStart) {
      inQuotes = true;
      cellStart = false;
    } else if (c === delim) {
      out.push(cur);
      cur = "";
      cellStart = true;
    } else {
      cur += c;
      cellStart = cellStart && c === " ";
    }
  }
  out.push(cur);
  return out;
}

/**
 * Comma or tab for a table whose first record is `header`: tab when the header holds more tabs
 * than commas outside quoted fields, else comma. Counting inside quoted fields made a quoted
 * column name decide the delimiter of the whole file.
 */
export function chooseDelimiter(header: string): "," | "\t" {
  let tabs = 0;
  let commas = 0;
  let inQuotes = false;
  let cellStart = true;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (inQuotes) {
      if (c === '"') {
        if (header[i + 1] === '"') i++;
        else inQuotes = false;
      }
      continue;
    }
    if (c === '"' && cellStart) {
      inQuotes = true;
      cellStart = false;
      continue;
    }
    if (c === "\t") tabs++;
    else if (c === ",") commas++;
    cellStart = c === "," || c === "\t" || (cellStart && c === " ");
  }
  return tabs > commas ? "\t" : ",";
}
