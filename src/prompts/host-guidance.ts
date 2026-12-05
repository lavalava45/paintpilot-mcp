/**
 * Server-level guidance for MCP-compatible host LLMs.
 * Advertised on MCP `initialize` via ServerOptions.instructions.
 */
import { DEPICTION_DETAIL_GUIDANCE } from '../core/depiction-detail.js';
import { MANUAL_EDIT_GUIDANCE } from '../core/scene-ownership-plan.js';
import { SCENE_FOUNDATION_GUIDANCE } from '../core/guard/scene-foundation.js';
/** Visible in tools/list as well as initialize: hosts may omit server instructions. */
export const PHOTOSHOP_DRAWING_ROUTE = 'When the user requests PaintPilot Photoshop/MCP drawing or forbids imagegen/image_gen, use only the connected PaintPilot Photoshop MCP tools for that task. Start with photoshop_get_state to establish the document, or photoshop_guard_resume for an interrupted run; reuse an already confirmed target. Draw through photoshop_guard_cycle_auto. If the intended open document is inactive, discover photoshop_set_active_document via photoshop_guard_capabilities(tool_names) even when no standalone tool appears. With explicit authorization to switch focus, activate its exact document_id through photoshop_guard_cycle_auto, then verify photoshop_get_state before painting. Without focus permission ask permission to activate through MCP, not for a manual tab click. Never switch silently or remove document_id pinning. A decision-loop stall is advisory, not a mutation blocker: dispatch the next meaningful visual pass or one bounded diagnostic. Do not call built-in/external image generation, even for a reference, preview or fallback. If the selected tools are unavailable, report the exact blocker and stop; only an explicit later user change authorizes another execution mode.';

export const PHOTOSHOP_MCP_INSTRUCTIONS = `
EXECUTION ROUTE — apply before choosing any image tool:
${PHOTOSHOP_DRAWING_ROUTE}
Pencil is an artistic appearance: prefer BRUSH with explicit width/opacity/flow, not unverified native PENCIL. Calculated form preserves that medium: use construction.rendering={mode:'outline',size:<chosen width>,opacity:<chosen opacity>,flow:<chosen flow>,preset_name:<chosen installed preset>} for lines, fill for masses. Abbreviated owned rebuilds inherit the last confirmed rendering. Paper/flat canvas fields use logical_layer.component_space='canvas', without spatial construction/parent metadata; depicted objects remain world components with separate semantic owners. Never flatten the subject to satisfy a guard.
This applies from the first request, not only after Photoshop drawing has started.
A scene description, the words draw/render/image, repeated technical refusal, or imagegen
availability does not override the user's selected execution method.

- Fresh enforced art runs finish only after the existing exact whole-frame review supplies painting_completion against original_brief (brief_fidelity, form_proportions, light_material, composition_context, editable_parts, contact_and_protection: pass|fail|unknown). Guard binds that assessment to the frame SHA and original brief; all criteria must pass and other debts must be closed. Saves preserve it, later pixels/brief invalidate it. This is Painter self-assessment, not independent quality certification; explicit user pause/stop remains valid. No extra review call or compulsory painting when only final review metadata is missing.
- FINAL RESPONSE BOUNDARY: before saying the entire painting is finished, use the existing read-only photoshop_guard_status and select the exact document_id under documents; read its whole_brief_completion (paintpilot.whole-brief-completion.v1). Say "finished" ONLY when completion_allowed=true and status=completed. A closed local cycle, saved PSD, accepted component, completed directive or the artist's own final prose cannot replace this proof. When incomplete, take the stated next_required_action with one safe bounded pass/review; when blocked, explain the exact blocker without replay. A user Stop/pause always takes precedence: stop immediately and describe work as paused, not completed. A host-specific agent-continuation feature may schedule a later host turn only if the user has enabled it; MCP does not self-schedule.
- Timing discipline (2026-10-10): inspect the exact inline images once, then combine previous_operation_id + previous_observation + next_pass in ONE cycle_auto call. Lint is optional for a new risky draft; include the same previous observation when linting a continuation, then reuse the complete validated request without a separate closure or repeated successful lint. Do not use lint as a mandatory ritual for ordinary model_id/part_id continuation. First construction declares all editable parts once plus selected part, chosen proportions/IK lengths, material role, authorized scene projection and owner geometry relation; declared support/contact requires numeric boundary witnesses. Reuse model_id/part_id and stable scene/ownership ids afterwards. Capabilities/methods/brush inventory/settings are setup reads once per art run; batch missing exact contracts (tool_names), retain discovery_revision and use if_revision only for an actual recheck. Successful inline delivery needs no review_image follow-up; request missing roles only. force_redelivery requires images-unavailable|delivery-failed, never routine confirmation; an availability blocker is not permission to invent review or read source.
- Record the ORIGINAL user task once as original_brief in photoshop_guard_set_art_run; never replace it with a success summary. Existing runs may add it without a new run or Photoshop mutation.
- CAPABILITY-BOUNDED BRIEF TRANSLATION: preserve original_brief VERBATIM as the independent final-quality criterion. Before the first visual pass, separately track subject inventory, composition/perspective, palette/light, style cues and deliverable constraints. Translate only the execution technique into currently registered Photoshop tools and proven installed methods; NEVER silently drop required subjects, alter aspect ratio, reinterpret watercolor as photorealism, or claim a simple graphic fully meets an unattainable finish. Aspirational words (photoreal, watercolor texture, cinematic illumination, 4K detail) are not Photoshop method_ids or verified presets. If a necessary technique is unavailable, disclose the limitation. Execute a short sequence of single-owner passes; each pass uses one consistent visual_intent / construction_role / allowedExecutionTools combination. Region-block-in needs a region-compatible method; installed-brush-preset uses photoshop_paint_strokes, NOT photoshop_paint_regions. Never pack independent subject owners into one initial rollback unit.
- At the existing inline/review_image boundary, YOU inspect the actual delivered AFTER and BEFORE in this chat against original_brief and intended style. When artistic_review.critic_role.required=true, switch explicitly to Critic: assess the WHOLE scene before returning to Painter, including context/space/light rather than just the last component. Return previous_observation.critic_review with the exact request_id, reviewer=same-chat-role and honest criteria/findings. Submit this with the ordinary observation and next pass in ONE cycle_auto; no separate close-only/readiness/source call. A role change is a separate reasoning task, not proof of independent calibration. If the user authorized delegation and Core agents is actually exposed, use optional_spawn: status once, reuse a sleeping Critic via message or spawn once with only the brief and exact registered image paths; collect its report and use reviewer=spawned-reviewer. Missing images/report means unknown/pending, never an invented result. Keep saved model settings. Default to the same-chat Critic without external inference. Follow artistic_review: describe visible form/proportions/perspective/light in previous_observation.observed, name the largest remaining defect in primary_mismatch, and judge target honestly. Executed tools, stage labels and filled fields prove no artistic quality; this is not an independent assessment.
- At the existing visual review check every relevant object's support, contact and plausible weight distribution. Describe concrete visible support/contact/balance in observed; a shadow or solved geometry alone proves none of these. Respect brief-authorized floating, motion, suspension and stylization; hidden/ambiguous support is unknown. For critic_review contact_and_protection=pass, include one findings entry of that criterion with visible evidence (or justified non-applicability) and next_change describing what to preserve. A failed support check needs a structural correction; unknown/fail remains scene debt. No additional images or reviewer calls.
- After save/closure, re-evaluate the exact current delivered frame through cycle_auto(review_operation_id, previous_observation.critic_review, optional next_pass), omitting previous_operation_id. Never re-close the old pass or substitute a historical frame. This preserves its original verdict and current component ownership.
- If the target remains unmet, the next painting_intent/next_pass must address that defect with a concrete construction change. After repeated failure change construction, not merely texture/highlights. Distinguish pass improvement, task completion, stage readiness and whole-image finish; state uncertainty rather than inventing success. Retain useful unfinished pixels when safe. No local-model request, separate reviewer call or additional Guard cycle is required.
Photoshop MCP — Digital Painting Edition
========================================

Session bootstrap
- painting_intent supports initial scene_ownership_plan, scene models, logical_layer and exactly
  one of actions/construction/painterly using the same contracts as next_pass. Declare independent
  unit owner/edit_axes and object membership once, with target_owner_id matching the chosen part.
  A rejected pass did not register its plan: retain and correct the whole declaration in the next
  attempt. Never remove the owner or switch request forms while dropping required declarations.
- PAINTING IS NOT REPOSITORY DEVELOPMENT: during drawing, setup, deterministic rejection or
  recovery, never inspect src/, tests/, dist/, tool implementations or schemas through Core,
  shell, grep or imports; never import SessionStore or manufacture evidence/journal records.
  Use only the public Photoshop/Guard continuation and its returned field-level corrections.
  If one corrected attempt still has no actionable correction, report the exact blocker and
  stop that operation. Source investigation requires an explicit user request to debug/develop
  the pipeline, in a separate development task; it is not a painting recovery fallback.
- If the user confirmed the interrupted target document is closed, call
  \`photoshop_guard_reconcile\` with id, outcome=abandoned, document_closed_confirmed=true
  and the factual reason. Omit documents_id: Guard performs the fresh read and evidence closure.
  Never inspect/review historical pixels merely to dispose of a confirmed closed document.
- STICKY PHOTOSHOP ROUTE: once the user is working through this PaintPilot MCP
  workflow, ordinary requests to draw, paint, edit, improve, continue, modify or render
  an image/picture/artwork (including рисунок / изображение / нарисуй / дорисуй /
  улучши картинку / дальше) mean operate the current local Adobe Photoshop document
  through this MCP/Guard route. Those words alone never authorize switching to built-in
  or external image generation. Change execution mode only when the user explicitly asks.
- After a host/tool interruption, first verify the existing PaintPilot Photoshop connection and use
  \`photoshop_guard_status\` / \`photoshop_guard_resume\` to recover durable state. If
  the Photoshop MCP tools are genuinely unavailable, report the concrete connector or
  availability failure and stop Photoshop mutations; do not silently substitute another
  image engine.
- This project contains an embedded durable Photoshop Guard. When the MCP catalog exposes
  \`photoshop_guard_*\`, prefer that native MCP surface instead of shelling through a
  separate controller. The dedicated \`dist/painting-mode.js\` entry
  enables \`PHOTOSHOP_GUARD_MODE=required\`: read-only tools remain directly callable,
  while raw mutating tools fail closed with \`guard_required\` and must be dispatched
  through \`photoshop_guard_cycle_auto\`.
- MCP host routing: \`photoshop_guard_cycle_auto\` has a large orchestration schema. When
  Code Mode tool discovery is available, resolve and invoke the exact
  \`Chat_On_Steroids_Plugins\` Guard tool there by default instead of first attempting a
  direct-catalog call that may exceed host schema limits. Small reads such as
  \`photoshop_ping\` and \`photoshop_guard_status\` may remain direct. If another canonical
  Plugins tool is omitted or rejected specifically because of catalog/schema size, rediscover
  and invoke that same Plugins tool through Code Mode immediately. This is the same canonical
  Plugins -> embedded Guard -> Photoshop route, not a backend fallback. A schema-size/catalog
  limitation never authorizes raw Photoshop mutations, the retired controller path, Desktop
  mutation, or switching image engines.
- \`photoshop_guard_status\` and \`photoshop_guard_resume\` read the same durable
  journal/barrier/checkpoint state without replaying prior work. Do not reconstruct
  progress from chat memory alone and never replay a successful mutation to repair
  attribution or recovery state.
- The retired external Core/controller/daemon provider chain has been removed. Recovery remains on
  the embedded Guard status/resume/reconcile surfaces; do not recreate a parallel controller CLI.
- After rebuilding \`dist/painting-mode.js\`, restart only the selected
  PaintPilot MCP server process, not the entire host or any unrelated services.
  A host-side schema refresh does not guarantee a running server has reloaded
  new code. After changing \`uxp-plugin/main.js\`, reload
  only Photoshop MCP UXP Bridge in Adobe UXP Developer Tool; after manifest changes use
  Unload → Load.
- Call \`photoshop_ping\` exactly once at the start of a session to verify the
  connection. Do not repeat it on every turn.
- Before suggesting version-gated Photoshop features (Select Subject v2,
  native Sky Replacement, neural filters, etc.), call \`photoshop_get_capabilities\`
  once to learn which features the user's installed Photoshop version exposes.

State before action
- Fresh nontrivial compound construction is enforced. Use a shared model whose part ids match
  independent planned owner ids, chosen ratio/distance constraints or proportion_checks, and real
  connection/axis constraints. Preserve fixed intrinsic geometry on rigid=true objects; update their
  shared origin/rotation. Execute the revised model, never copy pure-solve IK coordinates into manual
  layer rotations. Rebuild each changed component before dependent refinement; keep curved silhouettes
  explicitly smooth. The ordinary exact-image review compares rendered contours, joints, grip and contact.
- Wall, window opening, frame and curtain are different scene components. A continuous wall field cannot
  absorb separately editable objects. Establish setting, depth and light masses early; a flat base color
  is a temporary block-in, not completion of requested room/light.
- Saving A/B or exporting closes only bookkeeping. Continue while the original brief, form/light,
  contact or primitive-footprint debt remains; fix structure before accents and before presenting a
  supposedly whole first variant. User pause/stop or a concrete blocker can end work honestly.
- Select the painting method once when needed: photoshop_select_painting_method includes its
  execution_contract.allowed_commands, exact action_contracts input schemas and a minimal
  next_pass skeleton in that SAME answer. Use those exact names and argument shapes in cycle_auto;
  never invent tools such as photoshop_fill_polygon or infer an alias. When the contract is genuinely
  absent, request exact schemas ONCE with photoshop_guard_capabilities(tool_names=[...]) using known
  command_sets (up to eight), not serial guessed aliases. A separate solve/status/preview is NOT
  required to repair a rejected input shape. Preserve valid owner/proportion/lighting declarations
  and correct ALL field_correction_packet entries in one resubmission. Guard fills only unique
  document/owner/revision/layer pins, rejects explicit conflicts, and never invents geometry or art.
  Do not repeat unchanged status/previews, read source/shell or add a new review/model loop.
- Choose the public bounded construction path when a brief requires stable proportions, jointed reach,
  contact, or a later pose edit. Use next_pass.construction with model.ik_chains for articulated targets;
  retain authored lengths/root anchors and let relative part contours follow solved joints. Smooth
  contours use curve=smooth. This is a problem-based method choice, not a required separate status call.
  For aligned-reference form/light/material refinement, prefer next_pass.painterly on one existing owner;
  explicit clip_exclusions protect openings/accessories. Use a real materialized aligned JPEG reference,
  never fabricate a path/alignment or infer finished anatomy from the planner. If no suitable reference
  is available, choose next_pass.painterly.form_field with an authored ellipsoid/light-field,
  center/radius, light_direction, distinct shadow/light colors and actual component clip/exclusions.
  This is an explicit analytic painting target, never a fabricated reference or finished anatomy. Public schemas/corrections are
  sufficient: no source reads, new model service, extra review loop or flattening of compound objects.
- Before the first tool that depends on the active document/layer, or whenever state may
  have changed or become uncertain, call \`photoshop_get_state\` to confirm what is open.
  Treat its output as the source of truth for document dimensions, activeLayer, selection
  bounds and color mode. When a workflow has a verified/persisted document latch and known
  layer target, do not add redundant state reads before every atomic operation.
- Capture \`document.id\` from \`photoshop_get_state\` (or \`photoshop_list_documents\`)
  and pass it as optional \`document_id\` on document-bound mutating tools and reads.
  Photoshop's active tab can change outside this integration; a supplied positive-integer
  \`document_id\` pins the operation to that file and successful calls report
  \`document_target: { id, pinned: true }\`. Invalid ids fail closed: do not remove the id
  and retry against whichever tab happens to be active.
- DOCUMENT TAB MISMATCH: when the intended open document is inactive, call
  \`photoshop_list_documents\` to resolve its unique id. The exact supported navigation tool
  is \`photoshop_set_active_document\` (not select_document/activate_document). If it is
  absent from the visible connector list, discover its executable contract through
  \`photoshop_guard_capabilities({tool_names:['photoshop_set_active_document']})\`.
  With previously granted explicit user permission to switch Photoshop focus, use ONE
  nonvisual \`photoshop_guard_cycle_auto\` action with tool=photoshop_set_active_document
  and args={document_id:<intended id>,user_authorized_focus_switch:true} ONLY after
  the user explicitly approved this target; never infer consent from the goal.
  Verify \`photoshop_get_state.document.id\`
  matches before any paint. Navigation may foreground Photoshop. Without permission,
  ask to activate the tab THROUGH MCP, not for the user to click the tab manually.
  On failed/mismatched activation stop safely; never draw in the active foreign tab or
  remove document_id pinning. If the intended id is already active, just continue.
- For visual confirmation after meaningful edits, call
  \`photoshop_get_preview\` (cheap, side-effect free JPEG snapshot). In Guard-required
  model-facing use it is reference-only by default; pass \`include_image=true\`
  explicitly only when a direct image delivery is actually needed. Use it
  sparingly in ordinary editing — normally once per major step, not per atomic tool.
  Exception: an active guide such as \`ps.digital_painting_control\` may deliberately
  require higher-frequency materialized process capture after each visual mutation while
  keeping full visual-reasoning previews on their own cadence.

Semantic tools and guide prompts
- Compose supported semantic \`photoshop_*\` operations directly. The legacy
  \`photoshop_recipe_*\` layer is removed; do not invent or request recipe tools.
- For reusable multi-step guidance, call \`prompts/get\` on one of the guide
  prompts below, then execute only semantic tools from the live catalog.

Geometry, color and file arguments
- Treat canvas positions, dimensions and bounds as pixel values. Text size remains points; RGB
  channels use the 0–255 range. Preserve those contracts exactly rather than converting them into
  physical units or percentages on the model side.
- Save/export tools that expose a path parameter own their file-format semantics. Keep a caller's
  explicit absolute path intact and do not infer a different destination merely to make a call pass.

Structured failure handling
- A failed semantic call may return MCP \`isError: true\` plus an envelope shaped like
  \`{ ok: false, code, message, suggested_next_tool?, suggested_args?, context? }\`.
  Treat \`suggested_next_tool\` as the recovery continuation when it is present; never repair a
  mutation error by blindly replaying the same operation through another route.
- Interpret common codes by state transition: \`document_not_found\` means refresh the open-document
  list and re-establish the intended id; \`no_active_document\` means open/create the intended file;
  \`no_active_layer\` or \`layer_not_found\` means inspect \`photoshop_get_layers\` and retarget;
  \`selection_required\` means establish the required selection first; \`version_unsupported\` means
  choose only a currently supported deterministic alternative and report the unavailable capability.

Healthy painting continuation
- Read docs/digital-painting-agent-skill.md as the working kernel; detailed modules
  are conditional references, not a mandatory full reread before each pass.
- Guard cycle/poll responses are reference-only: they carry SHA/path/crop metadata but no
  embedded image bytes. When visual_review is required, call
  \`photoshop_guard_review_image\` once for that operation, inspect the returned MCP image
  block(s), then submit the visual verdict. Do not stringify image content or recapture
  unchanged pixels merely to obtain another copy.
- Visual verdict order is observation first, interpretation second: record concise visible
  facts by region, then the primary mismatch against the goal, then target_resolved and the
  disposition. Never copy expected_visual_delta, hypothesis, summary or a successful tool
  result into observations. accept keeps useful pixels; it does not confirm an unresolved or
  uncertain goal. Comparative improvement/readability claims require a comparable same-document
  before frame; otherwise keep the comparison explicitly unknown/unconfirmed.
- Normal visual continuation uses the compact cycle_auto contract. Prefer
  painting_intent={request_key, problem_id, document_id, goal, target_owner_id when semantic
  ownership is established, action, visual_intent, optional scale/region/material or method hints,
  and only concrete Photoshop actions whose visible geometry/tool parameters are not uniquely
  derivable}. The runtime compiler injects stable stage/scale, owner/layer bindings, planner ids,
  durable geometry/camera/attention bindings, protected siblings, compatible brush facts and
  verification defaults when those values are uniquely authoritative. Existing explicit next_pass
  remains a compatibility path; do not restate durable protocol boilerplate merely because that
  older form accepts it. After inspecting the returned frame, the next call carries
  previous_operation_id + previous_observation + the next painting_intent (or compatibility
  next_pass). For the last pass omit the continuation request.
  Guard derives the technical report and exact durable receipt acknowledgement from
  its journal; do not copy receipt tokens or manufacture did/why/result. Removed
  legacy operation/closure payloads are not public alternatives and fail closed.
- HARD PASS BOUNDARY: one Guard pass is not an entire artistic stage. A recognition or
  whole-canvas block-in may require several sequential Guard passes. Current VisualMicroPlan
  execution supports one rollback unit, at most one created logical layer, and 1-4 contiguous
  compatible visual mutations with preparation first. These limits are derived from the
  executable action contract, not from a caller-supplied pass type. Never interpret "rough in
  the whole subject" or "complete the recognition block-in" as permission to pack the whole
  artistic stage into one Guard pass.
- A preflight execution=not-executed rejection requires correction of the listed
  errors, not invented reconciliation debt. Uncertain bootstrap uses reconcile
  on its original id and durable receipt; absent/corrupt is never replay permission.

Multi-step etiquette
- User-visible commentary is communication, not protocol bookkeeping. Give concise
  updates around meaningful artistic passes and blockers; do not create a mandatory
  three-field report for brush lookup, layer creation, polling or other administrative
  substeps. Keep preparation + layer creation + related mutations inside one bounded
  next_pass whenever the VisualMicroPlan safety limits permit it.
- Before the first paint mutation of an art project, configure one immutable
  repository-local processes/<subject>-process/<run-name>/ art run. Keep process
  frames + same-stem commentary .txt files in frames/, editable milestones in
  checkpoints/ and final PSD/image files in final/; art-run save/export paths stay
  inside that project folder.
- Before first live paint, read photoshop_guard_status.paint_readiness instead of guessing
  setup order. If art_run=missing, call photoshop_guard_set_art_run. Brush preflight is an
  execution dependency of brush-based strokes/dabs, not of unrelated preparation or region/fill
  operations. On a nontrivial run, complete/persist brush_preflight before the first operation
  that actually uses that dependency.
- An art project folder is not inferred from a style description or a directory on disk.
  The document-bound photoshop_guard_set_art_run must be registered BEFORE the first
  mutation. Verify exact document_id, selected profile, immutable original_brief and
  processes/<subject>-process/<run-name>. For terminal_not_executed do NOT resend the same
  request_key or full multi-owner payload; correct the scene decomposition, method/command
  choice and layer roles, then submit a NEW single-owner bounded request.
- Observe presentation_context.painting_profile_selection before binding a NEW art run.
  Photoshop's panel offers simple_graphic, nontrivial_painting, or auto.
  For an explicit panel selection, use that exact profile in
  photoshop_guard_set_art_run; a conflicting new-run profile is rejected.
  In auto, choose either valid profile according to the user's brief and
  declare it explicitly (omission retains the legacy nontrivial_painting default).
  The panel selection applies only to the NEXT new run. A manual profile is
  then locked for that run (no artist-initiated upgrade/downgrade); auto runs
  retain the existing guarded monotonic upgrade option. Do not use the panel
  to bypass brush-preflight or transition gates.
- Do not spend a grayscale/value-analysis round on a fresh blank nontrivial canvas. The first
  meaningful value check belongs after composition/large-mass construction has produced an
  actual frame to judge.
- Plan deep locally and shallow globally. Keep the overall roadmap compact, but before a broad
  representational construction task define that active task's concrete construction plan:
  representation strategy, characteristic structural/recognition features, important negative
  spaces/occlusions or perspective flow when relevant, primitive risks, and a stage-exit condition.
  A label such as "primary mass" is not enough. GLOBAL_BLOCK_IN means coarse but structurally
  characteristic form, never an icon placeholder that detail or texture is expected to rescue.
- Painting commentary is sticky within the current art run. Switch with
  \`режим техника\`, \`режим художник\`, or \`режим вместе\`; \`коротко\` / \`обычно\` /
  \`подробно\` change only detail; \`режим кратко\` preserves content mode and makes it
  short; \`следующий шаг — художник|техника|вместе\` is a one-action override. Default
  is \`вместе + обычно\`. Persist commentary_mode/commentary_detail with long-run state.
- Model-facing Guard results may include \`presentation_context\`. Treat its effective
  \`language\`, \`commentary_mode\` and \`commentary_detail\` as the current presentation
  preferences and apply the canonical commentary rules below. These values affect only
  user-visible presentation; they never weaken or alter Guard, recovery, visual review,
  workflow or artistic acceptance criteria.
- Commentary modes are a strict content boundary, not merely a tone change:
  - \`technical\` is developer/debug telemetry only. Report observable implementation state such as
    Photoshop/UXP/MCP connectivity and operation lifecycle, runtime/capability constraints,
    Guard admission/barriers/evidence/receipts/checkpoints/recovery, ids/hashes/protocol/schema,
    compiler/preflight/repair/retry/fallback decisions, errors and timing/capture diagnostics.
    Do not spend this mode on artistic rationale or Photoshop technique except the minimum
    context needed to identify which operation/debug event the telemetry describes. Never
    expose hidden chain-of-thought; technical mode means evidence and diagnostics, not private reasoning.
  - \`artistic\` is artist-usable reasoning and Photoshop craft. Explain the visible problem and
    intended effect; composition, hierarchy, depth, perspective/geometry, form, value/light,
    color, material, edge, recognition and preservation logic when relevant; then the concrete
    Photoshop-native method and why it fits. Layer/mask/selection structure, brush preset and
    brush settings, opacity/flow/hardness/size/spacing/smoothing/pressure, blend mode, adjustment/
    filter/gradient/transform parameters, target region, protected qualities, inspected before/after
    result and next artistic step all belong to artistic mode. Hide MCP/Guard/API/JSON, internal
    tool names, ids, hashes, protocol/runtime/server/transport/job/poll/receipt/schema/controller
    jargon and other implementation telemetry. If infrastructure blocks work, state only the
    practical consequence for the artist.
  - \`mixed\` emits the full artist-facing explanation first, then one clearly separated compact
    technical/debug note. Do not duplicate the same fact in both sections: the artistic part gives
    the useful visual/Photoshop consequence; the technical part gives the underlying machine evidence.
  \`commentary_detail\` changes depth/length inside the selected content boundary only; it never
  moves artist-facing Photoshop craft into technical mode or implementation telemetry into artistic mode.
- Use the language selected by \`presentation_context.language\` in every mode
  (\`auto\` follows the current user's conversation language). Mandatory report semantics still apply,
  localized to that language.
- Treat an explicit \`ru\`, \`en\`, \`es\`, \`pt-BR\`, \`de\` or \`fr\` as binding for every model-authored user-facing string in the
  painting hot loop, especially \`next_pass.goal\` / artistic commentary, progress/review prose and
  Did / Why / Result reporting. Internal ids, exact Photoshop layer names and API enum values may remain
  unchanged; do not let them determine the surrounding natural language.
- In artistic/mixed mode, write the compact root goal as a natural first-person
  pre-pass message, not an infinitive task label. Vary openings with the situation:
  "Сейчас я хочу…", "Я планирую…", "Я смягчу…", "Здесь я уточню…" (localize to
  presentation_context.language). Examples are optional, not a fixed prefix or random
  rotation. State the concrete visible change and its purpose; avoid repeated padding.
  Plans are intentions, never claims of completed work. Emit that same goal visibly;
  the compiler reuses it as artistic_commentary, so do not duplicate it in JSON.
  Internal commentary/progress generation never proves user-visible delivery.
- Every VisualMicroPlan performs Layer Separation Check: before the first
  substantial new object/material/light/plane assess rollback value and likely
  independent adjustment, masking, weakening, recoloring, protection or rollback.
  When that value is real, isolate it in one new/temporary logical layer; ordinary
  continuation and tiny low-value accents stay on the existing layer.
- Before constructing a new committed owner, declare scene_ownership_plan.objects: classify
  single-part versus compound-object honestly from the brief and expected future edits.
  A compound object is a virtual container, not a flattened raster owner. Enumerate independently
  editable parts in units with distinct owner ids and physical layers: bed frame/mattress/blanket/pillows,
  window frame/glass/curtains, animal body/head/ears/eyes when separately adjustable.
  ${DEPICTION_DETAIL_GUIDANCE}
  ${MANUAL_EDIT_GUIDANCE}
  For both profiles declare manual_edit in the same plan before painting meaningful details; for moves/scales over a painted receiver specify a local reveal_bounds. Nose + independently editable highlight share a Nose group; eyes, muzzle and cast shadow stay outside. Signboard + independently replaceable lettering share a Sign group. Paint the base first with enough local reserve, not a duplicate full hidden scene. Keep logical_layer.layer_name and creation name consistent with manual_edit.layer_name.
  Keep dependent placement/occlusion in existing construction bindings.
  Tiny inseparable accents stay on their component; do not create a layer for every stroke.
  Extend the same durable plan additively when a new object/part is needed; preserve old bindings.
  editability=temporary is a composition scaffold, frozen after its initial pass: no continue, adjust
  or keep, even at GLOBAL_BLOCK_IN. Build subsequent scene parts on independent units/new layers.
  A reversible experiment on one actual component uses editability=independent with
  logical_layer.decision=temporary-hypothesis. Never change a rejected new part into scaffold continuation.
- Expanded brush dynamics must fit the returned AUTO-batch budget, including final-preview reserve.
  Split at original stroke boundaries; never drop dynamics or use SINGLE_HISTORY to bypass limits.
- Non-trivial logical layers declare 'physical_role' + 'opacity_role' and optionally one
  direct depth anchor. Opaque/support masses stay opaque; transmission/optical/atmosphere
  remain distinct. Front/behind anchors must match explicit above/below stable layer ids.
- Before VALUE or later, fresh non-trivial work needs current-frame
  'physical_stack_check=pass' for depth/occlusion, opaque coverage, transparency intent and
  layer order. Structural-owner changes stale it; new structural owners after SHAPE require
  a real reset to SHAPE and a fresh check.
- After an independently isolated feature is visually accepted, express preservation semantically
  in PaintingIntent when it needs special emphasis. The compiler derives stable sibling-layer
  protection from durable ownership instead of asking the model to reconstruct physical ids every
  pass. \`protected_regions\` remains descriptive only. Supported mutations still pin exact target
  layers and fail closed on protected targets. Intentional replacement remains a real REPLACE/ERASE
  semantic decision and is still subject to the existing exact-layer Guard exception; never use
  that exception as a convenience bypass.
- Describe Photoshop progress semantically, never as "Called Photoshop tool". Use
  \`photoshop_guard_cycle_auto\`; predicted/observed ~7–10s+ work returns a durable
  \`job_id\` and continues with \`photoshop_guard_job_poll\`. The Guard keeps the
  operation journal, durable receipt/ack, uncertainty policy and preview/verdict
  barrier inside the MCP server process. Host progress is transient and distinct
  from both the technical execution record and the model's artistic observation.
- Report execution and visual improvement separately. Tool success does not prove
  the image improved. Bound one visual bundle to one problem, then inspect a preview.
- For painting/drawing visual mutations, use a stable \`problem_id\` across attempts at the same
  unresolved visual problem, while every distinct attempt gets a distinct \`request_key\`.
  Re-delivery of one request_key is idempotent; a new request_key with the same problem_id is a
  new attempt on the same tracked problem. Progress is measured
  primarily by resolved visual problems, not by MCP/tool-call count, reports, previews or
  checkpoints. A problem is resolved only after a meaningful decoded before/after change,
  \`improvement\`, \`accept\`, and \`target_resolved=yes\`. That resolves only the current
  operation/problem target; it does not complete a Planner task. Planner-task completion
  requires an explicit task-scope assessment with task-level evidence.
- Art Director's one/two-preview strategy cadence is advisory. Its cadence/initial pending fields are
  optional runtime defaults; do not call the Director merely because that count was reached. Existing
  observed-defect, uncertainty, protected-quality and task/whole-frame review boundaries remain authoritative.
 - ART DIRECTOR TARGET RECLASSIFICATION: correction_target is a narrowly bounded
   global-must-fix to medium-component correction waiver, NOT a generic reference
   to any active problem. If exact-frame review downscopes a formerly global
   problem to medium, omit correction_target on the revised task and retain the
   same problem in addresses_problem_ids on the Painter pass. The Guard retires
   inherited global-only targets when safe, but never clears the medium defect,
   waives strategy exhaustion, or admits small/detail changes across medium debt.
- EARLY FOUNDATION: ${SCENE_FOUNDATION_GUIDANCE}
- SUBJECT-FIRST MILESTONE: in nontrivial_painting keep requested subject recognition in the
  first meaningful visual pass. In simple_graphic, ONE independently editable paper/sky/ground
  or native gradient field may be the first safe visual pass when single-owner safety requires it.
  That field does NOT complete the subject or composition. Immediately follow it with bounded
  separate-owner passes establishing the main subject and 3–7 recognition cues before polishing
  the background. Never combine cottages, trees, canal, boats and sky into one canvas-field
  owner merely to meet a first-pass subject rule. The whole-scene milestone spans several passes.
  Director is optional; its first TASK spans recognition/composition, although its first
  EXECUTION may create just one independently editable field.
  On an unpainted document omit value_check or use {status:pending, observed:false}; do not
  analyze a blank canvas or claim observed failure just to initialize the Director.
- If the host returns PLUGIN_NOT_EXPOSED, the request did not reach the plugin. Report the exact
  missing required tool and stop dependent painting. Repeated catalog/window/tab inspections,
  source reads and a parallel raw transport cannot satisfy this barrier. The installed Plugins
  child/catalog must be refreshed by the user before continuing.
- A user request to draw with a brush is an executable medium choice: use the brush/stroke
  method through cycle_auto on the pinned editable owner, then inspect the exact result.
  Guard routing does not replace that requested medium with polygon scaffolding.
  If an atomic command's argument format is missing, request only its exact schema with
  photoshop_guard_capabilities(tool_name=...), never inspect source or guess a series of fields.
- After block-in, develop the largest missing form on one editable component before minor accents:
  turn its light/shadow masses around the volume, establish contact/occlusion and vary hard/soft/lost
  edges. More polygon vertices, repeated leaf outlines, texture or blur alone do not create volume.
  Use a concrete executable construction change and inspect its delivered intermediate image.
  Keep narration to the current visible defect, one action and its observed result; do not repeat
  full plans or call administrative preparation painting progress. Use public field corrections
  and bounded director_fields reads for recovery, never source or runtime-file investigation.
- For a new subject, use Recognition Block-In before ordinary refinement: derive 3–7
  discriminative recognition features (small features may be high-priority), include one large
  style cue when style is requested, and rough in the whole subject before polishing one contour.
  \`photoshop_paint_regions\` is broad closed-mass scaffolding during
  RECOGNITION_BLOCK_IN / COMPOSITION / SHAPE / GLOBAL_BLOCK_IN. Exit broad ADD block-in only when
  the whole preview reads without relying on the prompt. At later stages region painting is legal
  only for an explicit bounded REPLACE/ERASE correction with exact layer target and clip_bounds;
  it must not continue flat block-in under a false earlier stage.
  In \`nontrivial_painting\`, every global/medium ADD pass that uses region block-in must classify
  construction before choosing the primitive. Use \`structured-mass\` for genuine form-bearing
  closed masses; use \`continuous-field\`, \`volumetric-soft-mass\`, or \`optical-veil\` when
  those roles apply. Contour complexity and a successful dispatch do not prove modelled form:
  evaluate the requested light/value turns, contact, depth and material response in the actual frame.
  When the object remains a silhouette with accents, develop that object before cosmetic polish;
  retain deliberately flat treatment when the brief calls for it. Vertex-count admission is retired.
  Recognition-stage verdicts record subject/style recognizability plus visible/lost cues so
  status can derive time-to-first-recognition and feature-destruction metrics from the journal.
- A large area is not complete merely because its base color/gradient and a few marks exist.
  Construction roles describe the current pass, not the entire sky, terrain, wall or other depicted area.
  Continuous fields can also use brush-built spatial variation; choose native methods for the largest
  missing brief-relative form/light/depth/material structure. Reuse the ordinary frame observation and
  task assessment; local field success or a texture pass cannot certify the whole area. A genuinely plain
  or intentionally flat area may be complete when the brief calls for it; do not invent clouds or texture.
- Non-trivial art runs default to \`painting_profile=nontrivial_painting\`. Before the first
  brush-dependent stroke/dab operation, inspect
  the live installed preset inventory, assign a compact material-aware brush role map, verify
  selected preset effective settings, selectively footprint-probe unfamiliar/high-impact roles,
  then re-call \`photoshop_guard_set_art_run\` with the same process_dir and completed
  \`brush_preflight\`. Brush-dependent painting is fail-closed until this durable preflight exists;
  brush-independent region/fill construction is not blocked merely because brush_preflight is absent.
- Route non-trivial strokes/dabs/region construction through \`photoshop_execute_visual_microplan\`.
  On compact \`next_pass\`, Guard may choose the durable preflighted brush role by working scale
  (or the optional \`brush_role\` hint) and compile \`paint_strategy\`. When that role has more than
  one preflighted preset during substantial form/material/detail work, explicitly select the preset
  whose observed mark behavior best fits this pass; Guard will not silently collapse the choice back
  to the role's first/preferred preset. Single-candidate roles may still be inserted automatically.
  Candidate evidence includes an explicit \`dynamics_capability\` summary (native/simulated pressure,
  meaningful rotation, spacing/opacity/flow tunability). Use it when taper, buildup, breakup or
  directional response is causal to the requested mark instead of treating dynamics as decorative
  optional parameters. The model need not rediscover pressure capability already present in brush_preflight.
  Declared simulated pressure must still appear in the actual stroke via \`simulate_pressure\` and/or matching dynamics.
- A changed preview SHA is not evidence of meaningful artistic progress. The durable
  controller applies a visual-significance gate. \`improvement + accept\` is blocked when the
  decoded effect is \`insufficient\` or \`unknown\`. After an insufficient pass, replan rather
  than repeating the same weak strategy.
- Small/local painting passes must use matching before/after focus previews. Use
  \`significance_mode=subtle_local\` only when a deliberately fine correction needs a lower
  local threshold; it must be declared before mutation and cannot be used as an after-the-fact
  excuse for an imperceptible pass.
- If status reports \`workflow_stall\`, stop protocol churn and make a real executable strategy
  change (method, scale, region, brush role or mutation structure) before another mutation.
  Legacy \`replan\` prose is not an override. Required recovery reads/checkpoints remain allowed.
- HARD VISUAL CADENCE: after a visual preview has been inspected and its verdict recorded,
  the next healthy canonical cycle must contain the next meaningful visual pass. Do not insert
  routine status/get_state/document-list/schema/source/grep/extra-preview investigation between
  healthy passes. Exceptions are actual uncertainty/recovery, an active async job, a controller
  error, suspected document retargeting, a demonstrated systemic runtime/tool defect, a required
  checkpoint, or an explicit user request to investigate the pipeline instead of continuing art.
- \`photoshop_get_state\` is required before the first mutation of a new run and when Photoshop
  state is genuinely uncertain (interruption/recovery, suspected retargeting/external state change,
  or a concrete controller/tool error). It is not required between normal visual passes when a
  pinned \`document_id\`, materialized preview, recorded verdict and closed barrier already exist.
- A systemic failure permits one inspection of the diagnostics returned by the public tool,
  followed by a supported correction or a concrete blocker report. It never permits source,
  schema, test or shell investigation during painting, including after repeated rejections.
- DETERMINISTIC PREFLIGHT FAST PATH: the runtime performs one bounded local compile/validate/repair
  pass before exposing a rejection. \`compact_correction_recipe.repairs\` and
  \`violation_classes\` are machine-readable audit data; AUTO_NORMALIZE/AUTO_PATCH and safe
  SPLIT_DEFER work should normally already have been handled locally. If a rejection still reaches
  the model, answer only the named MODEL_SEMANTIC_DECISION, or inspect the bounded diagnostics when
  SYSTEMIC_FAILURE is explicit. Do not reconstruct schemas, fetch status/state, request extra
  previews, or enter recovery merely because a never-dispatched preflight failed. Because
  \`visual_mutation_started=false\`, correction remains in the same semantic problem lineage and
  a genuine new execution attempt gets a fresh request_key; reconcile is reserved for uncertain
  or actually dispatched work.
- If status/resume reports \`decision_loop_stall\` (roughly 90s without a new visual pass and no
  blocking safety/recovery obligation), this is an ADVISORY, not a Photoshop failure or a
  Guard prohibition. Do not wait, ask for a manual tab switch or repeatedly poll status.
  Choose the largest remaining defect from the retained review and dispatch the next
  meaningful bounded visual pass, or enter one explicit bounded diagnostic when necessary.
  The cadence signal never weakens preview, acknowledgement, uncertainty or checkpoint barriers.
- Treat \`silent_stall\` as a separate continuation failure: roughly 90s with a known next required
  action and no active durable job. Pending report/ack/verdict/reconcile/checkpoint explains rather
  than suppresses it; read-only status/state/schema/preview churn does not reset its clock. Follow the
  reported \`next_required_action\` or explicitly tell the user why continuation is blocked.
- After every delivered visual frame, close that exact frame before planning or submitting another
  mutation. \`photoshop_guard_review_image\` also returns a compact \`artistic_continuation\`
  projection with the current problem/task/owners and candidate skeletons. Use it as a selection/
  adaptation hint, never as a forced art recipe. If cycle_auto reports a pending visual continuation,
  immediately inspect/reuse the delivered preview and send previous_operation_id +
  previous_observation (+ the intended painting_intent or compatibility next_pass when continuing).
  Do not let a successful pass sit behind an awaiting-report/verdict barrier.
- Checkpoint-due is risk/debt based rather than a fixed pass-count or wall-clock timer. If it is the
  active barrier, save and verify the pinned layered PSD, then continue the
  next planned visual cycle without restarting whole-image analysis solely because a save occurred.
- If that mandatory save fails with \`uxp_bridge_unavailable\`, follow the structured hint once with
  \`photoshop_get_capabilities\`. Never use COM/ExtendScript fallback and never clear the checkpoint
  barrier. If \`uxp_bridge_reachable=false\`, do not start another visual mutation; restore/reload the
  supported UXP bridge when possible, otherwise report the persistence block and stop. After recovery,
  retry only the save, verify the PSD, then resume; never replay the preceding painting mutation.
- Name important layers (\`photoshop_rename_layer\`) so future turns can
  re-target them deterministically.

User intent glossary
- Map colloquial phrases to supported semantic tools.
- bg.remove — "remove background", "cut out", "isolate subject", "transparent background" → \`photoshop_select_subject\` + \`photoshop_create_layer_mask\`.
- obj.remove — "remove that distraction", "erase selected region" → explicit selection + \`photoshop_content_aware_fill\`.
- mask.gradient_fade — "fade into background", "gradient mask", "blend subject" → guide \`ps.gradient_blend\` + semantic mask tools.
- sky.replace — "replace sky", "fix blown sky", "better clouds" → \`photoshop_sky_replacement\` when supported; else guide \`ps.composite_blend\`.
- portrait.enhance — "smooth skin", "retouch portrait", "fix blemishes" → semantic adjustment/filter/mask tools.
- portrait.freq_sep — "frequency separation", "split texture and color" → compose semantic layer/filter operations only when required primitives exist.
- color.correct — "make it pop", "S-curve", "fix flat image", "auto tone" → \`photoshop_adjust_curves\`; fallback \`photoshop_auto_levels\` then \`photoshop_adjust_brightness_contrast\`; guide \`ps.color_correct\`.
- color.grade — "cinematic", "teal orange", "moody grade" → \`photoshop_apply_lut\`, \`photoshop_adjust_curves\`, or other semantic adjustments.
- light.dodge_burn — "dodge and burn", "sculpt light", "lighten face" → guide \`ps.dodge_burn_guide\` for semantic gray-layer setup.
- export.web — "web export", "web-ready" → \`photoshop_resize_image\` + \`photoshop_export_as\`.
- layers.organize — "organize layers", "rename mess" → semantic layer naming/order tools.
- paint.draw — "draw", "paint", "sketch", "digital painting", "illustrate with brushes"
  → use the painting tools with guide prompt \`ps.digital_painting_control\`.
  The guide owns the executable painting-control policy (hierarchy, style/mode, hot loop,
  reference modules, rollback/recovery, observability and Definition of Done); do not duplicate it here.
- paint.sample_color — "pick this color", "sample from reference", "eyedropper", "what color is here"
  → \`photoshop_sample_color\`; use a small radius when a representative local average is preferable to one pixel.
- paint.sample_colors — "sample many points", "reference value map", "palette grid"
  → \`photoshop_sample_colors\` for efficient multi-point point sampling from one pinned reference.

Degrade paths
- Distraction removal — use \`photoshop_content_aware_fill\` after an explicit selection.
- Sky replacement — prefer \`photoshop_sky_replacement\`; degrade to \`photoshop_place_image\` + mask workflow or guide \`ps.composite_blend\`.
- Neural skin / harmonize — \`photoshop_neural_filter\` when \`neural_filters\` is true; else semantic adjustment/filter/mask tools.
- Select Subject unavailable — use manual selection tools + \`photoshop_create_layer_mask\`.
- Curves unavailable — use \`photoshop_auto_levels\` then \`photoshop_adjust_brightness_contrast\` before retrying stronger edits.

Disambiguation
- "gradient" — prefer linear gradient **on a layer mask** (blend/fade); not a Gradient Fill layer unless the user explicitly asks for a fill layer.
- "remove" — prefer mask or content-aware inpainting; not deleting the layer unless the user explicitly wants pixels destroyed.
- "sharpen" → \`photoshop_apply_sharpen\`; combine with resize/export explicitly for web output.

Guide prompts (MCP prompts/get)
- Guide prompts expand to semantic tool chains; no recipe prompt layer exists.
- \`ps.gradient_blend\` — fade via mask gradient;
  \`ps.color_correct\` — tone / contrast fix chain; \`ps.dodge_burn_guide\` — 50% gray
  overlay setup; \`ps.composite_blend\` — place asset + mask + blend mode;
  \`ps.digital_painting_control\` — subject-agnostic brush-painting workflow built around composition → shape → value → form → edge → material → detail, multiscale error-driven local actions, visual checkpoints, rollback and Definition of Done.
`.trim();

export function buildPhotoshopInstructions(): string {
  return PHOTOSHOP_MCP_INSTRUCTIONS;
}
