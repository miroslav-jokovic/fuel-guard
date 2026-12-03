-- 0706 — a stop document's photos remember how many pages the driver said it has (LOAD-WIZARD-PLAN W7a, D-LW3.1).
--
-- THE GAP THIS CLOSES. Before the scanner opens for a BOL or POD, the driver answers "How many pages is the BOL?"
-- (W3, 1–8). The answer stayed on the phone. W4's verdict (`stopReadVerdict`) is built to check it — fewer images
-- than declared pages is "retake page n", the cheapest fix, at the dock — but the placard job (W6b) had to pass
-- `declaredPages: null`, so a shipper's three-page paper photographed as two pages was caught only if the paper
-- prints "Page n of N". The driver's own count is the check that does not depend on the shipper's printing.
--
-- WHY ON THE PHOTO ROW. The count belongs to one stop slot's document, and its pages are these rows; the read job
-- already selects exactly them (stopDocumentRead.ts). Every page of one scan carries the same number, so a late
-- page (a second post) carries it too, and the job takes the largest any page says. A per-stop column would need
-- one per slot; a side table would be a second record of "these pages" beside the rows that are the pages.
--
-- WHY THE API WRITES IT, NOT THE STOP FUNCTIONS. 0661's four `load_stop_photos` inserts sit inside the
-- SECURITY DEFINER stop functions; rewriting them to carry one advisory integer would re-issue the stop path's
-- whole security surface. The route, which already holds the posted photos and calls the job after the function
-- succeeds, sets the column on the rows it just recorded (org-scoped; service role).
--
-- Nullable: a photo from a build before W7a, a trailer or seal photo, and a document whose count was not asked
-- all have none, and the verdict then checks the paper's own "Page n of N" as before.
--
-- New column, no reader in this merge (lint:migration-ordering): the writer and the reader ship in the next one.

alter table public.load_stop_photos add column if not exists declared_pages integer;

do $$ begin
  alter table public.load_stop_photos
    add constraint load_stop_photos_declared_pages_range check (declared_pages is null or declared_pages between 1 and 50);
exception when duplicate_object then null;
end $$;

comment on column public.load_stop_photos.declared_pages is
  'Pages the driver said this stop document has, asked before the scan (W3/W7a). Null for non-document photos '
  'and older builds. The stop read verdict asks for any page beyond the images taken (D-LW3.1).';
