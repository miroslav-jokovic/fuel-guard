/**
 * A streaming RFC 4180 CSV reader for the Overture extract (RW-S1a). Pure: text chunks in, records out.
 *
 * Why not split on newlines: DuckDB quotes a field that holds a comma, a quote or a line break, and place names
 * and street lines carry all three, so a record can span chunks AND lines. The parser keeps its state between
 * `push` calls; `end` flushes the last record. No dependency: the API has no CSV parser, and the extract's dialect
 * is fixed by scripts/overture/extract.sql (`format csv, header true`): comma, double quote, `""` escape.
 */
export class CsvReader {
  private field = "";
  private record: (string | null)[] = [];
  private quoted = false;
  /** The previous chunk ended on a quote inside a quoted field: it is either `""` or the closing quote. */
  private pendingQuote = false;
  /** Set once a field started with a quote, so `""` (an empty quoted field) is not read as null. */
  private wasQuoted = false;
  private readonly out: (string | null)[][] = [];

  /** Feed the next chunk; returns the records it completed. An empty unquoted field reads as null. */
  push(chunk: string): (string | null)[][] {
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]!;
      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (c === '"') {
          this.field += '"';
          continue;
        }
        this.quoted = false; // that quote closed the field; fall through to read `c` outside quotes
      }
      if (this.quoted) {
        if (c === '"') this.pendingQuote = true;
        else this.field += c;
        continue;
      }
      if (c === '"' && this.field === "") {
        this.quoted = true;
        this.wasQuoted = true;
      } else if (c === ",") this.endField();
      else if (c === "\n") this.endRecord();
      else if (c !== "\r") this.field += c;
    }
    return this.out.splice(0);
  }

  /** The input ended; returns the last record if the input did not end on a line break. */
  end(): (string | null)[][] {
    if (this.pendingQuote) {
      this.pendingQuote = false;
      this.quoted = false;
    }
    if (this.quoted) throw new Error("CSV ended inside a quoted field");
    if (this.field !== "" || this.record.length > 0 || this.wasQuoted) this.endRecord();
    return this.out.splice(0);
  }

  private endField(): void {
    this.record.push(this.field === "" && !this.wasQuoted ? null : this.field);
    this.field = "";
    this.wasQuoted = false;
  }

  private endRecord(): void {
    this.endField();
    this.out.push(this.record);
    this.record = [];
  }
}
