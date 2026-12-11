-- DSW-B1a (DISPATCH-WORKERS-PLAN DSW-B1, E44, D-DSW17): the document reader learns two words for the broker's
-- rate confirmation — a PAGE CLASS and a PROFILE.
--
-- A new reading profile is, in schema, exactly two words (E44): the page class (the check of 0449, beside the shared
-- list and the classifier's prompt version) and the profile (the check of 0735). Everything else a profile is made of
-- — its contract, prompt, read gate and evidence — is code, in DSW-B1's second merge.
--
--   · `rate_confirmation` as a PAGE CLASS. Today the classifier is told a rate confirmation is `other`
--     (document-reading/model/classifyPage.ts, page-class-1.0.0; plan §2.2), so flow B's door cannot tell one from
--     an invoice in the same mail (D-DSW17: "flow B needs [the classifier] to learn the class"). The shipping
--     document still reads only `bol` and `delivery_copy`, so a page called `rate_confirmation` changes nothing
--     there; the profiles that read every class keep reading it.
--   · `rate_confirmation` as a PROFILE: RES-10's read, two independent readers (D-DSW18). One profile, shared with
--     the lumper and broker-mail plans (O1).
--
-- DEPLOY ORDER. Two CHECK widenings: old code never writes either word. Their first writer is DSW-B1b (the
-- `PAGE_CLASSES` and `DOCUMENT_PROFILES` entries), a later merge, so on staging and in a release this migration is
-- in place before anything asks — 0735's pattern. Until DSW-B1b merges, `document-reader-tables.test.mjs` names
-- `rate_confirmation` as the one word each CHECK holds ahead of its contract; that allowance fails the matrix the
-- moment the contract gains the word, so DSW-B1b removes it in the same change. Rollback: put both checks back as
-- 0449 and 0735 wrote them (no row can hold either word until DSW-B1b writes one).

alter table public.document_page_classes drop constraint if exists document_page_classes_page_class_check;
alter table public.document_page_classes
  add constraint document_page_classes_page_class_check
  check (page_class in ('bol', 'delivery_copy', 'placard', 'securement', 'other', 'rate_confirmation'));

alter table public.document_reads drop constraint if exists document_reads_profile_check;
alter table public.document_reads
  add constraint document_reads_profile_check
  check (profile in ('shipping_document', 'roadside_inspection_report', 'compliance_paper', 'mvr_report',
                     'repair_bill', 'rate_confirmation'));
