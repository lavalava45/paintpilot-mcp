# Painting Quality Roadmap

Last updated: 2026-12-05

**Product target:** better images sooner, faithful to the user's brief, with
practical layer editability and creative freedom. This is an engineering and
product-development queue, not a list of paintings the owner must test.

## Operating and completion policy (owner decision 2026-12-04)

- Keep confirmed unresolved defects, concrete improvements, real activation
  blockers and explicit decisions in this queue. Close implemented and
  regression-tested fixes when the applicable technical/deployment requirements
  are met; record their actual evidence level in [CHANGELOG](../CHANGELOG.md).
- Ordinary painting is ongoing artistic feedback. Investigate a reported or
  observed anomaly from the exact retained frame, operation and runtime; reopen
  only the affected task. No compulsory separate artistic experiment, blind
  review pack, historical-scene replay or manual owner acceptance for every fix.
  Missing additional artistic evidence alone is not a development blocker.
- Preserve the historical criteria in [work details](PAINTING-WORK-DETAILS.md),
  [acceptance matrix](roadmap-final-acceptance-matrix.md) and the verbatim local
  snapshot `_local-archives/roadmap-operational-queue-20261204/`. They are
  diagnostic/reference material, not an additional active queue. Do not mark
  unperformed tests passed or claim general artistic quality from offline tests.
- Keep mandatory execution safety, exact evidence, document/layer ownership,
  Stop, History, PSD integrity, uncertainty/no-replay, explicit user constraints
  and finite public-release gates. Agents perform the necessary targeted
  technical checks; do not assign the owner a backlog of live art tests.
- No new guard, scheduler, compulsory setup or broad refactor without a concrete
  problem and proportionate benefit. No changes to active artwork or unrequested
  deployment; check authorization and concurrent work before writing.
- Treat explicitly authored artistic intent as authoritative within existing
  safety and user constraints. Simplification may remove redundant technical
  representation, not change intended actions, boundaries, owners or layer
  separation. Report actual execution evidence, not the planned outcome.

## Active execution order — quality-preserving throughput

| Order | Priority | Workstream |
| --- | --- | --- |
| Parallel / immediate | P0 safety | Honest execution and intent preservation: the coat/background regression contract below. Coordinate with the ongoing audit fixes; resolve confirmed safety defects before activating affected code. |
| 1 | P0 | Activate the paired PaintPilot build and refresh the external MCP schema. |
| 2 | P0 | Finish usable artistic brush selection and resolve actual brush execution defects. |
| 3 | P0 | Autonomous artistic progress and fewer avoidable technical cycles. |
| 4 | P1 | Independent editability by design, useful pass sizing. |
| 5 | P1 | Selective artistic methods in Simple; better form, light and material. |

Safety is mandatory throughout; release qualification remains a separate finite
track. Historical examples (Lusha, cat, first-city, ECHO, pagoda, Mykonos, tiger,
facade and other retained cases) are available when a relevant defect recurs;
none is a mandatory replay before ordinary development.

## P0 — connection and brush execution

- [ ] **Activate the paired artistic-footprint candidate.** Current integrated
  candidate `ec6178b31084` includes measured modes, tiled target evidence,
  command accounting and observed-trait retrieval. Full offline suite:
  2694/2694. Deployment health confirms matching source/build fingerprints
  and old loaded MCP/UXP fingerprints, not a connection outage. Refresh the
  external Plugins schema (COS source fix for the obsolete declaration bounds
  is tested but not deployed). Restart only PaintPilot MCP and reload UXP
  through supported controls; verify current deployment health and public
  schema. No available permitted focus-free restart/reload control was found.
  Do not repeat the completed source/build checks without a new change.
- [ ] **Brush Execution & Artistic Fidelity (A–C / artistic footprints).**
  Make ordinary artistic selection usable without pretending a preset name is
  verified. Reuse reviewed footprint observations; otherwise use the existing
  bounded candidate route (durable admission limit of five per normalized
  intent/current inventory; stop at a suitable reviewed candidate), with
  actual configuration, mark and target/composite evidence. Empty-workspace
  probe restriction and restoration/no-replay remain authoritative. Diagnose
  actual failed/blank strokes or profile admission errors. Ordinary footprint
  strokes/dabs now require target RGBA change before committing History,
  including opaque RGB changes; no-effect batches roll back, and ambiguous
  finalization is not replayed. Implemented measured sample/applied modes,
  bounded tiled target-layer comparison, separate native command counts and
  bilingual observed-trait retrieval. Automated regressions pass; P0 remains
  open until paired activation and native main/blank-rollback acceptance.
  Do not require an
  owner-led watercolor/fur qualification series. Exact-preset or exclusive-pack
  requirements still need genuine identity evidence; `brush_probe_baseline_unverified`
  remains an unresolved limitation of the strict probe path unless new evidence
  resolves it. Preserve the completed legacy migration, do not reimport or
  reconstruct expired receipts. No claim of live footprint success from mocks.
  The Watercolor Brush on Dry admission remains unresolved: historical evidence
  proves sheet disposal but not restoration, and the native receipt/original
  baseline are missing. Public reconcile now accepts its original ID and must
  retain the barrier unless genuine terminal proof is available.
  See [review/probe contracts](PAINTING-WORK-DETAILS.md#reviewprobe-activation-boundary).

- [ ] **Resolve the native preset identity/readback boundary (reproduced 2026-12-05).**
  A named pressure-size preset changed effective brush settings without returning
  its name or a select notification. Guard correctly stopped before any visual
  mutation and reconciled partial preparation. Diagnose native evidence on a
  disposable document and qualify the reviewed-footprint alternative; never
  infer preset identity or pressure behavior from hardness/spacing alone.
  See [native preset readback reproduction](PAINTING-WORK-DETAILS.md#native-preset-readback-reproduction).

- [ ] **Expose the reviewed-footprint route to Painter.** In the ordinary
  brush guidance, distinguish an exact named preset from a requested mark
  character. For the latter, show how to reuse a current reviewed candidate
  from `plan_footprints` via `footprint_profile_id` on a bounded stroke/dab
  pass. Keep exact identity, exclusive-pack and probe restoration constraints.
- [ ] **Recognize native changes of technique during recovery.** In
  `paintTechniqueKeys` and its runtime consumer, distinguish supported
  PENCIL, SMUDGE and ERASER strokes and retain the mechanisms in mixed
  batches. Check that a valid pencil pass after exhausted dabs reaches native
  readiness, a repeated dab still stops, and mixing in an old failed action
  cannot license its replay.

Canonical layer contract, compiler/SessionStore/runtime audits, typed correction,
review redelivery, compatible style fallback, panel profile projection, tapered
stroke continuation and ordinary blur fixes are recorded in CHANGELOG. Do not
keep separate live-art TODOs for these implemented changes; reopen a concrete
remaining defect if observed. The current host's review-generation provenance
and stock-host cancellation claims remain subject to their technical contracts.

- [ ] **Complete cross-ID document recovery.** Live identity quarantine,
  retained raster-journal verification and read-only historical projections
  are implemented. A specific recovered document was rebound locally using
  verified frame and receipt-owned layers; the general public recovery route
  is not wired yet. Preserve collision archives, uncertain saves, historical
  provenance and no-replay/no-inherited-Undo boundaries. Region receipt
  classification and cursor-based History checks require remaining integration
  review and paired activation.

## P0 — Autonomous Artistic Progress (E.26a–e) and cycle efficiency

The Simple same-frame/two-brief regression already covers local fur success,
completion versus a bounded head-turn correction, and continuation On/Off.
The integrated source also carries exact-frame Critic `next_change` into
`next_required_action` with the poster/watercolor facade case for both
profiles. Retain this coverage during further integration.

- [ ] Improve remaining actionable self-recovery, no-gain detection and strategy
  adaptation issues from real traces: complete the brief rather than a local
  pass; continue when a safe next action exists; reconcile uncertainty without
  replay; change ineffective strategy or identify a real blocker. Reuse existing
  completion/Guard/Critic/Director/COS scheduling. Goal/Loop remains user opt-in;
  no second scheduler or automatic mode switch. Already implemented fixes
  require no special artistic requalification. [E.26](PAINTING-WORK-DETAILS.md#e26).
- [ ] Reduce avoidable technical round trips, repeated reads, image redelivery
  and model retyping of durable bindings. Use actual trace bottlenecks, compact
  continuation, canonical compiler facts and the existing review cycle. Do not
  replace authentic observations with synthetic success or weaken independent
  validation. Extend canonicalization only for demonstrated contradictions;
  no wholesale compiler rewrite. [E.8](PAINTING-WORK-DETAILS.md#e8).
- [ ] **Eliminate zero-value repeats in agent dialogue and native execution (P0).**
  Audit and finish the three concrete protection, edge-binding and outline
  selection cases; reuse fixes already present in the working tree. Resolve
  already-authored or uniquely bound current technical facts before asking the
  artist again; preserve genuine ambiguity and independent Guard validation.
  Target zero avoidable model retries in the covered valid requests and fewer
  redundant `batchPlay` calls inside one modal pass, never across invalidated
  target evidence. Verify both painting profiles, negative controls and actual
  execution semantics; reuse focused tests and existing traces, not new runtime
  telemetry or an owner-led art campaign. Close on applicable technical and
  deployment evidence. [Developer task E.8f](PAINTING-WORK-DETAILS.md#e8f).
  Stage 1 no-progress recovery is implemented and locally built as
  `dc4539428f54`: exact-once unmerged preflight, semantic retry fencing,
  explicit-target inventory checks, and native non-execution evidence across
  sync/async completion. Full acceptance before final review fixes: 2662/2662;
  final focused regressions: 260/260. Activation and any remaining E.8f native
  selection verification are separate; do not claim live execution from mocks.

## P1 — Independent Editability by Design (both profiles)

- [ ] Source implementation: extend existing component planning and editable-scope guidance for
  manual Photoshop editing: independently movable, resizable, recolorable or
  maskable focal parts should have separate named layers or coherent groups
  (e.g. nose versus muzzle). Keep inseparable marks together, avoid anatomical
  templates and fixed layer counts. No new compulsory Guard or planning call.
  Use ordinary painting and actual PSD structure as feedback; when needed,
  agents may check bounded edits on a disposable copy, not the user's artwork.
  Preserve layer identity, stack, masks, protected content and Undo.
  Both profiles use optional backward-compatible manual-edit declarations, delayed semantic
  grouping and actual layer-tree/underlay evidence on the existing AFTER capture.
  Automated acceptance covers nose/highlight and sign/lettering; native disposable-PSD
  movement/scale, mask/underpainting and Undo acceptance remains open.
  [E.7g](PAINTING-WORK-DETAILS.md#e7g).

## P1 — Adaptive artistic pass sizing

- [ ] Reduce overhead by grouping compatible, predictable marks on one verified
  owner at a meaningful artistic boundary. Keep uncertain/structural work small.
  Reuse existing bounded batches and tapered-stroke continuation; only change
  limits/implementation for a demonstrated need, preserving review, geometry,
  protection, History, Stop and partial-operation recovery. Evaluate useful
  progress in ordinary work; no new batch engine or forced benchmark campaign.

## P1 — Verified Artistic Method Transfer to Simple

- [ ] S1: improve progressive large-to-small form development through existing
  artistic guidance, without mandatory refinement certificates or stage order.
- [ ] S2a/S2b: use tonal/value analysis and independent optical layers when
  useful for observed form, light or material needs; no mandatory analysis or
  physical-stack metadata for ordinary Simple painting.
- [ ] S3: improve hard/soft/lost edge judgment within existing image review;
  preserve intentional flat/soft styles and do not add a softness gate.
  Technical edge/bounds preservation is regression-covered in Simple;
  optional low-frequency form guidance and brief-specific continuous-field
  gradient advice are implemented. Activation remains pending; ordinary
  painting provides artistic feedback, not a new mandatory review gate.
- [ ] S4: recommend observed suitable brush/mark/material profiles once the
  needed brush capability is available; no compulsory global brush preflight.

Use historically supported methods, not the stricter Nontrivial admission
contracts. First check if shared guidance already provides the benefit; avoid
new code or duplicated prompts in that case. Introduce one useful change at a
time, observe ordinary painting, correct regressions when found. Preserve both
profiles and their common safety; no third profile or silent profile upgrade.
[Detailed criteria](PAINTING-WORK-DETAILS.md#verified-simple-transfer).

## P1 — Artistic choice, fine structure and surface (both profiles)

- [ ] **Match material advice to the actual finding.** In
  `criticCorrectionIssue`, check a directional texture pass against a
  reviewed material deficit (e.g. missing wood grain). The same pass must
  leave a structural tilt defect open. Keep Simple advisory and preserve
  owner, geometry and execution-integrity checks in both profiles.
- [ ] **Scope the open-brief prompt.** Keep the four-family narrative
  exercise as an option for storytelling briefs. Let an abstract study,
  ornament or typographic poster choose a premise suited to its brief.
- [ ] **Carry thin structural details through finish review.** Extend the
  existing focal-finish guidance. Choose details by what they explain at
  delivery size; anchor a bounded stroke group to its object (e.g. hands and
  ticks to a dial, visible spokes to hub and rim, handles to door leaves).
  Inspect attachment and occlusion in the existing focus view and readability
  at composition scale. Preserve deliberate simplification and quiet areas.
- [ ] **Generate the support texture when the brief calls for it.** For
  watercolor or pencil on textured paper, let Painter build an editable
  procedural surface in Photoshop without a scan. Start with the existing
  noise-texture route on the verified selected texture layer; choose scale,
  opacity, blending and additional marks from the image. On the first
  ordinary review after a wash, compare paper white, a midtone and a fine
  dark line. Adjust if the wash hides the grain or uniform noise obscures
  linework. Keep smooth-paper and clean digital finishes available.

## Deferred per-Guard qualification program

Maintain the [English](en/painting-profiles.md#guard-by-guard-comparison) /
[Russian](ru/painting-profiles.md#сравнение-guard-по-профилям) profile comparison.
The former exhaustive per-Guard program is now a diagnostic reference, not a
scheduled qualification campaign. Investigate concrete false blocks or missed
protections on demand. Distinguish technical integrity, user constraint,
artistic observation and unsupported conjecture. Never disable safety to
reduce refusals; no uncalibrated aesthetic authority or rigid style catalogue.

## Mandatory technical safety and release boundary

This is a finite agent-owned technical/release track, not an artistic backlog.
Existing runtime protection and review requirements remain unchanged.

- [ ] **P0 — Honest execution & authored-intent preservation (both profiles).**
  Add or consolidate a thin end-to-end contract regression: "correct the coat,
  preserve the background" (target layer 17, protected layer 9). Successful
  selection must result in paint on the observed target only and truthful
  receipts; refused/no-op selection must not paint or report success. Verify
  rollback/uncertainty and public outcome through the real compiler, Guard,
  native executor and journal boundaries using a controllable native harness.
  Preserve explicit operation boundaries, clip/replacement bounds, protection
  and separate-layer decisions through normalization and batching. Reuse current
  audit fixes and tests, add only missing cross-boundary coverage, and fix
  demonstrated defects rather than redesign the pipeline. No owner-led art
  test or new mandatory Guard call. [Detailed contract](PAINTING-WORK-DETAILS.md#honest-execution-intent).
- [ ] **Stop and recovery:** verify exact run/document/operation ownership of
  `photoshop_guard_request_stop`, delivered cancellation where supported,
  dispatch/claim/checkpoint fences and detached-job recovery; preserve native
  History, PSD integrity, correct owner/target and no replay of uncertain work.
  Use targeted automated and necessary disposable native checks. Never claim
  stock COS chat Stop cancels Photoshop mutations without end-to-end evidence.
  Do not require a COS fork/patch for PaintPilot distribution. Fix demonstrated
  safety defects immediately; do not defer them behind artistic work.
- [ ] **MCPB 1.8.0-preview.2 public release:** verify real supported-host install
  and upgrade from preview.1, stable identity/settings/data, both Photoshop
  Tools and Painting Mode, matching UXP, disposable edit/save/rollback and
  unauthorized mutation refusal, no uncertain replay. Verify matching clean
  reviewed commit/tag, artifact checksum and CI before publish/Registry update.
  Disclose experimental limits and stock COS Stop accurately. Do not call this
  a qualified Beta; [Release Hardening](RELEASE-HARDENING.md) retains the separate
  finite Beta qualification if that release is pursued. No announcement before
  actual publication; Reddit post follows release.

## Conditional engineering and research — not a queue of tests

Reopen only on concrete demand, defect or explicit authorization: local warp,
connected transforms, scene geometry, wider History/mask transactions, supplied
brush/stamp packs, calibrated independent Critic authority, deeper lighting or
material models, process video, portable hosts and 3D. Use retained work details
and matrix evidence rather than repeating prior tests. Independent human labels
are required only for claims that rely on calibrated human evaluation, not as
routine engineering blockers. Historical post-first-city patches are retained
for selective review, not a merge sequence or a mandatory artistic comparison.
Preserve original processes, immutable baseline/tag `3689249` /
`artist-first-city-baseline-20261014`, post-baseline tag
`artist-post-first-city-20261014`, bundle, evidence and licenses.

## Repository and release housekeeping (separate from painting)

- [ ] Decide separately whether to retire archived remote branch names
  `affix/readme-i18n-8c08` and `docs/consolidate-readme`. Preserve historical
  refs/bundles and translations; no deletion without explicit approval.
- [ ] Review evidence packs for optional publication and archived ignored
  diagnostics for possible deletion only with a path-specific, verified backup
  and separate authorization. No broad `git clean`, history rewrite or force push.

Maintain one `digital-painting` checkout/runtime, verify deployment fingerprints
when deploying, preserve all user PSDs, processes, journals, archives and
third-party attribution. Full prior cleanup criteria and branch/evidence paths
remain in the verified roadmap snapshot. See [release policy](release-policy.md),
[source independence](source-independence-audit.md) and [external intake](external-intake.md).
