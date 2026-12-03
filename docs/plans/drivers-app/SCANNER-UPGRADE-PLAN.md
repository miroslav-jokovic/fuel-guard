# Document scanner — upgrade plan · 2026-09-06

**Status:** EXECUTION DOCUMENT — decisions are made, not surveyed · **Owner surface:** `apps/driver`
+ `packages/capture-engine` + `apps/api/src/modules/hazmat/hazmatExtraction` · **Design of record it
extends:** `DOCUMENT-CAPTURE-ENGINE.md` (DCE) — nothing here supersedes DCE's v1/v2 split; this is
how v1 becomes trustworthy and how the v2 question gets answered with a number instead of an opinion.

**Preceded by:** the scanner audit of 2026-09-06 (this document's §0 carries its measurements).
**Related canon:** `RELEASE-GATE.md` (Gate C is still unrun — Phase 0 runs it), root `CLAUDE.md`
(gate names), `apps/web/CLAUDE.md`, `supabase/CLAUDE.md`, `docs/MIGRATION-DISCIPLINE.md`.

Every number in §0 was **measured in this repository on 2026-09-06**, not recalled. Every unknown is
in §6 with a decision the code takes until an owner rules otherwise — nothing in §4 waits on a person.

---

## 0. Ground truth — measured, not assumed

### 0.1 What the scanner is today

There is no scanner to rewrite. There is a **quality gate** (`packages/capture-engine`, pure, tested)
and a **provider seam** with three implementations, wrapped around Apple's and Google's system
document scanners, which are crop-only black boxes. Live detection, corner refinement, auto-capture,
manual crop, overlay animation and camera control are all **owned by the OS**. DCE §3 says so and is
correct.

Present: `VNDocumentCameraViewController` + `VNRecognizeTextRequest` (iOS, Swift, 251 lines),
`GmsDocumentScanner` + ML Kit Text Recognition v2 (Android, Kotlin, 230 lines), `expo-image-picker`
fallback, `expo-image-manipulator`, `react-native-reanimated` 4.5.1 (unused by capture), `sharp`
(server). **Absent:** OpenCV, vision-camera, expo-camera, TFLite, Core ML, `expo-sensors`, any
first-party C++.

### 0.2 The five measurements that shape every decision below

Run against `apps/api`'s installed `sharp`, 2026-09-06. Reproduce with the probes in §3.4.

| # | Measurement | Result |
|---|---|---|
| M1 | `sharp.convolve` with the Laplacian kernel on a 0→255 step edge, one row | `[0,0,0,255,0,0,0,0]` — the **negative lobe is clamped to 0**. The server's "variance of Laplacian" is variance of a *half-rectified* response. |
| M2 | Same document image, variance-of-Laplacian at six scales | 3000px → **4283.7**; 2048 → 4631.4; 1568 → 5364.6; 1200 → 6037.7; 1024 → 6616.0; 800 → **7299.9**. A 1.7× swing from resolution alone. |
| M3 | `sharp.greyscale()` on pure R, G, B | R→**127**, G→**220**, B→**76**. Not Rec.601 (76/150/29) and not Rec.709 (54/182/18) — libvips converts sRGB→linear→Y→sRGB gamma. A client using a textbook luma formula computes a **different plane**. |
| M4 | Downscale 3000→1568 of an image whose true maximum luminance is **235** | `lanczos3` (sharp's default) → glareFraction **0.10048**, max 253. `lanczos2`/`cubic`/`mitchell`/`nearest` → **0.00000**. Ringing **manufactures** glare pixels. |
| M5 | A mid-contrast page through `normalizeImage()`, which is what `usabilityGate` actually receives (`orchestrate.ts:111-113`) | raw: blurVar 2395.8, glare 0.00000, max 210 → normalized: blurVar **4542.3 (1.9×)**, glare **0.01964**, max **255**. `.normalise()` stretches the maximum to 255 by construction, so "fraction of pixels ≥ 250" measures the stretch, not the glare. |

**What M1–M5 mean together:** the sentence in `packages/capture-engine/src/config.ts` that the client
thresholds are "aligned to the SERVER usability gate" **cannot be true as written**, because the
server measures a contrast-stretched, median-denoised, lanczos3-resized, WebP-recompressed image and
the client holds a different one. The blur floor of 100 and the glare ceiling of 0.06 are
uncalibrated against any pipeline (`image.ts:72` says "corpus-tuned in H11" — H11 never ran). This is
the first thing to fix and it is fixed **on the server, in TypeScript, before any native code is
written**.

### 0.3 The nine defects the audit found, restated as work

| id | Defect | Evidence |
|---|---|---|
| F1 | `originalOfRecord` is a 1568px JPEG q80 derivative; all four `CapturedPage` image fields alias **one** object; the integrity hash covers the derivative | `CaptureNativeModule.swift:136-151`, `CaptureNativeModule.kt:111-128`, `nativeSystemScannerProvider.ts:44-54` |
| F2 | `SCANNER_MODULE_UNAVAILABLE` and `UNSUPPORTED_DEVICE` collapse to `PROVIDER_ERROR`; the driver is told "Something went wrong" instead of "connect to Wi-Fi once" | `nativeSystemScannerProvider.ts:88-92` vs `CaptureNativeModule.kt:70`, `swift:33` |
| F3 | Android `isSupported()` returns hardcoded `true/true/true`; `scannerModule` is never populated | `CaptureNativeModule.kt:47-50` |
| F4 | Pages 2..n are discarded silently; `maxPages:10` is requested and iOS ignores it | `hazmatCaptureModel.ts:36` |
| F5 | `integrityHash` means bytes on native and **the base64 string** on the JS fallback; nothing recomputes it | `expoImagePickerProvider.ts:54` vs `swift:139` |
| F6 | Seven rejection reasons are unreachable — no provider sets blur/glare/shadow/brightness/contrast/documentDetected; `coverageFraction: 1` is asserted | `nativeSystemScannerProvider.ts:46` |
| F7 | `smallTextBandCoverage` is `Σ(line heights)/imageHeight` — a ratio that grows with line count, not a coverage fraction; inert against its 0.02 floor | `swift:229-231`, `kotlin:163-164` |
| F8 | iOS fans **every page** out concurrently: N `UIGraphicsImageRenderer` bitmaps + N concurrent `.accurate` Vision passes. Android decodes full-resolution bitmaps with no `inSampleSize` and no `recycle()` | `swift:117-132`, `kotlin:111-116` |
| F9 | `cancel()` is dead code; on iOS it dismisses the VC without firing the delegate, so the promise would never settle. Rejected captures leak temp files | `swift:60-64`; `stageFile` runs only on the accepted path |

### 0.4 What CI does and does not check (verified against `.github/workflows/`)

- **Runs on every PR:** root `pnpm lint` (eslint, and `apps/driver` **is** in scope — root
  `eslint.config.js` does not ignore it), `lint:filesize`, `lint:funcsize`, `lint:tests`,
  `lint:comment-claims`, `lint:boundaries`, `lint:table-writers` (+ the schema-snapshot diff chained
  onto it), `lint:migrations`, `lint:rls`, `lint:migration-ordering`, `lint:upserts`, and 17 more in
  the `gates` job; `pnpm typecheck` + `pnpm build` in `typecheck-build`;
  `pnpm -r --filter '!api' --filter '!web' test` in `test-packages` — which is what runs
  **`packages/capture-engine` and `apps/driver` unit suites**.
- **Does NOT run on any PR:** `apps/driver`'s own stricter eslint config (`pnpm --filter
  @silvicom/driver lint`), `lint:tokens`, `lint:theme`, `lint:design` — zero occurrences of
  `filter @silvicom/driver` in `ci.yml`. **No Swift, Kotlin, Gradle or Xcode step exists in `ci.yml`
  at all.**
- **Compiles Kotlin only after merge:** `driver-android.yml` runs `expo prebuild --platform android`
  + a signed Gradle release build on push to `main` under `paths: apps/driver/**`, gated on CI green.
  So **a Kotlin compile error is caught after it is merged, not before.**
- **Compiles Swift nowhere.** Only on the owner's Mac.

This is the largest structural risk in a plan whose core work is native, and Phase 0 closes it.

---

## 1. Decisions

Each decision names the measurement that forced it. Numbers that are still to be derived say so and
name the step that derives them — no threshold in this document is invented.

**D-SCAN1 — One metric definition, computed at a fixed analysis scale.**
Forced by **M2** (1.7× swing from scale alone). Every implementation computes quality metrics on a
deterministic downscale of the luminance plane to `ANALYSIS_LONG_EDGE_PX = 1024`, never on "whatever
image is to hand". 1024 is derived, not chosen for taste: it is the largest power of two below the
`resolutionMinLongEdgePx` floor of 1200, so **an image that passes the resolution floor is always
downscaled and never upscaled** — upscaling invents information and would make the metric a
measurement of the resampler. An image below 1024 is not upscaled: metrics are reported `na` (the
resolution check has already failed it, and §5's rule is that `na` is never a silent pass).

**D-SCAN2 — Luminance is defined by formula, not by library.**
Forced by **M3**. `Y = round(0.2126·R + 0.7152·G + 0.0722·B)` on gamma-encoded sRGB, integer
arithmetic, computed by our own code in all three languages. `sharp.greyscale()` is *not* used in the
metric path. Rec.709 is the correct luma for sRGB primaries; the decisive property is that three
implementations agree, and a library default that no one can restate in Swift is not a definition.

**D-SCAN3 — The Laplacian is signed and unclamped.**
Forced by **M1**. The metric is the variance of the **int16 signed** response of the 4-neighbour
Laplacian over the D-SCAN1 plane, with a 1px border excluded. sharp's clamping throws away every
light-on-dark edge — half the edges on a document. The server moves onto the signed definition, which
means its floor of 100 no longer applies and is re-derived in Phase 5.

**D-SCAN4 — Metrics are measured on pre-enhancement bytes.**
Forced by **M5**. `usabilityGate` runs on the **raw downloaded bytes**, before `normalizeImage`.
`.normalise()` guarantees a maximum of 255, which makes a near-white fraction a measurement of the
stretch. On the device, metrics are measured on the retained original (D-SCAN6), never on a
derivative.

**D-SCAN5 — The analysis downscale is box (area) averaging.**
Forced by **M4** (lanczos3 manufactured 10% glare on an image whose true maximum was 235). Box
averaging has no ringing, no kernel parameters, and is the one resampler that can be written
identically in Swift, Kotlin and TypeScript in about fifteen lines each. It is used **only** for the
analysis plane; display/archive resizing keeps whatever each platform's scaler does.

**D-SCAN6 — The original of record is the bytes the scanner returned, unmodified.**
Fixes F1. Native writes the OS page to disk untouched, hashes **those** bytes, and returns it
separately from every derivative. `CapturedPage`'s four image fields stop aliasing one object.

**D-SCAN7 — Expected outcomes are values, not exceptions.**
Fixes F2 without depending on a bridge detail. `scan()` **resolves** with
`{ pages, cancelled, unavailable? }`; a promise rejection means only "something unforeseen happened"
→ `PROVIDER_ERROR`. Verified while writing this: on Android a Kotlin `CodedException` does reach JS
as a `CodedError` carrying `.code` (`expo-modules-core/android/src/main/cpp/Exceptions.cpp:59-67`
constructs it from the `ExpoModulesCore_CodedError` global installed in
`src/sweet/setUpJsLogger.fx.ts:62`); on iOS the equivalent construction happens inside the prebuilt
`ExpoModulesJSI` binary and **could not be confirmed from source**. Rather than ship a design that
rests on an unverified half, expected outcomes never travel as exceptions. The provider still reads
`e.code` defensively as a secondary path, with `PROVIDER_ERROR` as the stated fallback.

**D-SCAN8 — The metric implementation of record is pure TypeScript, and the server uses it directly.**
`packages/capture-engine/src/metrics.ts` exports `computeMetrics(luminance, width, height, cfg)` —
pure, zero-dependency, unit-tested in CI on Linux. `apps/api`'s `usabilityGate` **imports and calls
it** after decoding with sharp. Client/server parity therefore holds *by construction* rather than by
agreement, which is the failure mode §0.2 exposed. Only iOS and Android reimplement it, and they are
held to it by the fixture corpus (D-SCAN9).

**D-SCAN9 — Parity is a fixture corpus with expected values, and a gate.**
`packages/capture-engine/fixtures/` holds procedurally-generated PNGs (defined by a seeded generator
committed beside them, so a reviewer can regenerate rather than trust) plus, from Phase 0, real
truck-cab photographs. The TS reference produces `expected.json`. `lint:scanner-parity` fails when
the reference drifts from `expected.json` without an explicit re-baseline. Native tests (XCTest /
JUnit) read the same fixtures and must match within a stated tolerance.

**D-SCAN10 — Thresholds are shadow-measured before they gate anything.**
No threshold in this plan is set by argument. Every new metric ships first in **shadow mode**:
computed, recorded in telemetry, `na` in the gate. Phase 5 derives each floor from the recorded
distribution over the corpus and real captures, then flips it to enforcing in a signed config
version. This is the direct answer to `config.ts`'s own rule against inventing numbers.

**D-SCAN11 — Three outputs, and the original uploads on an unmetered connection.**
ORIGINAL (untouched, evidentiary), ARCHIVE (human-readable: perspective/orientation, white balance,
illumination normalisation, gentle sharpening, colour preserved), MACHINE (grayscale, local contrast,
denoise — what extraction reads). Both storage paths are computed **at registration**, so nothing
ever UPDATEs the insert-only evidence row. The ARCHIVE/MACHINE derivative uploads immediately; the
ORIGINAL is staged and uploaded when `NetInfo` reports an unmetered connection, using the outbox
machinery that already exists. See §6 Q1 for the retention rule and the fallback if the owner rules
otherwise.

**D-SCAN13 — the device session moves to the END of the programme (owner ruling, 2026-09-07).**
Step 0.1 was written as a prerequisite: answer "has the native provider ever run on a device?" before
building on it. The owner has ruled otherwise — build the programme out, then connect a phone to the
MacBook and test the scanner once, against the finished thing. That is a legitimate trade and it is
recorded here rather than quietly followed, because it inverts a prerequisite this document states.

What it costs, stated plainly so nobody rediscovers it: **every native change from Phase 1 onward
ships without on-device verification until that session happens.** CI compiles the Kotlin (Step 0.4)
and nothing compiles the Swift, so "it builds" is the strongest claim available for months of work.
The mitigations, which are now obligations rather than nice-to-haves:

  · Every step that touches native code carries an explicit **"owed on device"** line in its PR, and
    those lines accumulate into the §8 log. The device session's agenda IS that list.
  · Anything that CAN be proven without hardware MUST be — pure logic lifted out of the native layer,
    faked-native-module tests, and the fixture corpus doing the work a phone would otherwise do.
  · Phase 2 (pure TypeScript + server) is fully verifiable today and is therefore not affected.
  · §6 Q5 stays open for the whole programme. If the answer turns out to be "the native provider has
    never run", the Phase 1 and Phase 3 native work will not have been exercised by anybody, and the
    device session becomes a first integration rather than a confirmation. Budget it that way.

**D-SCAN12 — v2 RawCapture is not scheduled. It is gated on a number.**
Phase 7 opens only if Phase 5's telemetry shows a measured trigger crossed: re-shoot rate, or
server-backstop rejections of client-accepted pages. DCE §3 already frames v2 as "built only if
measured-needed"; this plan supplies the measurement.

---

## 2. The architecture this plan produces

```
 app/hazmat/capture.tsx · (later) app/documents/*        ← ONE entry, profile-parameterised
        │
 packages/capture-engine   (pure, zero-dependency, runs in CI on Linux)
   contracts.ts   + originalOfRecord separate from derivatives (D-SCAN6)
   config.ts      + analysis scale, archiveFacing profile, document profiles
   metrics.ts     ★ NEW — THE definition of blur/glare/shadow/brightness/contrast (D-SCAN8)
   gate.ts        unchanged in shape: it already reads exactly these fields
   provider.ts    unchanged
   fixtures/      ★ NEW — corpus + expected.json (D-SCAN9)
        │
        ├───────────────────────────────► apps/api usabilityGate  — calls metrics.ts (D-SCAN8)
        │                                  measured on RAW bytes (D-SCAN4)
        ▼
 apps/driver/modules/capture-native   (Expo module, New Arch)
   scan()      → OS scanner; returns ORIGINAL bytes untouched + {cancelled, unavailable} (D-SCAN6/7)
   measure()   → ImageMetrics from the D-SCAN1..5 plane          ← Phase 3
   enhance()   → ARCHIVE + MACHINE derivatives                    ← Phase 6
   recognize() → OCR legibility signal (exists; F7 repaired)
        │
   ┌────┴──────────────┐
 iOS Swift         Android Kotlin      — same algorithm, same shape, held by the fixture corpus
```

No C++, no OpenCV, no ML in this plan. §7 states exactly what evidence would justify each.

---

## 3. Execution protocol

### 3.1 Resume ritual (a fresh session starts here)

1. Read this document top to bottom, then `DOCUMENT-CAPTURE-ENGINE.md`, then root `CLAUDE.md` and
   the `CLAUDE.md` of every package the step touches. **`apps/driver` has no CLAUDE.md** — its
   conventions are `apps/driver/DESIGN.md` plus the three local gates in §3.3.
2. Establish reality: `git log --oneline -15`, `git branch --show-current`, `pnpm verify:live`.
3. Find the first §4 step not marked **DONE**. Check its prerequisites against §6. A missing
   prerequisite means run the fallback written next to it — it never means guess.
4. One step per branch (`claude/<topic>`), PR to `main`, merge after CI. `main` is branch-protected
   (required check `build`); there is no other path.
5. When a step ships, append a dated line to §8. **Do not mark table rows** — parallel PRs editing
   adjacent rows conflict every time.

### 3.2 Migration discipline (binding, and it shapes the phase boundaries)

A merge is **served ~2m44s before its migration is applied**. So `lint:migration-ordering` requires a
column and its first reader to ship in **two separate merges**. Phase 4 is therefore split into
4a (migration only, no reader) and 4b (readers), and they must not be combined. Migration numbers are
**never pinned in advance** — next-numbered at execution; the head at the time of writing is `0325`.
Every new column added by this plan is **nullable**: `registerDocument` uses
`.upsert(row, { onConflict: "id", ignoreDuplicates: true })`, and `lint:upserts` exists because
Postgres evaluates NOT NULL before conflict arbitration.

### 3.3 Gates each step must run before it is called done

Always: `pnpm typecheck && pnpm lint && pnpm test`.
Additionally, by what the step touches:

| Touches | Also run |
|---|---|
| any `apps/driver` file | `pnpm --filter @silvicom/driver lint` **and** `lint:tokens` `lint:theme` `lint:design` — **none of these run in CI**, so they are the author's responsibility every time |
| a new or changed test file | `pnpm lint:tests` (a test its runner never collects is not a test) |
| a comment claiming coverage | `pnpm lint:comment-claims` — the comment must quote a real `it(...)`/`describe(...)` title verbatim |
| a migration | `pnpm lint:migrations && pnpm lint:migration-ordering && pnpm lint:rls && pnpm lint:table-writers` (the last regenerates `supabase/schema.generated.sql`; **commit the regenerated file**) |
| a new file over 450 lines | `pnpm lint:filesize` warns at 450 and fails at 500; function budget is 200 in api services |
| a cross-package import | `pnpm lint:boundaries` |
| **any Swift or Kotlin** | see 3.4 — CI cannot help you |

### 3.4 Native verification, since CI does not do it

**This is a required step of every phase that touches native code, not advice.**

1. **Android, before the PR:** `cd apps/driver && pnpm exec expo prebuild --platform android
   --no-install --clean && (cd android && ./gradlew :capture-native:assembleDebug)`. This is the same
   toolchain `driver-android.yml` runs post-merge, brought forward by hand.
2. **iOS, before the PR:** `cd apps/driver && pnpm exec expo prebuild --platform ios --no-install &&
   pnpm run ios` on the Mac, or at minimum `xcodebuild -workspace ios/FuelGuardDriver.xcworkspace
   -scheme FuelGuardDriver -sdk iphonesimulator build`.
2b. **Android metric parity now runs in CI**, so item 1's job also fails on a Kotlin metric that
   drifts: `native-android` runs `:capture-native:testDebugUnitTest` after `assembleDebug`.
   `CaptureMetrics.kt` imports nothing — not even `android.graphics` — so it is a plain JVM test with
   no emulator. Run it locally the same way. **This is the asymmetry to keep in mind:** Android's port
   is held by machinery, iOS's by item 3 below and by whoever remembers to run it.
3. **iOS metric parity, on every change to `CaptureMetrics.swift` or `CaptureImageDecode.swift`:**
   `apps/driver/modules/capture-native/tests/ios/run-metrics-parity.sh`. It compiles those two files
   for macOS with plain `swiftc` — no Xcode project, no simulator, about a second — and holds them to
   `fixtures/expected.json` over all 24 fixtures. It is deliberately **not** a `lint:*` script: root
   `CLAUDE.md` says a gate in `package.json` and in neither CI list is not a gate, and this one cannot
   run on Linux. So it lives here, with items 1 and 2, as the author's responsibility.
4. **Bump `apps/driver/runtime-version.json`** on every native change. An OTA update is only served
   to a binary whose runtime version matches; forgetting this ships JavaScript to an app that lacks
   the native code it calls. `driver-ota.yml` compares fingerprints, but the bump is manual.
5. **Step 0.4 adds a PR-time Android compile job** so that from Phase 1 onward, item 1 is enforced
   rather than remembered.

Reproducing the §0.2 probes: they are plain `node` scripts run from `apps/api` (which owns the
`sharp` dependency), using `sharp(buf,{raw:{width,height,channels:3}})` to build deterministic PNGs.
Step 0.2 commits them as a real test file so they never have to be retyped.

---

## 4. The phases

Seven phases. Each is independently shippable and depends only on phases before it. No phase leaves
the app in a worse state than it found it, and no phase ships a number nobody measured.

---

### PHASE 0 — Ground truth and the harness (no product behaviour changes)

*Why first: everything after this rests on facts we do not yet have, and on a CI that cannot compile
the language most of this plan is written in.*

**Step 0.1 — Answer the one question the repository cannot.** *(DEFERRED to the end of the programme by D-SCAN13. Its fixture half — the printable calibration targets and the PII rule — SHIPPED 2026-09-07; what remains is the session itself.)*
*Problem:* `RELEASE-GATE.md` Gate C is unrun and unsigned, and `DRIVER-APP-BUILD-STATUS.md` still
lists "build the native module" as owed. Nothing in the tree establishes that a driver has ever
completed a scan through `capture-native` rather than through the `expo-image-picker` fallback. Every
later estimate depends on the answer.
*Build:* nothing. This is a device session on the Mac.
*Verify:* install a dev build on one iPhone and one min-spec Android; open More → Hazmat checks →
Capture BOL; confirm from the returned page's `metadata.providerId` (log it, temporarily) whether the
provider was `capture.native.system_scanner` or `capture.js.expo_image_picker`. Then run the two
DCE-0 checks Gate C names: a network capture during a scan **and** an OCR call, asserting ML Kit
makes no outbound request (BOLs are PII); and OCR latency on the min-spec Android for a dense page.
*Done-when:* Gate C in `RELEASE-GATE.md` is signed with a date and the three results, and §8 records
which provider actually ran. **If the native provider has never run, Phase 1 gains a step to make it
run before anything else is built on it.**

**Step 0.2 — Commit the probes as tests.**
*Problem:* §0.2's five measurements exist only in this document. A future change to sharp, to
`normalizeImage`, or to the metric definition must not silently invalidate them.
*Build:* `apps/api/src/modules/hazmat/hazmatExtraction/imageSemantics.test.ts` — five cases
asserting M1 (clamping), M2 (scale dependence in the stated direction), M3 (the three greyscale
coefficients), M4 (lanczos3 vs mitchell near-white counts), M5 (the normalize-pipeline inflation).
*Verify:* `pnpm --filter @silvicom/api test`; `pnpm lint:tests`. Prove each case can fail by mutating
the assertion, not by trusting a green run.
*Done-when:* the five properties are pinned by named tests, and this document's §0.2 cites their
titles.

**Step 0.3 — The fixture corpus and its generator.**
*Build:* `packages/capture-engine/fixtures/generate.mjs` — a seeded, dependency-free PNG writer (raw
zlib via `node:zlib`, ~80 lines) producing ~24 synthetic pages across the axes that matter: sharp /
soft / motion-blurred; even / side-lit / hand-shadowed; no-glare / specular-patch / blown; high /
low contrast; portrait / landscape; dense / sparse text. Commit both the generator and its output —
the generator is what makes the fixtures reviewable, the output is what makes the tests
deterministic across Node versions.
*Verify:* regenerating produces byte-identical files (`git diff --exit-code`).
*Done-when:* `fixtures/` exists, regenerates identically, and each fixture's file name states the
condition it encodes.

**Step 0.4 — Give CI a native compile.**
*Problem:* §0.4 — zero Swift/Kotlin/Gradle steps in `ci.yml`; Kotlin compiles only after merge, Swift
never. This plan is mostly native.
*Build:* a `native-android` job in `.github/workflows/ci.yml` running `expo prebuild --platform
android --no-install --clean` then `./gradlew :capture-native:assembleDebug` — module only, not the
signed app, so it needs no secrets. Add it to the `build` job's `needs:` list. Also add
`pnpm --filter @silvicom/driver lint` and the three driver gates to the `gates` job, since they exist
and have never run in CI.
*Verify:* push a deliberate Kotlin syntax error on a scratch branch and confirm the job goes red;
revert. **A gate that has not been seen to fail is not a gate.**
*Done-when:* CI compiles the native module on every PR. iOS stays a Mac step and §3.4 stays binding —
say that in the job's comment rather than implying coverage that does not exist.
*Note:* workflow-file changes and the lint gate they run belong in the **same PR** (see
`cannot-push-workflow-file-changes` — pushing workflow changes works again since 2026-08-31).

---

### PHASE 1 — Honest failures and no lost pages (no new metrics; nothing native yet except F8/F9)

*Why here: these are the defects that mislead a driver today, they need no new measurement, and they
are cheap. F8 is a crash risk and should not wait behind a metric contract.*

**Step 1.1 — Expected outcomes stop being exceptions (F2, F3; D-SCAN7).**
*Build:* extend `NativeScanResult` with `unavailable?: { reason: RejectionReason; detail?: string }`.
Kotlin: replace the `CodedScannerException("SCANNER_MODULE_UNAVAILABLE")` throw with a resolved
`unavailable` value; make `isSupported()` actually call
`GmsDocumentScanning.getClient(opts).getStartScanIntent(activity)` behind a cheap availability probe
and populate `scannerModule`. Swift: same for the `VNDocumentCameraViewController.isSupported` guard.
`nativeSystemScannerProvider.scan()` maps `unavailable` straight to `{ ok: false, reason }`, and in
its `catch` reads `(e as {code?: string}).code` against the `RejectionReason` union as a **secondary**
path with `PROVIDER_ERROR` as the stated fallback.
*Verify:* unit tests in `apps/driver/tests/` over a faked native module for each of the five
outcomes; §3.4 native builds; on-device, an Android with Play Services disabled must show *"Scanner
isn't ready on this device — connect to Wi-Fi once, then retake."*
*Done-when:* every `RejectionReason` the native layer can produce reaches `REJECTION_COPY` intact.

**Step 1.2 — Multi-page (F4).**
*Problem:* `hazmatCaptureModel.ts:36` takes `pages[0]`; a 3-page BOL uploads one page silently — the
exact case the §12.3 "3-page BOL < 1.5 MB" DoD is written for.
*Build:* `decideCapture` returns **all** pages with a per-page verdict
(`{ accepted: CapturedPage[]; rejected: Array<{page, reasons}> }`). `buildCapturePayload` becomes
`buildCapturePayloads` producing one `register` per page with `page: n`. **One outbox record carries
all pages** — `outbox.file_uris` is already a JSON array (`db.ts` SCHEMA) and the handler already
reads `record.fileUris`; the handler loops register+upload per page and calls `submit` **once, after
the last page**. Splitting into N records would submit after page 1 and start extraction against an
incomplete load. The handler's existing header comment ("The whole capture is ONE queued item") stays
true, which is why this shape is correct rather than merely convenient.
*Server:* no change. `MAX_BOL_PAGES = 10` is already enforced at registration and is already
replay-safe (`.neq("id", req.id)`); storage paths are keyed by document id so pages cannot collide.
*iOS:* `maxPages` is genuinely unsupported by `VNDocumentCameraViewController` — do not pretend.
Enforce the cap in the provider after the scan returns, and reject the surplus with a named reason
rather than dropping it.
*Verify:* extend `apps/driver/tests/hazmat-capture-model.test.ts` with a mixed 3-page scan where page
2 fails the gate; assert the payloads, the page numbers, and that submit is last. Prove the test can
fail by mutating `page: n` to `page: 1`.
*Done-when:* a 3-page BOL registers three documents and submits once; a partially-rejected scan tells
the driver **which page** to re-shoot.

**Step 1.3 — One meaning for the integrity hash (F5).**
*Build:* `expoImagePickerProvider.ts:54` hashes bytes, not the base64 string — read the file back with
`new File(uri).arrayBuffer()` and digest that. Same for `webFileProvider`. Server: `registerDocument`
recomputes sha256 over the uploaded object and refuses a mismatch. Because the upload happens **after**
registration, the check belongs at submit time (`meHazmat.ts` submit route already downloads nothing —
it counts rows), so verify in `orchestrate.ts` where the bytes are already in hand
(`orchestrate.ts:110`), and fail the run with a named reason rather than extracting from bytes whose
provenance does not check out.
*Verify:* an `apps/api` test that a tampered object fails the run with the named reason; a driver test
that the JS-fallback hash equals the native hash for identical bytes.
*Done-when:* `integrityHash` means the same thing on all three providers and something verifies it.

**Step 1.4 — The two memory hazards and the leaks (F8, F9).**
*Build:* iOS — bound `ImagePipeline.process` concurrency to 2 with a `DispatchSemaphore`, and run OCR
sequentially after the resize rather than N concurrent `.accurate` Vision requests. Android — decode
with `BitmapFactory.Options.inSampleSize` computed from the target long edge, and `recycle()` the
intermediate. Both — delete the temp file when the page is rejected; either implement `cancel()`
correctly (iOS: settle the promise from the dismissal completion) or delete it from the contract.
*Verify:* §3.4 native builds; on-device, a 10-page scan on the min-spec Android completes without an
OOM and the memory graph on iOS stays flat. Record both in §8 — this is the step whose success is a
measurement, not a green build.
*Done-when:* a 10-page scan completes on min-spec hardware, and a rejected capture leaves no file
behind.

---

### PHASE 2 — The metric contract, in TypeScript only

*Why before native: the definition must exist, be tested, and be adopted by the server before two
platforms are asked to reimplement it. Nothing in this phase touches a phone.*

**Step 2.1 — `metrics.ts`, the implementation of record (D-SCAN1..5, D-SCAN8).**
*Build:* `packages/capture-engine/src/metrics.ts`, pure and dependency-free:
- `toLuminance(rgb, w, h) → Uint8Array` — D-SCAN2's integer Rec.709 formula.
- `boxDownscale(plane, w, h, targetLongEdge) → {plane, w, h}` — D-SCAN5, area averaging, no upscale.
- `computeMetrics(plane, w, h) → ImageMetrics` — signed unclamped Laplacian variance (D-SCAN3, 1px
  border excluded), near-white fraction (glare), mean brightness (0..1), RMS contrast (0..1),
  illumination range via a coarse tiled background estimate (shadow).
- `ANALYSIS_LONG_EDGE_PX = 1024` exported from `config.ts` as part of `CaptureConfig`, so it is
  versioned and signed like every other number.
Every function documents **why** in this repo's register, citing M1–M5 by name.
*Verify:* unit tests over the Step 0.3 fixtures asserting ordering properties that cannot be
satisfied by a stub — sharp > soft > motion-blurred on blur; blown > specular > clean on glare; the
side-lit fixture's shadow range above the evenly-lit one's. Prove each fails by mutating the metric.
Then generate `fixtures/expected.json`.
*Done-when:* one file defines every metric, `expected.json` exists, and `pnpm test` covers it on
Linux with no native code.

**Step 2.2 — The parity gate (D-SCAN9).**
*Build:* `scripts/check-scanner-parity.mjs` — runs the reference over the corpus and diffs against
`expected.json`; a change requires an explicit re-baseline commit. Wire it into `ci.yml`'s `gates`
job by name, add its `"//lint:scanner-parity"` comment to root `package.json` explaining what it
protects, and add `--self-test`. **Per root `CLAUDE.md`: a gate in `package.json` and in neither CI
list is not a gate.**
*Verify:* `--self-test` proves the detector fires; a deliberate metric change goes red.
*Done-when:* the metric definition cannot drift silently.

**Step 2.3 — The server moves onto the contract (D-SCAN4, D-SCAN8).**
*Build:* `apps/api` takes a dependency on `@silvicom/capture-engine`. `usabilityGate` decodes with
sharp to **raw RGB** (`.raw().toBuffer()`, no `.greyscale()`) and calls `computeMetrics`. In
`orchestrate.ts:107-115`, the gate runs on `raw` — the downloaded bytes — and `normalizeImage`
continues to produce what the model reads. `IMAGE_NORMALIZER_VERSION` is **not** bumped (the
normalizer is unchanged); a new `USABILITY_GATE_VERSION` is introduced and recorded, because the
gate's meaning has changed and a verdict must stay reproducible.
*Thresholds:* the existing `DEFAULT_USABILITY` numbers (1200 / 100 / 0.06) **no longer apply** —
100 was a clamped-Laplacian floor at an unstated scale. Under D-SCAN10 the blur and glare checks ship
**recording-only** in this step: measured, logged on the run, not rejecting. Only `minLongEdgePx`
keeps enforcing, because resolution is scale-free and its floor was never in doubt.
*Verify:* `pnpm --filter @silvicom/api test` — rewrite `image.test.ts`'s four cases against the new
definition; `pnpm lint:boundaries` (new cross-package import); `pnpm lint:comment-claims`.
*Done-when:* client and server would compute the same number from the same bytes, and the server
records what it measures without rejecting on an underived floor.

---

### PHASE 3 — Native measurement

*Prerequisite: Phase 2 complete, and Step 0.4's CI job green. Prerequisite from §6 Q3: none — this
phase adds no dependency.*

**Step 3.1 — `measure()` on iOS.**
*Build:* a new `AsyncFunction("measure")` taking a file URI. Render the image into an 8-bit RGBA
`CGContext` (deterministic, no colour-management surprises), apply D-SCAN2's formula, box-downscale
per D-SCAN5, compute per D-SCAN3. **Plain Swift, no Accelerate** — the point is a loop a reviewer can
line up against the TypeScript. vImage is an optimisation for later, and only if measured slow.
*Verify:* an XCTest reading the Step 0.3 fixtures from the bundle, asserting each metric matches
`expected.json` within tolerance (**±2% relative on blur, ±0.002 absolute on the fractions** —
stated here so the first implementer does not choose it under pressure; re-derived in §8 if the
first real run shows it is wrong for a stated reason). §3.4 iOS build.
*Done-when:* iOS reproduces the reference on every fixture.

**Step 3.2 — `measure()` on Android.**
*Build:* the same algorithm in Kotlin from `Bitmap.getPixels` into an `IntArray`, `inSampleSize` for
the initial decode. Same structure, same variable names as the Swift — divergence between them is the
thing the corpus exists to catch.
*Verify:* a JUnit test over the same fixtures with the same tolerance; the Step 0.4 CI job.
*Done-when:* Android reproduces the reference on every fixture, and iOS and Android agree with each
other within tolerance.

**Step 3.3 — Wire measurement into the providers, in shadow mode (D-SCAN10).**
*Build:* both providers call `measure()` on the **original** (available after Phase 4; until then, on
the returned page — and say so in the comment rather than implying otherwise) and populate
`ImageMetrics`. **`gate.ts` needs no change: it already reads exactly these fields and already treats
absent ones as `na`.** The config ships the new floors as `null`, which the gate must read as `na`;
add that case and a test for it, because a `null` silently coerced to `0` would pass everything.
*Also fix F7 here:* `smallTextBandCoverage` becomes a true coverage fraction (union of the
smallest-quartile boxes over document area) and `textCoverageFraction` unions rather than sums, on
both platforms. Its floor drops to `null` (shadow) until Phase 5 re-derives it — the current 0.02 is
calibrated against a quantity that is being replaced.
*Verify:* `packages/capture-engine` tests for the `null`-floor `na` path; on-device, the recorded
metrics for a deliberately blurry page are visibly worse than for a sharp one.
*Done-when:* every capture records real blur, glare, shadow, brightness and contrast, and **rejects
on none of them yet**.

---

### PHASE 4 — The original of record

*Two merges, and they must not be combined — `lint:migration-ordering`, §3.2.*

**Step 4a — The migration, with no reader.**
*Build:* next-numbered migration adding to `hazmat_documents`, all nullable:
`archive_storage_path text`, `original_bytes int`, `archive_bytes int`, `capture_metrics jsonb`,
`analysis_config_version text`. Header states, on 0133's model, that the table is insert-only
evidence, that there is no backfill, that both storage paths are computed at registration so nothing
ever UPDATEs a row, and that RLS is unchanged (0092 already scopes by org + driver-own-load).
*Verify:* `pnpm lint:migrations && pnpm lint:migration-ordering && pnpm lint:rls && pnpm
lint:table-writers` — **and commit the regenerated `supabase/schema.generated.sql`**, which is the
check that hides inside `lint:table-writers`.
*Done-when:* merged, and `gh run list --workflow=migrate.yml` shows it applied. **Step 4b does not
start before that.**

**Step 4b — Three outputs end to end (F1, D-SCAN6, D-SCAN11).**
*Build:*
- Native `scan()` writes the OS page **unmodified**, hashes those bytes, and returns
  `{ original: {uri,width,height,bytes,mediaType,sha256}, derived: {...} }`.
- `contracts.ts`: `CapturedPage.originalOfRecord` stops aliasing `perspectiveCorrected` /
  `enhancedColor` / `enhancedGray`. On the v1 SystemScanner path `perspectiveCorrected` still equals
  the original (the OS corrected it) — that stays true and stays commented as the honest trade DCE §3
  describes.
- `registerDocument` computes **both** paths deterministically at registration
  (`{org}/{load}/{id}.orig.jpg`, `{org}/{load}/{id}.archive.webp`) and returns two signed upload URLs.
- The outbox handler uploads the ARCHIVE immediately and the ORIGINAL only when NetInfo reports an
  unmetered connection: a new `isUnmetered()` in `src/lib/connectivity.ts` reading
  `state.type === 'wifi' || state.details?.isConnectionExpensive === false`. A pending original is an
  ordinary staged file, so retry, replay-safety and the orphan sweep all already work.
- `stageFile` gains an index per artifact — it already takes one (`stageFile(uri, recordId, index)`).
*Verify:* driver tests for the metered/unmetered branch and for "original still pending after the
archive landed"; an `apps/api` test that both paths are returned and that registering twice is
idempotent; on-device, capture on cellular → archive uploads, original waits; join Wi-Fi → original
uploads exactly once.
*Done-when:* the evidentiary record is the bytes the scanner produced, and a driver on cellular does
not pay for it twice.

---

### PHASE 5 — Derive the thresholds, then enforce them

*This is where numbers are set, and the only place in this plan where that is allowed.*

**Step 5.1 — Telemetry (Phase 8 of the audit, brought forward because 5.2 cannot run without it).**
*Build:* populate `CaptureMetadata` for real — device model and OS version, pre-downscale capture
dimensions, `captureMs`, `processingMs`,
`scannerVersion`, auto-vs-manual, every metric score, and whether the driver re-shot. Written to the
`capture_metrics` column from 4a. **No new table, no new RLS surface, no `lint:table-producers`
obligation.** Collect nothing about the person: device class and timings only, per the audit's own
rule.
*Where device model and OS version come from, since this was checked rather than assumed:*
**`CaptureNative.isSupported()` returns them.** `expo-constants`' `platform.ios.model` and
`systemVersion` are marked `@deprecated — moved to expo-device`, and `expo-device` is **not** a
dependency; adding a native package for two strings when we already own a native module would be a
dependency for nothing. `Constants.deviceName` is *not* the answer either — it is the user-assigned
name ("Miki's iPhone"), which is exactly the personal data this step is written to avoid.
*Verify:* an `apps/api` test that the column round-trips; `expectOrgScoped` on any new read.
*Done-when:* every capture carries enough to answer "did the scanner get worse on this device?".

**Step 5.2 — Derive each floor from the distribution (D-SCAN10).**
*Build:* nothing yet. Gather: the Step 0.3 corpus plus the real captures Step 5.1 has been recording,
labelled accepted/re-shot. For each metric, choose the floor at the point that separates the labels,
and **write the derivation into the config file beside the number** — the value, the sample it came
from, and the date. Ship as a new signed `configVersion` (`capture-2026.NN.0`).
*Verify:* the corpus classifies correctly at the chosen floors; a deliberately blurry real photograph
is rejected before upload; a legitimate dim-cab photograph is not.
*Done-when:* every threshold in `config.ts` names the measurement that produced it, and
`capture.tsx:87`'s promise — *"The image is checked for quality before it uploads"* — is true for
blur, glare, shadow, brightness and contrast, not only resolution.

**Step 5.3 — Coverage stops being asserted (F6).**
*Build:* delete `coverageFraction: 1` from `nativeSystemScannerProvider.ts:46`. Either measure it (the
OS crop's area against the frame is not available — so it cannot be measured on the v1 path) or
report `na`. **Report `na`.** A number nobody measured is exactly what `config.ts` forbids, and `na`
is not a silent pass: it is a stated gap that the server backstop covers, and it is one of the
concrete signals feeding the Phase 7 decision.
*Done-when:* no invented number remains in the metric path.

**Step 5.4 — Wire the config verifier (F8 of the audit's list; `engine.ts:23`).**
*Build:* a real Ed25519 verifier over a pinned public key, and the remote fetch at app start. The
signing, monotonicity and fail-to-last-known-good machinery is already built and tested — only the
verifier and the fetch are missing. *Depends on §6 Q2.* Until Q2 is answered the code keeps the
reject-all verifier, which is safe and already labelled.
*Done-when:* a threshold can be retuned without an app release, which is DCE P1's entire purpose.

---

### PHASE 6 — Enhancement and profiles

**Step 6.1 — ARCHIVE and MACHINE derivatives (D-SCAN11).**
*Build:* add `enhance.archiveFacing` to `CaptureConfig` — DCE §4 specified it and the shipped type
omits it. Native `enhance(uri, profile)` produces: ARCHIVE (illumination normalisation from the same
tiled background estimate `metrics.ts` already computes, grey-world white balance, gentle
edge-preserving sharpen, **colour preserved**) and MACHINE (grayscale, local contrast, denoise).
*The hard constraint, stated because it is the one that can quietly destroy value:* trucking paper
carries signatures, coloured stamps, red hazmat marks, highlighter and handwritten corrections. The
archive profile is conservative and **never binarises**. Every enhancement step is versioned so a
verdict stays reproducible.
*Verify:* fixture tests asserting that a coloured stamp survives the archive profile with its hue
intact; that MACHINE improves OCR legibility metrics on the soft fixtures without improving them on
the blown ones (an enhancement that "improves" an unrecoverable page is inventing information).
*Done-when:* three outputs exist and each is fit for its own purpose.

**Step 6.2 — Document-type profiles.**
*Problem:* `hazmat/capture.tsx` hardcodes `kind: "bol"`, page 1, and creates a hazmat load. Every
document type the driver-documents feature needs would currently be a copy of that screen — the
workaround shape root `CLAUDE.md` names explicitly.
*Build:* a `DocumentProfile` in `config.ts` (expected aspect, colour preservation, sharpening,
contrast, auto-capture thresholds, page orientation, OCR mode) and a profile id threaded through
`scan()`. **Profiles are configuration; no trucking vocabulary enters the CV code.** The capture
screen takes a profile and a destination rather than hardcoding hazmat.
*Done-when:* adding "Registration" or "Maintenance invoice" is a config entry and a route, not a new
screen — which is the seam the documents feature the owner asked for is built on.

---

### PHASE 7 — The v2 decision, made with a number (D-SCAN12)

*Not scheduled. This phase opens only if Phase 5's telemetry crosses a trigger.*

**Triggers, any one of which opens it:** (a) re-shoot rate above a threshold set in Step 5.2 from the
observed distribution; (b) any material rate of server-backstop rejections of client-accepted pages —
which would mean the client gate is not seeing what the server sees, the exact failure §0.2 found;
(c) a fleet on de-Googled/enterprise-locked Android (§6 Q4), for which `GmsDocumentScanner` does not
exist at all and v2's OpenCV path is the only answer.

**If it opens, the order is:** custom viewfinder (AVFoundation / CameraX) → corner detection
(`VNDetectDocumentSegmentationRequest` on iOS, OpenCV contours on Android) → corner refinement →
temporal stabilisation → the auto-capture state machine
(`SEARCHING → DOCUMENT_DETECTED → ALIGNING → STABILIZING → READY → CAPTURING → PROCESSING → REVIEW`,
pure and unit-tested in `capture-engine`, no React Native import) → metric-driven guidance → a
Reanimated overlay on the UI thread.

**What this phase spends that today's costs nothing:** the OS scanner means zero JS-thread load, zero
bridge traffic, and zero frame processing during capture. That is a real asset, and v2 spends it.

**C++ and ML remain closed:** C++ opens only if Phases 3 and 6 show a *measured* divergence between
the Swift and Kotlin implementations that the fixture corpus cannot hold; ML opens only if v2's own
benchmark shows traditional CV plateauing on the hard cases. Neither is scheduled and neither should
be started on the strength of this document.

---

## 5. What is deliberately not in this plan

- **Replacing the camera stack.** No measurement supports it yet; Phase 7 is where that changes.
- **OpenCV, C++, TFLite, Core ML.** §7 states the evidence each would need.
- **`src/features/loads/stopCapture.ts`.** It is a second, ungated capture path (raw
  `expo-image-picker`, 1600px, q0.6) and it should come behind the provider seam — but it serves a
  different purpose (proof-of-work photos, not documents) and folding it in mid-plan would widen the
  blast radius of every phase. It is named here so it is not forgotten, and it belongs immediately
  after Phase 6.2, when profiles make it a configuration rather than a merge.
- **The documents surface itself** (list, upload, categories) and **driver performance/coaching**.
  This plan builds the scanner they stand on and, at 6.2, the seam they plug into.

---

## 6. Open questions — each with the decision the code takes today

**Q1 — How long is an ORIGINAL retained, and where? — ANSWERED, 2026-09-07 (owner ruling).**
*Candidates as put:* (a) upload always, keep forever — a VisionKit page is ~2-4 MB, so a 3-page BOL is
~12 MB per capture on a driver's cellular plan; (b) archive only, original on-device for N days;
(c) archive immediately, original deferred to an unmetered connection, retained per the evidence
rule. The code's default until the ruling was **(c)**, because the outbox already provides staging,
idempotent upload and retry, and `@react-native-community/netinfo` is already a dependency.

**The ruling, in two parts, because they turned out to be separable:**

  · **Retention: the ORIGINAL is kept as long as the ARCHIVE.** No expiry window, no second
    lifecycle. So (c) stands unchanged as the *delivery* rule — archive now, original on an unmetered
    connection — and there is no deletion job to build. The cost is ~3× per page for ever, which is
    exactly why `original_bytes` / `archive_bytes` shipped in 4a: it is now measurable rather than
    discovered. The 375-day floor in 49 CFR §172.201(e) for a hazmat shipping paper is a *floor*, and
    keeping-for-ever clears it without anybody having to be right about the CFR text.
  · **`hazmat_documents` JOINS `RETENTION_FORBIDDEN`.** This is about deleting ROWS, and it is
    separable from the bytes question: dropping original bytes while keeping the row and the archive
    would have been a storage lifecycle, not a row deletion. Measured while asking: the table was in
    **neither** `RETENTION_FORBIDDEN` nor `RETENTION_RULES` — neither pinned nor pruned, simply
    growing — while `documents`, `certifications`, `qualification_records` and `dq_exports` were all
    pinned. Root `CLAUDE.md` already calls it insert-only evidence and 0092 already makes it
    immutable; the pin makes that machine-enforced, so no future retention rule can prune the row a
    hazmat verdict cites. It ships as its own small merge (one entry in
    `apps/api/src/modules/org/dataRetention.ts` plus its guard test in `dataRetention.test.ts`) —
    independent of Phase 4's columns, and not folded into 4b, whose blast radius is large enough.

**Q1 no longer blocks 4b.**

**Q2 — Where does the config signing key live and who may sign?**
Blocks Step 5.4 only. *Until answered:* `engine.ts` keeps the reject-all verifier and the bundled
signed default — safe, already labelled `TODO(Slice E)`, and it means the gate can never be weakened
remotely. *Recommendation:* the key lives where the OTA code-signing key lives (`certs/`, public
committed, private on the server — decision D-S7), because the trust model is identical and a second
key-management story is a second thing to get wrong.

**Q3 — Is the fixture tolerance in Step 3.1 right?**
±2% relative on blur and ±0.002 absolute on the fractions are stated so the first implementer does
not pick a number under pressure. They are a starting point derived from float-vs-integer rounding
across three languages, **not a measurement**. If the first real implementation misses them, the
correct response is to record why in §8 and re-derive — never to widen the tolerance to make a run
green.

**Q4 — Are there de-Googled or enterprise-locked Android devices in the fleet?**
Decides how much Step 1.1 is worth and is trigger (c) for Phase 7. Nothing in the repository records
the device population. *Until answered:* Step 1.1 ships anyway (it is cheap and it is correct
regardless), and Phase 7 does not open on this trigger.

**Q5 — Has the native provider ever run on a device? — ALL BUT ANSWERED, 2026-09-07, and the answer
is no.**
Step 0.1 was to answer it on a device. It did not have to be: production answers it directly.
Measured against the linked Supabase project on 2026-09-07, while checking whether 0326's columns
held anything:

```
loads: 0   documents: 0   runs: 0   driver_captures (capture_mode not null): 0
```

**No hazmat load, document or run has ever been recorded in production, by any provider.** So the
question was never "native or `expo-image-picker`" — it is that *no capture has ever completed at
all*. The one caveat, stated so the claim is not stronger than the measurement: a capture could in
principle have been made and never drained from the outbox, or made against a different backend —
but this repository is configured against exactly one Supabase project, which is production, so a
dev build's capture would have landed here too.

What follows from it, and it is the whole reason this is recorded rather than noted:

  · **The device session is a first integration, not a confirmation.** D-SCAN13 already said to
    budget it that way *if* the answer turned out to be no. It is no. §5 of
    `HANDOFF-2026-09-07-SCANNER.md` is sixteen owed checks against code no user has ever exercised.
  · **Phase 4 has no production data to regress.** The table is empty, which is why 0327 could drop
    a column outright rather than perform a rename dance.
  · **Gate C in `RELEASE-GATE.md` can still only be signed on a device** — this measurement says the
    provider has not run, and cannot say it works.

---

## 7. Risk register

| Risk | Why it is real here | Mitigation in this plan |
|---|---|---|
| Native code merges without compiling | §0.4: zero native steps in `ci.yml`; Kotlin compiles post-merge, Swift never | Step 0.4 adds a PR-time Android compile; §3.4 makes the iOS build a required manual step of every native PR |
| A threshold gets invented under deadline pressure | It has already happened — `image.ts:72` says "corpus-tuned in H11"; H11 never ran, and 100/0.06 have gated production since | D-SCAN10: every metric ships in shadow mode; Step 5.2 derives each floor from a labelled distribution and records the derivation beside the number |
| The three implementations drift | Three languages, one definition, and nothing today compares any two | D-SCAN8 (the server uses the TS reference directly, so only two reimplementations exist) + D-SCAN9 (fixture corpus + `lint:scanner-parity`) |
| A column ships with its reader and the app 500s for ~3 minutes | Measured on #430: 9m10s of 500s; the window is now 2m44s, which is *too short to watch* | §3.2: Phase 4 is split into 4a and 4b, and §4 says they must not be combined |
| Enhancement destroys evidence | Trucking paper carries signatures, coloured stamps, red hazmat marks | Step 6.1's constraint: conservative, never binarise, colour preserved, fixture tests asserting a stamp's hue survives |
| Storage cost grows silently with three outputs | ~3× per page before any deduplication | Q1 decides retention before Phase 4b ships; `original_bytes`/`archive_bytes` from 4a make the cost measurable rather than discovered |
| The plan drifts from the tree between sessions | This document is the memory; the chat is not | §3.1 resume ritual + §8 dated progress log (append lines; never edit table rows — parallel PRs conflict on those every time) |

---

## 8. Progress log

Append a dated line when a step ships. Do not mark table rows.

- **2026-09-07** — **Step 3.3b SHIPPED — PHASE 3 COMPLETE.** Both providers now call `measure()` and
  every capture records real blur, glare, shadow, brightness and contrast, **rejecting on none of
  them**. F7 is fixed on both platforms in the same merge that retires the two floors aimed at the
  quantities it replaced.
  · **F7 has ONE definition**, `packages/capture-engine/src/textCoverage.ts`, with Swift and Kotlin
    transliterations held to a new `fixtures/textBoxes.json` — twelve hand-built box sets, each
    naming the mistake it exists to catch (overlap counted twice, a nested box counted at all, a
    shared edge counted, the gap between two boxes filled in, a box hanging off the page unclipped,
    a degenerate box, a realistic fine-print page, and the same page with every line reported twice).
    A second fixture file rather than a row in `expected.json` because `textCoverage.ts` consumes OCR
    OUTPUT, and no synthetic PNG produces OCR output without an OCR engine, which is a device.
    **Both ports are exact: worst deviation 0.0 against a 1e-9 tolerance.** Android's runs in CI.
  · The file records what the OLD implementation would have answered per case, and a test asserts
    that **every case except `empty` disagrees with it** — a corpus the old code would also have
    passed proves nothing about the change. The headline numbers: `duplicates` 0.25 union against
    **1.0** summed; `out-of-frame` 0.055 against **0.33**; `fine-print-page-doubled` unmoved at
    0.3888 where the sum grew to 0.5088.
  · **A measurement that could not be taken leaves every field ABSENT, never zero.** The gate reads
    absent as `na`; a zeroed field is a real measurement of a catastrophic page, and the day Step 5.2
    turns the floors on that is a driver retaking a good photograph because a decode failed. The
    decision lives in `nativeScanOutcome.ts` — where a unit test reaches it with no device — not in
    the provider, which keeps the I/O.
  · Measurement is **sequential across pages**, not `Promise.all`: Step 1.4 bounded exactly this
    concurrency inside the native module, and ten simultaneous decodes driven from JavaScript would
    reopen an OOM path the module's own limit cannot see.
  · Runtime 1.0.5 → 1.0.6. `** BUILD SUCCEEDED **` (scheme CaptureNative); Gradle assemble + unit
    tests green.

- **2026-09-07 — two things measured during 3.3b that are worth not rediscovering.**
  · **`smallTextBandCoverage` is still sensitive to OCR verbosity, and by how much is now recorded.**
    The quartile is selected by COUNT (`max(1, n/4)`), so doubling the boxes doubles how many are
    selected even though the union no longer double-counts: 0.008 → 0.012, where the OLD metric went
    0.02 → 0.05. Better by roughly a factor of three, and **not immune**. This is a property of the
    definition the plan states, not a defect in the implementation — but Step 5.2 derives a floor
    from recorded values and needs to know. Pinned by a test that says so in its name.
  · **A test that passes can still be inert.** Removing the height tie-break from the quartile sort
    did NOT fail the TypeScript test written to catch it, because V8's sort is stable and the two
    orderings coincide. What caught it was the `equal-heights` case in the committed baseline, and
    the reversal assertions in the Swift and Kotlin suites — Swift's `sorted` is **not** stable. The
    TypeScript test now says this about itself rather than implying a strength it does not have.

- **2026-09-07 — mutation record for Step 3.3b**, four mutations, output read every time: the union
  reduced to a sum of areas (**5 cases fail**, including the baseline); the clipping to the page
  dropped (2 fail); the quartile tie-break removed (2 fail — see above for which, and which did not);
  a failed measurement zeroed rather than left absent (2 fail, one of them end-to-end at the gate).

- **2026-09-07 — OWED ON DEVICE, continuing the list** (D-SCAN13):
  14. A deliberately blurry page records a visibly worse `blurVariance` than a sharp one, and a
      glare-lit page a worse `glareFraction` — the plan's own Step 3.3 verification, and the only
      part of it that a laptop cannot do.
  15. Vision's `boundingBox` flip is right way up. iOS converts from a **bottom-left** normalised
      origin to top-left pixels next to the Vision call; a missed flip still produces plausible
      numbers on a page whose text is roughly symmetric vertically, which is most of them.
  16. `measure()` on a ten-page scan does not regress the memory ceiling Step 1.4 established, now
      that each page is decoded a second time.

- **2026-09-07** — **Step 3.3 is being shipped in TWO merges, and the order is a safety property.**
  3.3a (this one) retires the thresholds; 3.3b lands F7 and makes the providers produce the metrics.
  Backwards, the second merge would turn five uncalibrated floors into live gates for the ~3 minutes
  before the first landed — and `blurLaplacianVarMin: 100` is not merely uncalibrated, it is aimed at
  a quantity that no longer exists: D-SCAN3's Laplacian is signed where sharp's was half-rectified,
  and D-SCAN1 pins a scale that alone moved the same image between 4283.7 and 7299.9. Nothing has
  ever set `blurVariance` (audit finding F6), so retiring first is completely inert today, which is
  exactly what makes it the right order rather than a cautious one.

- **2026-09-07 — Step 3.3a SHIPPED**: `null` is a threshold's way of saying no number has been
  derived (D-SCAN10). `ShadowThreshold = number | null` in the config; `blurLaplacianVarMin`,
  `glareClippedFractionMax`, `shadowRangeMax`, `brightnessMeanRange` and `contrastRmsMin` are now
  `null` in the bundled default; the gate renders a retired threshold as `na`, which §5 already
  defines as never a silent pass. Three properties are pinned by tests rather than by intention:
  · A `null` floor with **ruinous** metrics (blur 0, glare 1, shadow 1, brightness 0, contrast 0)
    reports `na` and rejects nothing — and the SAME input against a config with those floors live
    produces all five rejections, so the `na` is the configuration and not a gate that has quietly
    lost the ability to reject. That second case is the one that stops this being a reassuring test
    which measures nothing.
  · `isEnforcing` is `!== null`, **not** truthiness. A floor DERIVED as zero — entirely plausible for
    `glareClippedFractionMax`, a fraction whose ideal value is none at all — keeps enforcing. `if
    (floor)` would have retired it by accident, which is a gate switching itself off with nobody
    editing a config.
  · `validateConfig` accepts an explicit `null` and **rejects a missing key**, tested through a real
    JSON round trip because that is the only place the two become distinguishable. Otherwise a signed
    remote override could switch off five gates by shipping a `gates` object that simply omits them,
    and the diff a reviewer saw would be a deletion — which §8's "a bad config can never WEAKEN the
    gate" exists to prevent.
  Not retired, and each for its own stated reason: `resolutionMinLongEdgePx` is the one image
  threshold that is scale-free; `overallAcceptScoreMin` retiring would mean "accept on no evidence";
  `coverageMinFraction` still enforces because nobody MEASURES coverage yet — the native provider
  asserts 1 — and it joins the list when Step 5.3 removes that assertion. The two OCR floors are
  typed as shadow thresholds but keep their numbers until 3.3b, which is the merge that replaces the
  quantities underneath them; nulling them earlier would relax a live gate for no reason yet.
  Mutation record: `isEnforcing` forced true (3 cases fail — including "accepts a good page", because
  coercion cuts both ways: a null MIN passes everything and a null MAX fails everything);
  `isEnforcing` by truthiness (the derived-zero case fails); `isShadowThreshold` accepting
  `undefined` (the missing-key case fails); control clean at 28 passing.

- **2026-09-07** — **Step 3.2 SHIPPED**: `measure()` on Android, and **iOS and Android are
  bit-identical**. `CaptureMetrics.kt` is the same transliteration as the Swift — same constant names,
  same values, same loop bounds in the same order, so the two ports diff against each other as well as
  against the TypeScript — with three ⚠-marked notes where Kotlin genuinely differs: `Byte` is SIGNED
  so every plane read masks with `0xFF`; `Math.round` (ties toward +∞, matching JS and Swift) rather
  than `kotlin.math.round` (ties to EVEN); and `sumSquares` must accumulate in a **Long**, because
  Kotlin's `Int` is 32-bit where Swift's is 64-bit and the Laplacian's total reaches ~10^12.
  Step 3.2's done-when is that the two agree with each other, so both harnesses now print the same
  three quantities at full `Double` precision, and they are **equal to the last digit**:
  worst blur `2.5815073644649034E-4%` relative / `4.624118082574569E-5` absolute, worst fraction
  `4.995090079340514E-7` — the same figures on both platforms, from two independent implementations.

- **2026-09-07 — Android's parity check runs in CI; iOS's does not, and that asymmetry is the point.**
  `CaptureMetrics.kt` imports nothing at all, so `CaptureMetricsParityTest` is a plain JVM test — no
  Robolectric, no emulator — and `native-android` now runs `:capture-native:testDebugUnitTest` after
  `assembleDebug`. Two findings on the way there, both worth keeping:
  · **`javax.imageio` does not exist on the Android unit-test classpath.** An Android library's tests
    compile against `android.jar`, which ships no ImageIO. So the fixtures are read by `FixturePng`, a
    test-only transliteration of the corpus's own `png.mjs` — the same answer that file's header gives
    for why the corpus owns its codec. It is as narrow as the original (colour type 2, depth 8, filter
    0, no interlace) and refuses anything else rather than half-reading it.
  · **`org.json` IS in `android.jar`**, so the mockable jar shadows a real `org.json` dependency and
    every call throws "not mocked". Gson is used instead, test-scope only: a library the platform does
    not ship cannot be shadowed.
  Also corrected on the way past: root `CLAUDE.md` said CI is **six** parallel jobs and omitted
  `native-android`, which #616 added — it says seven now, and says that there is no iOS job and why.

- **2026-09-07 — mutation record for Step 3.2**, six mutations, output read every time:
  the `0xFF` mask dropped from `LuminancePlane.at` (**all three tests fail** — the dedicated
  sign-mask case names it directly, which is a better message than "all 24 fixtures are wrong");
  `Math.round` → `kotlin.math.round` (**1.669% relative on blur — UNDER the 2% contract tolerance**,
  caught only by the exactness bound Step 3.1 added, and a divergence that could only ever appear on
  Android); `sumSquares` in Int rather than Long (blur off by 150%, and one fixture reports a
  **negative variance**, exactly as its ⚠ note predicts); `NEAR_WHITE` 250→249 (glare fails); a
  no-op reformat as a control (**PASSED, as it must**); and one attempt at the Int-overflow mutation
  that **did not compile** — a type mismatch, so nothing ran — which is the fourth time in this
  programme a mutation has broken syntax rather than behaviour. It was redone properly before being
  counted. The `Math.round` result is a third independent vindication of Step 3.1's finding: the
  declared corpus tolerance passes real, platform-specific definition errors.

- **2026-09-07 — OWED ON DEVICE, continuing the list** (D-SCAN13):
  11. `measure()` is reachable across the bridge on Android and resolves the seven keys it claims.
  12. `BitmapFactory` hands `CaptureImageDecode` the same pixels `FixturePng` hands the unit test.
      The CI test proves the arithmetic; the `Bitmap` path is untested, and `inPreferredConfig` being
      honoured (rather than a device preferring RGB_565) is the way it would differ.
  13. A full-resolution `measure()` decode does not OOM on the min-spec Android. `measure()`
      deliberately does **not** use `inSampleSize` — subsampling would change `longEdgePx` and the
      box-downscale's arithmetic, so a correct implementation would fail `expected.json` — and it is
      bounded instead by `MAX_PIXELS` and an immediate `recycle()`. That trade is stated in
      `CaptureImageDecode.kt`'s header and is a deviation from the Step 3.2 text.

- **2026-09-07** — **Step 3.1 SHIPPED**: `measure()` on iOS. `CaptureMetrics.swift` is a deliberate
  line-for-line transliteration of `metrics.ts` (same constant names, same values, same loop bounds,
  same order) with three ⚠-marked notes where Swift genuinely differs — `Math.round`'s tie rule vs
  `.rounded()`, Int rather than Double accumulators in the Laplacian, and `UInt8(...)` trapping where
  a `Uint8Array` write wraps. Decoding is separated into `CaptureImageDecode.swift` (8-bit RGBA
  `CGContext`, sRGB, explicit `bytesPerRow`) so the arithmetic imports nothing but Foundation.
  `measure(uri, analysisLongEdgePx)` takes the analysis scale from the signed config on every call and
  holds no native default, because a default is a second copy of a signed value that wins whenever a
  caller forgets. `** BUILD SUCCEEDED **` (scheme CaptureNative, iphonesimulator). Runtime 1.0.3 → 1.0.4.

- **2026-09-07 — deviation from the Step 3.1 text, taken deliberately.** The step asks for "an XCTest
  reading the fixtures from the bundle". A bundle needs an app target, an app target needs
  `apps/driver/ios` — which `expo prebuild` generates and `apps/driver/.gitignore:4` ignores, so an
  Xcode test target added there would be erased by the next `--clean` and would exist in nobody
  else's checkout. What is being tested is pure arithmetic over a byte array, so it needs none of
  that: `tests/ios/run-metrics-parity.sh` compiles the SAME two files for macOS with `swiftc` and runs
  the whole corpus in about a second. It sits outside the podspec's `ios/**` glob, and `pod install`
  was checked to confirm the module picks up the two new sources and NOT the harness. What the trade
  costs is on the device list below.

- **2026-09-07 — §6 Q3 ANSWERED, and the answer is that the tolerances could not see a typo.**
  Q3 asked whether ±2% relative on blur and ±0.002 absolute on the fractions are right. Measured:
  iOS reproduces the reference **exactly**. The worst deviation over 24 fixtures is 0.00026% on blur
  and 5.0e-7 on the fractions, and both are nothing but the rounding `expected.mjs` applies when it
  commits the file — the arithmetic agrees to the last count, because it is integer arithmetic on both
  sides. So the declared tolerances are ~7,700× looser than the noise floor.
  That is not academic. **Two deliberate definition errors PASSED at the declared tolerance**: the
  Rec.709 green coefficient changed 46871 → 46870 (a one-part-in-65536 typo), and the box-downscale's
  `round()` replaced by truncation — which reached 1.775% on blur, under the 2% line, and failed only
  one fixture on `shadowRange`. Both are exactly the class of bug this corpus exists to catch.
  The fix is **not** to move the declared tolerance, which stays as the cross-platform contract.
  `expected.json` now records `tolerance.baselineDecimals` (4 places on blur, 6 on the fractions —
  read by `expected.mjs`'s own `round()` calls rather than written twice), and the harness checks a
  second, strict bound derived from it: half a unit in the last committed place. Both mutations then
  fail as `EXACT`, and a genuine cross-platform disagreement still reports as a tolerance miss, so the
  two never arrive as the same sentence. Headroom on the strict bound is 1.1× — it is as tight as the
  committed file allows. `tests/expected.test.ts` gains a case keeping `baselineDecimals` honest
  against the values actually committed.
  **⚠ For Step 3.2:** if Kotlin cannot hit the exact bound, that is a finding to measure and record —
  Android decodes through `Bitmap`, which is a different path — not a reason to relax anything.

- **2026-09-07 — mutation record for Step 3.1**, since a green run proves nothing on its own. Eight
  mutations run, output read every time: luma coefficient off by one (**PASSED — the finding above**),
  `NEAR_WHITE` 250→249 (4 fixtures fail on `glareFraction`), `SHADOW_PERCENTILE` 0.9→0.85 (6 fail on
  `shadowRange`), a no-op edit to the Laplacian line as a control (**PASSED, as it must**), Laplacian
  centre −4→−3 (every fixture, up to 3074% off), box-downscale round→truncate (**PASSED — the second
  finding**), `bytesPerRow` left to Core Graphics (every fixture, reported as DECODE), and RGBA→ARGB
  channel order (every fixture, DECODE digest mismatch). After the strict bound landed, the two that
  had passed were re-run and both fail. Worth keeping: the decode stage is checked FIRST, by digesting
  the decoded RGB against the corpus's own `pixelSha256`, so "Swift measures different pixels" and
  "Swift computes a different number" can never be confused — and that digest matching on all 24
  fixtures is itself a measurement: **a `CGContext` render of these PNGs is byte-exact**, which was an
  assumption in the step text and is now a fact.

- **2026-09-07 — OWED ON DEVICE, continuing the numbered list below** (D-SCAN13):
  9. `measure()` is reachable across the Expo bridge at all, and resolves the seven keys it claims.
  10. `UIImage` on a real device hands `CaptureImageDecode` the same pixels ImageIO hands the harness
      on macOS. The parity run proves the arithmetic and the macOS decode; the device decode path
      (VisionKit → `UIImage` → `.cgImage`) is untested, and a colour-managed source image is the way
      it would differ.

- **2026-09-07** — Phase 0's buildable work SHIPPED and merged: #614 (0.2, five image-pipeline
  properties pinned, 7 cases), #615 (0.3, 24-page synthetic corpus + generator + PNG codec + integrity
  test), #616 (0.4, `native-android` CI job + the driver's four never-run gates + the module's gradle
  output ignored), #617 (0.1 fixture half: two printable A4 calibration targets, a 5x7 font, region
  geometry in the manifest, 9 cases reading the declared truth back out of the pixels, and the
  public-repo PII rule for real paperwork with its ignore entry verified before any photograph
  exists). Every check in all four was proven by mutation, never by a green run. Main at 8066e1f.
  Measured on the way through: `:capture-native:assembleDebug` is 47s cold and 9s warm locally,
  3m21s in CI; the synthetic corpus separates every axis it claims to (blur 14199 sharp / 1488 motion
  / 6 heavy-soft; glare 0.0000 / 0.0360 / 0.6663).
- **2026-09-07** — D-SCAN13: the owner moved the device session to the end of the programme. Step 0.1
  no longer gates Phase 1. Every native step from here owes an on-device verification, and those debts
  are collected in this log rather than in anybody's memory.
- **2026-09-07** — **PHASE 2 COMPLETE**, merged as #622/#623/#624 (main e776df0). 2.1 `metrics.ts`
  becomes the implementation of record — integer Rec.709 luma, a SIGNED Laplacian, box downscale to a
  fixed 1024 px scale that now lives in the signed config, and a tiled high-percentile illumination
  metric — with `fixtures/expected.json` as the baseline Phase 3's native ports will be held to.
  2.2 `lint:scanner-parity` keeps it one definition (three detectors, `--self-test`, wired into the
  `gates` job); it flagged the driver's WCAG relative-luminance helper, which shares the Rec.709
  weights but applies the sRGB-to-linear transfer first and is therefore a different quantity —
  carve-out with the reason attached. 2.3 the server calls the reference AND gates the UPLOADED bytes
  rather than `normalizeImage`'s output, so client/server agreement is structural instead of asserted.
  Blur and glare floors RETIRED, not replaced (D-SCAN10): both are measured and recorded on every run,
  enforced by nobody, until Step 5.2 derives them; resolution keeps enforcing because it is scale-free.
  `USABILITY_GATE_VERSION` recorded separately from the normalizer's, which is deliberately not bumped.
  **Nothing owed on device from this phase** — it is server-side and pure, fully verified in CI.
  Worth keeping: four mutations were written during 2.1 that PASSED against deliberately broken code —
  a step edge cannot detect a clamped Laplacian (its mirror yields the same multiset), and a page that
  is three-eighths ink cannot detect a median-based shadow metric. Both tests were rewritten until the
  mutations fail and both now carry a note saying why the obvious version is useless. Then in 2.3 the
  parity gate failed on its own stale waiver the moment the duplicate went away, `lint:comment-claims`
  refused a "pinned by" claim that quoted no scenario, and one case in `imageSemantics.test.ts` had to
  INVERT — it asserted the helpers mirrored the shipped gate, which is now deliberately false, so it
  pins the divergence instead.
- **2026-09-07** — **PHASE 1 COMPLETE**, merged as #618/#619/#620/#621 (main d0de05c). 1.1 the
  rejection taxonomy stops dying at the last hop (anticipated outcomes are values, not exceptions;
  Android's isSupported stops returning a hardcoded true; the taxonomy gains a runtime counterpart).
  1.2 multi-page — a three-page BOL stopped uploading one page and calling it done; one outbox record
  for the set, all-or-nothing refusal naming the page, legacy single-register records still drain.
  1.3 the integrity hash means one thing and the server checks it, for driver captures only.
  1.4 both OOM paths closed (iOS bounded to 2 in flight with a per-page autorelease pool; Android
  header-sized decode + recycle), the temp-file leak closed on both the refused and accepted paths,
  and cancel() stops being able to hang a capture.
  Measured along the way: the Swift compiled for the first time on record (`** BUILD SUCCEEDED **`,
  scheme CaptureNative) and surfaced a pre-existing no-op downcast, now removed; `apps/api`'s known
  flake reproduces WITHOUT the matrices (23 suites failing together then recovering — see its memory
  note). Runtime version 1.0.1 → 1.0.3. Two mutations during the phase broke syntax rather than
  behaviour and ran nothing; both were caught and redone, which is the argument for reading mutation
  output rather than trusting that a mutation ran.
- **2026-09-07 — OWED ON DEVICE, the session agenda so far** (D-SCAN13). Nothing below is verified;
  every one of them is a claim that currently rests on a compile and a unit test:
  1. An Android phone with Play services disabled reaches "connect to Wi-Fi once, then retake" (#618).
  2. An unsupported iOS device reaches its own message rather than "something went wrong" (#618).
  3. A real three-page BOL arrives as three documents with ONE analysis (#619).
  4. A partially blurred multi-page set names the right page (#619).
  5. A capture through the JavaScript fallback survives the server's hash verification (#620).
  6. A ten-page scan completes on the min-spec Android without an OOM kill (#621).
  7. iOS memory stays flat across the same ten-page scan (#621).
  8. A rejected capture leaves no file behind (#621).
- **2026-09-06** — Plan written. Grounded in the scanner audit of the same date and in five
  measurements taken against this repository's installed `sharp` (§0.2, M1–M5). Nothing built yet;
  Step 0.1 is the next action and it needs the Mac and two phones.

- **2026-09-07** — **Step 4a SHIPPED — migration `0326_hazmat_documents_original_of_record.sql`,
  no reader.** The first part of this programme to touch the production schema. Four additive
  nullable columns on `hazmat_documents` — `archive_storage_path`, `original_bytes`,
  `archive_bytes`, `capture_metrics` — plus `hazmat_documents_output_bytes_chk` (a byte count is a
  size; NULL still means "not recorded", which every pre-Phase-4 row is). No backfill, no RLS
  change, nothing reads them: `lint:migration-ordering` reports *"4 new column(s) on existing
  tables, none read by code in the same change"*, which is the shape 4a is required to have.
  · **The plan asked for FIVE columns; four shipped.** `analysis_config_version` is deliberately
    absent. §4 Step 4a was written on 2026-09-06, before D-SCAN1's analysis scale had a home, and
    reads as though the scale might be versioned apart from the gate. Measured while writing the
    migration: `analysis.longEdgePx` is a **field of `CaptureConfig`**, versioned by that object's
    single `configVersion`, and `registerDocument` already writes that exact string to
    `capture_config_version` (0133) from `req.capture.configVersion` — so the new column would have
    equalled the old one on every row it was ever written to. The server's gate version is likewise
    already recorded, as `usabilityGateVersion` on `hazmat_runs.models`. A copy is what root
    `CLAUDE.md`'s register calls a workaround with a delay fuse, and on an evidence table two version
    columns are two answers to "which config produced this number". If the analysis scale is ever
    versioned independently, that is a new fact and it earns its own migration ahead of its own
    reader. The reasoning is in the migration header too, because that is where the next reader looks.
  · **⚠ Two things Phase 4b owes the nightly orphan sweep, found while writing this and stated here
    so 4b does not discover them in production.** `storageReconcileScheduler.ts` runs
    `reconcileHazmatStorageOrphans` daily with `apply: true`, and `reconcileBucketOrphans` selects
    exactly one column: `storage_path`.
    **(1)** An ARCHIVE object whose path lives only in `archive_storage_path` is an object no row
    points at, so twenty-four hours after it uploads the sweep **deletes it**. 4b must add
    `archive_storage_path` to that reconciler's row-path set in the same merge that starts writing
    the column.
    **(2)** D-SCAN11 defers the ORIGINAL to an unmetered connection, so between registration and the
    driver reaching Wi-Fi `storage_path` names an object that does not exist yet — the sweep's
    `missingObjects` case, logged as *"possible evidence loss / restore gap — D13"*. Nothing is
    deleted, but a nightly warning that is routine is a signal nobody reads, so 4b owes the
    reconciler a way to tell "not uploaded yet" from "gone".
  · **Q1 was raised before 4b and ANSWERED the same day — see §6.** The ORIGINAL is kept as long as
    the ARCHIVE (no expiry window, no deletion job; D-SCAN11's archive-now / original-on-Wi-Fi
    *delivery* rule stands unchanged), and `hazmat_documents` **joins `RETENTION_FORBIDDEN`**, which
    ships as its own small merge because it is a row-deletion rule and has nothing to do with Phase
    4's columns. Measured while asking, and worth keeping: `hazmat_documents` was in **neither**
    `RETENTION_FORBIDDEN` nor `RETENTION_RULES` — neither pinned nor pruned, simply growing — while
    `documents`, `certifications`, `qualification_records` and `dq_exports` were all pinned. **Q1 no
    longer blocks 4b.**
  · Gates run: `lint:migrations`, `lint:migration-ordering`, `lint:rls`, `lint:table-writers` (the
    regenerated `supabase/schema.generated.sql` is committed — 140 tables, 5804 lines),
    `lint:upserts`, `pnpm typecheck`, `pnpm lint`, `pnpm test` (all suites + all matrices green).
    No driver, native or runtime-version change: this merge is SQL and a log line.

- **2026-09-07** — **Q1's second half shipped: `hazmat_documents` is pinned in
  `RETENTION_FORBIDDEN`.** Its own merge, deliberately — it is a rule about deleting ROWS and has
  nothing to do with Phase 4's columns, so folding it into 4b would have widened a merge that is
  already the largest in the programme.
  · **The table was on NEITHER list.** No `RETENTION_RULES` entry reached it and nothing stopped one
    being written, while `documents`, `certifications`, `qualification_records` and `dq_exports` had
    all been pinned since D-BD12. 0092's RLS makes the table immutable, but immutability is a
    different axis: the retention runner is the service role and bypasses RLS by design, so this
    constant was the only thing that could have stood in the way, and it was not there.
  · **Pruning the row would have deleted the BYTES on a one-day delay.**
    `storageReconcileScheduler` sweeps the `hazmat` bucket nightly with `apply: true`, and
    `reconcileBucketOrphans` removes any object no row points at once it is past the 24-hour grace.
    That composition is deliberate for `application_captures`; against evidence it is a compliance
    incident. Both facts are in the constant's comment.
  · **Both assertions were proven to fail.** Removing `"hazmat_documents"` from the constant fails
    the first (`expected [ 'vehicle_inspections', …(29) ] to include 'hazmat_documents'`); adding a
    `RETENTION_RULES` entry for it while the pin stands fails the second. Read from the runner's
    output, not assumed — this programme has now had six mutations that passed for reasons unrelated
    to the code.

- **2026-09-07** — **Step 4a corrected — migration `0327_hazmat_documents_original_columns.sql`,
  still no reader.** Tracing every existing reader of `hazmat_documents` before writing 4b showed
  0326 had put the two artifacts in the wrong columns and had missed a hash.
  · **`archive_storage_path` is dropped; `original_storage_path` and `original_sha256` are added.**
    The rule that decides it, and it is only visible from the readers rather than from the plan:
    **the artifact whose upload is DEFERRED must be the one nothing depends on.** `storage_path` is
    what `orchestrate.ts` downloads and what `verifyIntegrityHash` checks `sha256` against (Step
    1.3); it is what `listDocuments` signs a download URL for, what `defensePacket.ts` reads, and
    what `storageBackup` and the nightly reconcile sweep read. Put the deferred ORIGINAL there and
    extraction downloads an object that does not exist yet (`document_unreadable`, a verdict waiting
    for Wi-Fi) and the office sees a broken image for as long as the driver stays on cellular. So
    `storage_path` / `sha256` / `content_type` keep meaning exactly what they always meant — the
    image that uploads immediately and that extraction reads, which under D-SCAN11 is the ARCHIVE —
    and the ORIGINAL is purely additive. **D-SCAN6 is satisfied either way:** it requires the
    scanner's bytes retained untouched with the hash covering them, and says nothing about which
    column.
  · **The missing hash.** `sha256` describes the object at `storage_path` and cannot describe two
    objects. A retained artifact with no hash is a file, not evidence, so `original_sha256` is the
    second half of the pair.
  · **`original_media_type` was considered and rejected as a constant.** Android's
    `GmsDocumentScanner` hands back a JPEG file URI — that IS untouched there; iOS's
    `VNDocumentCameraScan` hands back a `UIImage` and never bytes, so the closest thing is a
    maximum-quality JPEG encode. Both are `image/jpeg`, and `{org}/{load}/{id}.orig.jpg` carries it.
  · **Dropping a production column was free, and that is a measurement not an assumption:**
    `hazmat_documents` holds zero rows (see §6 Q5), and no code in the tree names
    `archive_storage_path`. A rename would also have asserted a continuity of meaning that does not
    exist — the archive path and the original path are different facts about different objects.
    `original_bytes`, `archive_bytes` and `capture_metrics` are unchanged and still correct.
  · Gates: `lint:migrations`, `lint:migration-ordering` (*"2 new column(s) … none read by code in
    the same change"*), `lint:rls`, `lint:table-writers` with the regenerated snapshot committed,
    `lint:upserts`, typecheck, lint, full test suite.

- **2026-09-07 — the measurement that reframes the rest of the programme (§6 Q5).** Production holds
  **zero hazmat loads, zero documents and zero runs.** Q5 was "has the native provider ever run on a
  device"; the answer is that no capture has ever completed through any provider. The device session
  is therefore a **first integration**, exactly as D-SCAN13 said to budget for if the answer came
  back this way, and the sixteen owed checks in `HANDOFF-2026-09-07-SCANNER.md` §5 are against code
  no user has ever exercised. It also means Phase 4 has no production data to regress.

- **2026-09-07** — **Step 4b SPLIT at the device boundary; the server half (4b-i) SHIPPED.** §4 writes
  4b as one step, and it does not fit one reviewable merge: it spans Swift, Kotlin, the engine
  contract, both providers, staging, connectivity, the outbox handler and the API. The halves also
  have different verification stories — one is provable in CI today, the other cannot be verified at
  all until the device session. **They could not be split any finer than this:** Step 1.3's integrity
  check ties the recorded hash to the uploaded bytes, so the native change and the delivery change
  have to land together or extraction fails on every capture in between.
  · **4b-i (this merge):** the shared contract, `registerDocument`, and the orphan sweep. Additive —
    no client sends the new fields yet, so no row gains an original and nothing changes behaviour.
  · **4b-ii (next):** `scan()` returning the untouched original on both platforms, `contracts.ts`
    un-aliasing `CapturedPage`'s four image fields, both providers, `isUnmetered()`, staging per
    artifact, and the handler. Runtime bump, and **nothing on it is device-verified** — item 17 for
    the §5 agenda.

- **2026-09-07 — three things 4b-i found by reading the callers, each of which would have shipped a
  silent failure.**
  · **⚠ The plan's storage key for the ORIGINAL is already taken.** §4 Step 4b names
    `{id}.orig.jpg`; `registerDocument` has written **every `image/jpeg` capture to that exact key**
    since it was written, where `orig` meant "the original upload" back when a capture produced one
    artifact. Both artifacts at one key fails SILENTLY: the `hazmat` bucket denies overwrite, so the
    second upload returns "already exists", and the outbox handler treats already-exists as success
    on purpose — it is what makes a re-drained record a no-op. The original would never upload and
    every layer would report that it had. The key is `{id}.original.jpg`; the archive keeps the name
    it has always had, because rewriting a stored key is a data migration on an insert-only evidence
    table to fix a name that stops misleading anyone the moment the comment exists.
  · **⚠ A signed upload URL is valid for TWO HOURS** (`storage-js`: *"They are valid for 2 hours"*),
    and D-SCAN11 defers the original's upload until the driver reaches Wi-Fi — which may be days.
    The token returned at registration is therefore not the one the deferred upload can use. No new
    endpoint: registration is already idempotent (`ignoreDuplicates`, and the page cap excludes the
    row's own id), so the client re-registers when it is ready and gets a fresh token. That is the
    same property the outbox already depends on for replay. 4b-ii must actually do this.
  · **`original_sha256` (0327) was redundant on arrival, and 0328 drops it.** `integrity_hash` has
    been defined as "sha256 over the original-of-record bytes" since **0133**, and
    `CapturedPage.integrityHash`'s contract comment says the same — three places agreed on the
    meaning before 0327 invented a fourth name for it. `integrity_hash` stays because
    `CapturedPage.integrityHash` is a cross-feature engine concept (hazmat AND the web
    application-captures provider produce it), so retiring it would mean renaming a field through the
    shared contract and three providers to gain a longer column name. 0133's *"equals sha256 unless a
    derivative was stored"* has been vacuously true for its whole life — `hazmatCaptureModel.ts`
    sends the same value as both — and 4b-ii makes the clause real for the first time.

- **2026-09-07 — the nightly orphan sweep learns about a deferred upload (the trap 0326's header
  named).** `reconcileBucketOrphans` selected `storage_path` alone and runs nightly with
  `apply: true`, so it got BOTH halves wrong: it would have flagged every pending original as
  possible evidence loss, and deleted every original that DID land 24 hours later as an object no row
  pointed at. `planStorageReconcile` gains a `deferred` set whose paths always protect their objects
  and are reported missing only past a grace window.
  · **The grace is 30 days and is a CHOSEN operational threshold, not a derived one** — said so in
    the constant's comment rather than left to look like a measurement. It gates a log line, never a
    deletion. The exact answer would need the row to record when the upload happened, and it cannot:
    `hazmat_documents` is insert-only evidence with no UPDATE policy, so there is nowhere to put
    `original_uploaded_at` without breaking the property the table exists to have. That was
    considered and rejected, not overlooked.
  · **`registerDocument` had NO test before this merge** — the only writer of `hazmat_documents`, the
    function that decides where every BOL image is stored. It has six now.
  · **All six mutations were read, not assumed.** The plan's literal `.orig.jpg` key fails three
    tests; swallowing the sign failure fails one; signing an original unconditionally fails two;
    removing the deferred paths' protection fails the deletion test; dropping `deferredColumn` fails
    the column assertion; removing the pending grace fails two.

- **2026-09-07** — **Step 4b-ii-a SHIPPED — the original of record stops being a derivative (F1,
  D-SCAN6).** `CapturedPage`'s four image fields no longer alias one object. `originalOfRecord` is
  the page the OS scanner produced; the other three are the derivative that uploads and that
  extraction reads. Both artifacts are staged, both upload at registration, and `measure()` runs on
  the ORIGINAL, which is what D-SCAN4 asked for and could not have until now.
  · **The deferral is NOT in this merge.** The original uploads immediately alongside the archive —
    which is the fallback §6 Q1 already names ("one line, and the driver pays the bytes") — and
    4b-ii-b makes it wait for an unmetered connection. Interim, and it costs nothing: production has
    zero hazmat captures (§6 Q5), so no driver pays for a byte of it.
  · **"Untouched" means different things on the two platforms, and every layer says so rather than
    averaging it away.** Android's `GmsDocumentScanner` returns a JPEG file URI, so the original is
    `copyTo` — no decode, no re-encode, the scanner's own bytes — copied out of ML Kit's file because
    that URI's lifetime belongs to the scanner session and a record a library may reclaim is not a
    record. iOS's `VNDocumentCameraScan` exposes only `imageOfPage(at:) -> UIImage` and **never
    bytes**, so its original is that image at full resolution and maximum JPEG quality: no resize, no
    enhancement, no re-crop, but an encode. There is no iOS API that would make it otherwise, and
    claiming byte-fidelity we cannot deliver is the defect F1 already was.
  · **Two hashes now, and swapping them is a failure that hides.** `sha256` on the register describes
    the ARCHIVE, because the server downloads that object and refuses a mismatch (Step 1.3);
    `capture.integrityHash` describes the ORIGINAL, which is what it has always been documented as.
    Sending them the wrong way round fails every extraction with `integrity_mismatch` in one
    direction and records a provenance claim about bytes nobody kept in the other. Pinned by a test
    that asserts they differ.
  · **Memory was kept in mind, not assumed.** Swift encodes, writes and releases the original BEFORE
    the resize allocates the derivative, so the per-page peak is one large buffer rather than two —
    Step 1.4 bounded this pipeline to two pages in flight and doubling the per-page peak would have
    undone half of it. Kotlin hashes by streaming rather than `readBytes()`, and takes the original's
    dimensions from the bounds decode, so a full-resolution page is never decoded at all.

- **2026-09-07 — ⚠ a mutation that PASSED, and what it cost to fix (the seventh in this programme).**
  Pointing `measure()` at the derivative instead of the original — inverting D-SCAN4 exactly — passed
  the **entire driver suite**. Not because the test was weak: because `assemblePage` and the choice
  of which file to measure lived in `nativeSystemScannerProvider.ts`, which imports the native
  bridge, which needs a React Native runtime, so **no unit test could reach them at all**.
  · That is the failure mode `nativeScanOutcome.ts`'s own header describes for rejection reasons, one
    layer up, and D-SCAN13 makes it expensive: an undetected inversion here sits in the recorded
    metrics for months and is then baked into Step 5.2's thresholds.
  · **`assemblePage` and `measurementTarget` moved into `nativeScanOutcome.ts`**, where `pnpm test`
    reaches them. The provider keeps the I/O and nothing else. The same mutation now fails.
  · A second one it exposed: the resolution floor read the DERIVATIVE's long edge. That is
    `enhanceLongEdgePx` — a number we chose — so the check would have been a statement about our own
    config, passing by construction on a page captured at any resolution at all. It would not have
    looked like a failure; it would have looked like a gate that never fires. Now gated on the
    original, with a fixture whose derivative (1568 px) clears the floor while its original (800 px)
    does not.
  · Five mutations read in total: the two hashes swapped, the original uploaded for reading, an
    original declared unconditionally (which would make the JS fallback pay for every page twice),
    `measure()` on the derivative, and the resolution floor on the derivative.

- **2026-09-07 — two notes for whoever runs §3.3's gate table next.** `lint:tokens`, `lint:theme` and
  `lint:design` **do not exist** — the plan names three scripts that are not in `package.json`. The
  driver-touching gates that DO exist and were run here are `pnpm --filter @silvicom/driver lint`,
  `lint:tokens-parity`, `lint:token-schema` and `lint:token-gamut`. And §3.4 was run in full:
  `expo prebuild` + `:capture-native:assembleDebug` + `testDebugUnitTest` green, the iOS parity
  harness PASS (24 fixtures + the F7 corpus, 1.1× headroom on the exactness bound), and
  `xcodebuild -scheme CaptureNative -sdk iphonesimulator` **BUILD SUCCEEDED** — which is the only
  thing that compiles `CaptureNativeModule.swift`, and this merge changed it. Runtime 1.0.6 → **1.0.7**.

- **2026-09-07 — ⚠ owed on device, added to §5 of the handoff (items 17–20).** Everything above is a
  compile and a unit test.
  17. A real scan produces TWO files per page, and the original is visibly larger than the derivative.
  18. Android's original is byte-identical to ML Kit's own file (`copyTo`, so `cmp` should be silent).
  19. iOS's `jpegData(compressionQuality: 1.0)` at full resolution does not OOM on a ten-page scan —
      this is the one that adds a multi-megabyte buffer per page to a pipeline Step 1.4 had to bound.
  20. A capture on a real device registers, uploads BOTH objects, and extraction succeeds — which is
      the first end-to-end proof that `sha256` and `integrityHash` are the right way round.

- **2026-09-07** — **Step 4b-ii-b SHIPPED — PHASE 4 COMPLETE.** The ORIGINAL now waits for an
  unmetered connection (D-SCAN11), and a driver on cellular does not pay for the evidentiary copy of
  a page nothing reads until somebody disputes the load.
  · **The outbox had no way to say "not yet", and that is what this step really added.** It had two
    outcomes: delivered, or failed — and `MAX_ATTEMPTS` is 8 against a five-minute backoff ceiling,
    so a wait expressed as a failure reaches `dead` in about twenty minutes and reports a driver's
    completed capture as **needs attention** for the crime of being on cellular. `DeferredWork` is a
    third outcome: `outcomeAfterDeferral` leaves `attempts` **untouched**, keeps the status
    `pending`, and therefore cannot dead-letter however long the wait runs. The precedent was already
    in the file — `outcomeAfterFailure`'s 429 branch, "the server saying later, never no"; a metered
    connection is the same sentence said by the network.
  · **Order inside the handler is load-bearing.** `submit` runs BEFORE the deferral, because
    extraction reads the ARCHIVE at `storage_path` and that is already up. Deferring the submit too
    would leave a hazmat load unanalysed until the truck found Wi-Fi — an evidentiary artifact
    nothing in the analysis path reads would have been holding up the verdict.
  · **`isUnmetered()` is checked per PAGE, not once per record**, because a ten-page scan can
    straddle a Wi-Fi transition and a page that can go now should.
  · **⚠ The tri-state that costs money.** `isConnectionExpensive` is `true`, `false`, or **absent**
    when the platform will not say. `!facts.isConnectionExpensive` reads absent as "cheap", which is
    the one wrong answer that bills a driver — a three-page BOL is ~12 MB of originals. The
    comparison is `=== false`, the predicate treats anything it is unsure about as metered, and the
    two cases that pin the difference are asserted as a pair. Mutating it to the falsy check fails
    both.
  · **A second untestable placement, found and fixed rather than shipped.** `connectivity.ts` imports
    NetInfo, which imports React Native, and the driver suite runs in a node environment — so the
    predicate would have had no test at all, one merge after a mutation passed for exactly that
    reason. It lives in `meteredConnection.ts` as a pure function over two plain fields, and
    `connectivity.ts` keeps the `NetInfo.fetch()`.
  · **The cost of deferral is stated, not hidden.** Each deferred attempt replays the record's
    idempotent steps (create, register, submit) before discovering it still cannot finish, so
    `DEFERRED_RETRY_MS` buys latency with round trips. Thirty minutes ≈ 48 of those a day for one
    capture waiting on Wi-Fi. There is deliberately **no connectivity-transition trigger**: one more
    mechanism, waking a queue on an event, to save at most half an hour on an artifact whose whole
    design is "upload it when it is free".
  · Four mutations read: the falsy check (2 tests), a deferral counting as an attempt (2), a deferral
    marked `failed` so it could dead-letter (1), and a deferral eligible immediately (1). No native
    change, so no prebuild and no runtime bump — `runtime-version.json` stays at 1.0.7.
  · **Owed on device, item 21:** a capture on cellular uploads the archive and leaves the original
    pending; joining Wi-Fi uploads it exactly once; and the sync screen says *"Waiting for Wi-Fi to
    upload N original pages"* rather than showing a failure.

- **2026-09-07** — **Step 5.3 SHIPPED — the last invented number leaves the metric path (F6).**
  `coverageFraction: 1` is deleted from `assemblePage`, and `coverageMinFraction` retires to `null`
  in the same merge, so no floor is left waiting to gate on a quantity nobody produces.
  · **It cannot be measured on the v1 path, and that is a fact rather than a deferral.** The OS
    document scanner returns the cropped page and never the crop's area against the frame it came
    from — that ratio exists only inside VisionKit and ML Kit. So the honest report is absent, which
    the gate renders `na`: a stated gap covered by the server backstop, and one of the concrete
    signals feeding the Phase 7 decision, because a custom viewfinder OWNS the frame and is the thing
    that could finally measure it.
  · **The floor had to retire in the same merge, in the opposite order from Step 3.3.** There the
    floors went FIRST because a producer was about to appear; here the producer disappears, so a
    surviving 0.6 would be an uncalibrated number lying in wait for the day something starts
    reporting coverage. `coverageMinFraction` becomes a `ShadowThreshold`, and the validator learned
    it — it was checked with `isNum`, so a config retiring it would have been rejected as malformed
    and the app would have silently kept a last-known-good carrying the old 0.6.
  · **Nothing in `packages/capture-engine` tested coverage AT ALL.** The assertion and the floor were
    both removed and the entire suite stayed green. Four cases were added, and the pair that matters
    is the last two: retiring the floor must not break the MECHANISM, because v2 RawCapture is what
    could eventually use it.
  · **⚠ And the first version of the provider-side test proved nothing.** It asserted the coverage
    check reads `na` against the SHIPPED config — where the floor is now `null`, so `na` is reported
    whether or not a fraction was produced. Putting `coverageFraction: 1` straight back passed it.
    The test now measures against a config with a LIVE floor, where an asserted 1 reports `pass` and
    only a genuinely absent metric reports `na`. **Eighth mutation in this programme to pass for a
    reason unrelated to the code, and the second in two days caught only by running it.**
  · Four mutations read: the assertion restored, a `null` floor coerced to `0` (the silent pass), the
    validator rejecting a retired floor, and the validator letting the key be omitted. No native
    change, so no prebuild and no runtime bump.

- **2026-09-07** — **Step 5.1a SHIPPED — and it turns out shadow mode was recording nothing.**
  `packages/capture-engine/src/telemetry.ts` builds a `CaptureTelemetry` per page, the register
  carries it, and `registerDocument` writes it to `capture_metrics` (the column 4a created).
  · **⚠ The defect, which the plan did not anticipate because nobody had looked.** Phase 3 shipped
    *"every capture measures blur, glare, shadow, brightness and contrast"*. It measured them and
    **did not keep them**: `QualityReport`'s `na` checks carry no `detail` — correctly, since there is
    nothing to report about a check that did not run — and under D-SCAN10 every one of those floors is
    `null`, so every one of those checks is `na` and the five numbers were discarded one function
    after they were computed. **Step 5.2 would have derived thresholds from a distribution nobody was
    writing.** `CapturedPage` now carries `metrics` beside `quality`: what was measured, as opposed to
    what the gate concluded.
  · **The same was true of `analysisLongEdgePx`.** The native module has returned it since Phase 3 and
    nothing carried it past the provider — it is not part of `ImageMetrics` (the gate has no use for
    it) so there was nowhere for it to go. M2 measured the same document at 4283.7 blur variance at
    3000 px and 7299.9 at 800 px, so a recorded number without its scale is not interpretable. It is
    now stamped on every reading, which is what §8's own earlier entry claimed was already happening.
  · **What is deliberately NOT in the record.** The gate verdict and the OCR evidence, because both
    are already columns on the same row (`quality` 0092, `ocr_evidence` 0133) written from the same
    request — repeating them would be a copy of a fact that already has a home, and on an evidence row
    two answers to "what did the gate decide". And **auto-versus-manual capture**, which §4 asks for:
    neither `VNDocumentCameraViewController` nor `GmsDocumentScanner` reports whether the shutter
    fired automatically or the driver pressed it. Absent rather than guessed; it becomes available if
    and only if Phase 7 builds our own viewfinder.
  · **`captureMs` and `processingMs` are separate numbers on purpose.** One is the driver's own
    shooting time inside the OS scanner, the other is ours to answer for. A single number would make a
    slow phone and a slow measurement indistinguishable, which is precisely what Step 5.2 will be
    asking. `processingMs` is per PAGE, because an average hides the page that took four seconds.
  · **`attempt` is optional and is never defaulted to 1.** A defaulted 1 would make the re-shoot rate
    — trigger (a) of the Phase 7 decision — read as zero for ever, which is worse than an absent field
    because it looks like an answer. The screen counts attempts in a `useRef`.
  · **Privacy is asserted as a CLOSED KEY SET, not as a search for forbidden words** — the first
    version of that test failed on its own crudeness (`"lon"` is a substring of `longEdgePx`) and was
    also the weaker assertion, since a substring scan would pass a field called `capturedBy`. An
    allowlist fails the moment anybody adds a field, which is exactly when someone should have to
    think about whether it belongs in a record that outlives the driver's employment.
  · `ImageMetrics` moved from `gate.ts` to `contracts.ts` — `CapturedPage` needs it and the other
    direction was a cycle. Pure relocation; `index.ts` exports `contracts` first, so every importer is
    unaffected.
  · **Seven mutations read**, and one of them passed first time: dropping the analysis scale, because
    no test fed a real measurement into `assemblePage`. Two cases were added for that path and it now
    fails. The others: telemetry dropping the metrics, `page.metrics` not carried, timings zeroed
    instead of omitted, `attempt` defaulted, the server dropping the column, and the server writing
    `{}` when none was sent. No native change, so no prebuild and no runtime bump.
  · **Step 5.1b is next and is the native half:** `deviceModel` and `osVersion` from the support
    probe. The fields are declared on `CaptureMetadata` and absent until then.

- **2026-09-07** — **Step 5.1b SHIPPED — STEP 5.1 COMPLETE.** The support probe now reports
  `deviceModel` and `osVersion`, the provider caches them, and they land on the telemetry record.
  Every capture can now answer *"did the scanner get worse on this handset?"*.
  · **From our own native module, not a new dependency**, exactly as §4 Step 5.1 reasoned:
    `expo-constants`' `platform.ios.model` is `@deprecated — moved to expo-device`, `expo-device` is
    not a dependency, and adding a package for two strings when we already own a native module would
    be a dependency for nothing.
  · **⚠ CLASS, never identity, and both platforms had a wrong neighbour to avoid.** iOS reports
    `utsname.machine` ("iPhone14,3") — **not** `UIDevice.current.name`, which is what the owner typed
    ("Miki's iPhone") and is precisely the personal data this record exists to avoid, and **not**
    `UIDevice.current.model`, which answers "iPhone" for every iPhone ever made and could not tell
    anybody whether the scanner regressed on a particular handset. Android reports `Build.MODEL`, not
    `Settings.Global.DEVICE_NAME`.
  · **An empty string is dropped, not recorded.** Both platforms build their answer from a system
    call that can return nothing — `utsname.machine` on a simulator, `Build.MODEL` on a stripped ROM
    — and `deviceModel: ""` in a column Step 5.2 groups by is a bucket that looks like a device.
  · **The probe is cached, once per provider.** Android's `isSupported` calls
    `GoogleApiAvailability.isGooglePlayServicesAvailable`, which is not free, and a phone does not
    become a different model while the app is running. A failed probe caches the empty answer for the
    same reason: retrying a system call that just failed, once per page of a ten-page scan, buys
    nothing.

- **2026-09-07 — ⚠ §3.4 item 2 earned its place: the iOS build caught TWO real compile errors that
  nothing in CI could have.** Swift's exclusivity checking rejects any read of a value inside a
  closure already holding `&` access to it, and the idiomatic-looking
  `withUnsafePointer(to: &info.machine) { … MemoryLayout.size(ofValue: info.machine) … }` violates it
  twice over. Both were written that way, one after the other:

  ```
  error: overlapping accesses to 'info.machine', but modification requires exclusive access
  error: overlapping accesses to 'machine', but modification requires exclusive access
  ```

  **Neither would have been caught by anything else.** There is no iOS job in CI, and the metric
  parity harness compiles only `CaptureMetrics.swift` and `CaptureImageDecode.swift` — it does not
  touch `CaptureNativeModule.swift`. `native-android` is green on the same PR. The fix copies the
  value AND computes its size before taking the pointer, and the reason is in the comment so the next
  person does not rediscover it by writing the obvious thing. `xcodebuild -scheme CaptureNative
  -sdk iphonesimulator` → **`** BUILD SUCCEEDED **`**; parity harness PASS; Gradle assemble + unit
  tests green. Runtime 1.0.7 → **1.0.8**.

- **2026-12-03 — the server usability gate retired (LOAD-WIZARD-PLAN W5b).** `hazmatExtraction/` is deleted, and
  with it `image.ts`'s `usabilityGate` and the M1-M5 evidence test (`imageSemantics.test.ts`) that pinned sharp's
  arithmetic against it. Production had never run it (0 hazmat documents, 0 `hazmat_extract` jobs). A driver's page
  is now judged after capture by the document reader's checks (W4), so `capture-engine/config.ts`'s thresholds are the
  only image-quality gate; its header says so. M1-M5 stay true facts about sharp, recorded in §0.2 and git history;
  the scanner-parity gate lost that carve-out.
