import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  readBrushPackRecord,
  resolveBrushPackRecordDirectory,
  type BrushPackIngestionRecord,
  type BrushPresetOccurrence,
} from './brush-pack.js';
import { effectiveSettingsFingerprint } from './brush-method-evidence.js';
import { PAINTING_VISUAL_INTENTS, type PaintingVisualIntent } from './painting-method-palette.js';
import { RUNTIME_STATE_VERSION, UXP_BRIDGE_REVISION } from './guard/protocol-version.js';
import { readBrushProbeOperation, listBrushProbeOperations, normalizeFootprintIntent, validateFootprintTraits, inferFootprintQueryTraits, validateFootprintSampleModes, type FootprintTraits, type FootprintSampleModes } from './brush-probe-operation.js';

export const BRUSH_PACK_MEDIA_PROFILE_PROTOCOL = 'photoshop.brush_pack.media_profile.v1' as const;
export const BRUSH_PACK_STAMP_PROFILE_PROTOCOL = 'photoshop.brush_pack.stamp_profile.v1' as const;

export const MEDIA_MARK_CHARACTERS = [
  'soft', 'hard', 'broken', 'bristly', 'directional', 'granular', 'glazing', 'textural', 'smooth',
] as const;
export type MediaMarkCharacter = (typeof MEDIA_MARK_CHARACTERS)[number];

export type BrushPressurePolicy =
  | 'none'
  | 'native-preset'
  | 'simulated-size'
  | 'simulated-opacity'
  | 'simulated-size-opacity';

export interface BrushHostState {
  backend: string;
  runtime_revision: string;
  bridge_revision?: string;
}

export interface BrushPresetState extends BrushHostState {
  preset_name: string;
  occurrence_index: number;
  effective_settings: Record<string, unknown>;
}

/** Installed inventory is observed by the runtime, never asserted by the model. */
export interface InstalledBrushInventory {
  id: string;
  presets: string[];
  runtime_instance_witness: string;
}
export function resolveInstalledBrushInventory(raw: Record<string, unknown>, witness: string): InstalledBrushInventory {
  if (!witness || raw.truncated !== false || !Array.isArray(raw.presets) || raw.total !== raw.presets.length
    || !raw.presets.length || raw.presets.some(name => typeof name !== 'string' || !name.trim()))
    throw new Error('installed_brush_inventory_unverified: require complete native inventory and runtime identity');
  const presets = raw.presets as string[];
  return { id: 'installed-inventory-sha256:' + sha256(stableJson([witness, presets])),
    presets: [...presets], runtime_instance_witness: witness };
}
export function assertUniqueInstalledPreset(inventory: InstalledBrushInventory, name: string, index: number): void {
  if (index !== 0 || inventory.presets.filter(item => item === name).length !== 1)
    throw new Error('brush_preset_identity_ambiguous: exact unique installed name required; duplicate occurrences cannot be selected by name');
}
type ProfileSource = { brush_pack_id?: string; installed_inventory_id?: string };
/** Separate from attribution: both sources must bind the same observed catalog. */
type ProbeBinding = { probe_inventory_id?: string; receipt_state?: 'completed' };
type ProfileOptions = { recordDirectory?: string; now?: string; installedInventory?: InstalledBrushInventory };
function sourceKey(source: ProfileSource): string {
  if (!!source.brush_pack_id === !!source.installed_inventory_id) throw new Error('brush_profile_source_required: choose imported pack or installed inventory');
  if (source.brush_pack_id?.startsWith('installed-inventory-sha256:'))
    throw new Error('installed_inventory_is_not_imported_pack');
  return source.brush_pack_id ?? source.installed_inventory_id!;
}

export interface BrushProbeEvidence {
  preview_path: string;
  preview_sha256: string;
  operation_id: string;
  region_bounds?: { left: number; top: number; right: number; bottom: number };
}

export interface BrushProbeReceipt extends BrushPresetState, ProbeBinding {
  protocol: 'photoshop.brush_pack.probe_receipt.v1';
  brush_pack_id?: string;
  installed_inventory_id?: string;
  probe_operation_id: string;
  evidence: BrushProbeEvidence;
  identity_readback?: Record<string, unknown>;
  restoration?: Record<string, unknown>;
  pixel_evidence?: Record<string, unknown>;
  layout: Record<string, unknown>;
  recorded_at: string;
}

/** Native receipt completion and preset selection are not pixel-effect proof. */
export function verifiedBrushProbeExecution(input: {
  identity_readback?: unknown; restoration?: unknown; pixel_evidence?: unknown;
}, preset: string): boolean {
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const identity = record(input.identity_readback);
  const restored = record(input.restoration);
  const pixels = record(input.pixel_evidence);
  const positiveCount = (value: unknown) => typeof value === 'number'
    && Number.isSafeInteger(value) && value > 0 && value <= 960 * 820;
  return identity.selection === preset && identity.after_dabs === preset && identity.after_strokes === preset
    && restored.verified === true && Number.isSafeInteger(restored.document_id)
    && Number(restored.document_id) > 0 && typeof restored.preset === 'string' && !!restored.preset.trim()
    && pixels.target_status === 'changed' && pixels.target_nontransparent_pixels_before === 0
    && positiveCount(pixels.target_nontransparent_pixels_after)
    && pixels.composite_status === 'changed' && positiveCount(pixels.composite_changed_pixels);
}

/** A footprint observation does not attest a preset or an imported pack. */
export function verifiedBrushFootprintExecution(input: Record<string, unknown>, requestedName: string): boolean {
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const identity = record(input.identity_readback);
  const restored = record(input.restoration);
  const pixels = record(input.pixel_evidence);
  const config = record(input.configuration_evidence);
  try { validateFootprintSampleModes(config.sample_modes); } catch { return false; }
  const positiveCount = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 960 * 820;
  const batchChanged = (value: unknown) => {
    const batch = record(value);
    return batch.protocol === 'photoshop.footprint.target_pixels.v1' && batch.target_status === 'changed'
      && batch.component_size === 8 && positiveCount(batch.target_changed_pixels);
  };
  return [identity.selection, identity.after_dabs, identity.after_strokes].every(name => name === null || name === requestedName)
    && config.stable_after_dabs === true && config.stable_after_strokes === true
    && Object.keys(record(record(config.raw_options).currentToolOptions)).length > 0
    && restored.observed_configuration_verified === true && restored.empty_workspace_verified === true
    && restored.color_verified === true && pixels.target_status === 'changed'
    && pixels.target_nontransparent_pixels_before === 0 && positiveCount(pixels.target_nontransparent_pixels_after)
    && pixels.composite_status === 'changed' && positiveCount(pixels.composite_changed_pixels)
    && batchChanged(pixels.dabs) && batchChanged(pixels.strokes);
}

export interface MediaBrushProfileInput extends BrushPresetState, ProbeBinding {
  brush_pack_id?: string;
  installed_inventory_id?: string;
  usable_visual_intents: PaintingVisualIntent[];
  material_roles: string[];
  mark_character: MediaMarkCharacter[];
  useful_scale_range: { min_px: number; max_px: number };
  edge_behavior: 'soft' | 'hard' | 'broken' | 'variable' | 'directional' | 'unknown';
  buildup_behavior: 'glazing' | 'opaque' | 'layered' | 'granular' | 'streaking' | 'unknown';
  rotation_meaningful: boolean;
  recommended_pressure_policy: BrushPressurePolicy;
  known_caveats: string[];
  evidence: BrushProbeEvidence;
}

export interface MediaBrushProfile extends MediaBrushProfileInput {
  protocol: typeof BRUSH_PACK_MEDIA_PROFILE_PROTOCOL;
  profile_id: string;
  effective_settings_fingerprint: string;
  recorded_at: string;
}

export const STAMP_INTENDED_USES = [
  'foreground', 'support', 'background', 'detail', 'ornament', 'texture',
] as const;
export type StampIntendedUse = (typeof STAMP_INTENDED_USES)[number];
export type StampRepetitionClass = 'intentional_regular' | 'organic_instances' | 'unclassified';

export interface StampMotifProfileInput extends BrushPresetState, ProbeBinding {
  brush_pack_id: string;
  classification_status: 'classified' | 'unclassified';
  motif_category?: string;
  semantic_description?: string;
  canonical_footprint_bounds: { left: number; top: number; right: number; bottom: number };
  canonical_orientation_degrees: number;
  useful_scale_range: { min_px: number; max_px: number };
  mirror_x: 'allowed' | 'restricted' | 'unknown';
  mirror_y: 'allowed' | 'restricted' | 'unknown';
  rotation_policy: 'free' | 'restricted' | 'fixed' | 'unknown';
  intended_use: StampIntendedUse[];
  repetition_class: StampRepetitionClass;
  raw_placement: 'finished-acceptable' | 'needs-integration' | 'unknown';
  known_caveats: string[];
  evidence: BrushProbeEvidence;
}

export interface StampMotifProfile extends StampMotifProfileInput {
  protocol: typeof BRUSH_PACK_STAMP_PROFILE_PROTOCOL;
  profile_id: string;
  effective_settings_fingerprint: string;
  recorded_at: string;
}

export type BrushSceneRole = 'broad-form' | 'atmosphere-soft' | 'broken-texture' | 'detail-edge';

export const DEFAULT_BRUSH_SCENE_ROLES: BrushSceneRole[] = [
  'broad-form', 'atmosphere-soft', 'broken-texture', 'detail-edge',
];

const ROLE_INTENTS: Record<BrushSceneRole, PaintingVisualIntent[]> = {
  'broad-form': ['mass', 'painted-mass', 'planar-mass', 'directional-mass'],
  'atmosphere-soft': ['atmospheric-mass', 'soft-transition', 'lost-edge', 'smooth'],
  'broken-texture': ['broken-mass', 'texture', 'surface-flow'],
  'detail-edge': ['line', 'hard-edge', 'sharpen'],
};

const ROLE_PURPOSE: Record<BrushSceneRole, string> = {
  'broad-form': 'Build large readable forms and major painted masses.',
  'atmosphere-soft': 'Shape atmosphere, soft transitions and lost edges.',
  'broken-texture': 'Break surfaces with irregular texture and material variation.',
  'detail-edge': 'Place controlled detail, line and hard-edge accents.',
};

const ROLE_MARK_FIT: Record<BrushSceneRole, {
  marks: MediaMarkCharacter[];
  edges: MediaBrushProfileInput['edge_behavior'][];
  buildup: MediaBrushProfileInput['buildup_behavior'][];
}> = {
  'broad-form': {
    marks: ['smooth', 'directional', 'hard'],
    edges: ['variable', 'directional', 'hard'],
    buildup: ['opaque', 'layered'],
  },
  'atmosphere-soft': {
    marks: ['soft', 'glazing', 'smooth'],
    edges: ['soft', 'variable'],
    buildup: ['glazing', 'layered'],
  },
  'broken-texture': {
    marks: ['broken', 'bristly', 'granular', 'textural', 'directional'],
    edges: ['broken', 'directional', 'variable'],
    buildup: ['granular', 'streaking', 'layered'],
  },
  'detail-edge': {
    marks: ['hard', 'directional'],
    edges: ['hard', 'directional'],
    buildup: ['opaque', 'streaking'],
  },
};

function roleEvidenceScore(profile: MediaBrushProfile, role: BrushSceneRole): number {
  const fit = ROLE_MARK_FIT[role];
  const roleIntents = new Set(ROLE_INTENTS[role]);
  const intentHits = profile.usable_visual_intents.filter(intent => roleIntents.has(intent)).length;
  const markHits = profile.mark_character.filter(mark => fit.marks.includes(mark)).length;
  const edgeHit = fit.edges.includes(profile.edge_behavior) ? 1 : 0;
  const buildupHit = fit.buildup.includes(profile.buildup_behavior) ? 1 : 0;
  const dynamicsHit = profile.recommended_pressure_policy !== 'none' ? 1 : 0;
  const rotationHit = profile.rotation_meaningful && ['broad-form', 'broken-texture', 'detail-edge'].includes(role) ? 1 : 0;
  // Probe-observed semantics dominate. Dynamics/rotation are useful tie-breakers, never name heuristics.
  return intentHits * 8 + markHits * 4 + edgeHit * 3 + buildupHit * 2 + dynamicsHit + rotationHit;
}

function rankProfilesForRole(profiles: MediaBrushProfile[], role: BrushSceneRole): MediaBrushProfile[] {
  return profiles
    .map(profile => ({ profile, score: roleEvidenceScore(profile, role) }))
    .sort((a, b) => b.score - a.score
      || a.profile.known_caveats.length - b.profile.known_caveats.length
      || a.profile.profile_id.localeCompare(b.profile.profile_id))
    .map(row => row.profile);
}

function roleCandidateEvidence(profile: MediaBrushProfile, role: BrushSceneRole) {
  const settings = profile.effective_settings as Record<string, unknown>;
  const pressurePolicy = profile.recommended_pressure_policy;
  return {
    preset_name: profile.preset_name,
    profile_id: profile.profile_id,
    evidence_score: roleEvidenceScore(profile, role),
    mark_character: [...profile.mark_character],
    edge_behavior: profile.edge_behavior,
    buildup_behavior: profile.buildup_behavior,
    useful_scale_range: { min_px: profile.useful_scale_range.min_px, max_px: profile.useful_scale_range.max_px },
    rotation_meaningful: profile.rotation_meaningful,
    pressure_policy: pressurePolicy,
    dynamics_capability: {
      native_pressure_size: settings.use_pressure_size === true,
      native_pressure_opacity: settings.use_pressure_opacity === true,
      simulated_pressure_size: pressurePolicy === 'simulated-size' || pressurePolicy === 'simulated-size-opacity',
      simulated_pressure_opacity: pressurePolicy === 'simulated-opacity' || pressurePolicy === 'simulated-size-opacity',
      rotation_meaningful: profile.rotation_meaningful,
      spacing_tunable: Number.isFinite(Number(settings.spacing)),
      opacity_tunable: Number.isFinite(Number(settings.opacity)),
      flow_tunable: Number.isFinite(Number(settings.flow)),
    },
    effective_settings: { ...profile.effective_settings },
    caveats: [...profile.known_caveats],
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function profileDirectory(recordDirectory: string): string {
  return path.join(recordDirectory, 'profiles');
}

function profileFile(recordDirectory: string, profileId: string): string {
  return path.join(profileDirectory(recordDirectory), `${sha256(profileId)}.json`);
}

function probeReceiptFile(recordDirectory: string, operationId: string): string {
  return path.join(recordDirectory, 'probe-receipts', `${sha256(operationId)}.json`);
}

export function writeBrushProbeReceipt(
  receipt: BrushProbeReceipt,
  options: { recordDirectory?: string } = {}
): void {
  const recordDirectory = resolveBrushPackRecordDirectory(options.recordDirectory);
  const file = probeReceiptFile(recordDirectory, receipt.probe_operation_id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(receipt, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

export function readBrushProbeReceipt(
  operationId: string,
  options: { recordDirectory?: string } = {}
): BrushProbeReceipt | undefined {
  const recordDirectory = resolveBrushPackRecordDirectory(options.recordDirectory);
  const file = probeReceiptFile(recordDirectory, operationId);
  if (!fs.existsSync(file)) return undefined;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as BrushProbeReceipt;
  if (parsed.protocol !== 'photoshop.brush_pack.probe_receipt.v1' || parsed.probe_operation_id !== operationId) {
    throw new Error('brush_pack_probe_receipt_corrupt');
  }
  assertEvidence(parsed.evidence);
  return parsed;
}

function occurrenceKey(name: string, occurrenceIndex: number): string {
  return `${name}\u0000${occurrenceIndex}`;
}

function cacheKey(input: BrushPresetState & ProfileSource & ProbeBinding): string {
  return stableJson({
    brush_pack_id: input.brush_pack_id,
    ...(input.installed_inventory_id ? { installed_inventory_id: input.installed_inventory_id } : {}),
    probe_inventory_id: input.probe_inventory_id,
    preset_name: input.preset_name.trim(),
    occurrence_index: input.occurrence_index,
    effective_settings_fingerprint: effectiveSettingsFingerprint(input.effective_settings),
    backend: input.backend,
    runtime_revision: input.runtime_revision,
    bridge_revision: input.bridge_revision ?? null,
  });
}

function assertPackPreset(record: BrushPackIngestionRecord, name: string, occurrenceIndex: number): void {
  if (record.ingestion_status !== 'imported') throw new Error('brush_pack_profile_requires_imported_pack');
  const found = (record.attributed_presets ?? []).some(row =>
    row.name === name.trim() && row.occurrence_index === occurrenceIndex
  );
  if (!found) throw new Error(`brush_pack_profile_preset_not_attributed: ${name}#${occurrenceIndex}`);
}

function assertEvidence(evidence: BrushProbeEvidence): void {
  if (!evidence.operation_id?.trim()) throw new Error('brush_pack_profile_evidence requires operation_id');
  if (!/^[a-f0-9]{64}$/i.test(evidence.preview_sha256)) throw new Error('brush_pack_profile_evidence requires preview_sha256');
  if (!evidence.preview_path?.trim() || !fs.existsSync(evidence.preview_path)) {
    throw new Error('brush_pack_profile_evidence preview_path is missing');
  }
  const actual = sha256(fs.readFileSync(evidence.preview_path));
  if (actual !== evidence.preview_sha256.toLowerCase()) {
    throw new Error(`brush_pack_profile_evidence_sha_mismatch: expected=${evidence.preview_sha256} actual=${actual}`);
  }
}

type FootprintObservation = {
  protocol: 'photoshop.brush_footprint.observation.v1';
  profile_id: string;
  requested_preset: string;
  observed: string;
  visual_traits?: FootprintTraits;
  sample_modes?: FootprintSampleModes;
  suitability: 'pass' | 'fail' | 'unknown';
  intent: string;
  probe_operation_id: string;
  evidence: BrushProbeEvidence;
  configuration_sha256: string;
  catalog_sha256: string;
  recorded_at: string;
};

function footprintDirectory(options: ProfileOptions): string {
  return path.join(resolveBrushPackRecordDirectory(options.recordDirectory), 'footprint-observations');
}

function footprintId(operationId: string, intent: string): string {
  return 'footprint-sha256:' + sha256(stableJson([operationId, intent]));
}

function footprintSample(operationId: string, options: ProfileOptions) {
  const operation = readBrushProbeOperation(resolveBrushPackRecordDirectory(options.recordDirectory), operationId);
  if (operation?.state !== 'completed' || operation.footprint_only !== true || operation.brush_pack_id !== null
    || operation.result.footprint_eligible !== true || operation.result.preflight_eligible !== false
    || !verifiedBrushFootprintExecution(operation.result, operation.preset_name))
    throw new Error('brush_footprint_requires_verified_observation');
  const evidence = operation.result.evidence as BrushProbeEvidence;
  if (!evidence || evidence.operation_id !== operationId) throw new Error('brush_footprint_evidence_binding_invalid');
  assertEvidence(evidence);
  const configuration = operation.result.configuration_evidence as Record<string, unknown>;
  const catalog = operation.result.catalog_sha256;
  if (typeof catalog !== 'string' || !/^[a-f0-9]{64}$/.test(catalog)) throw new Error('brush_footprint_catalog_unverified');
  return { operation, evidence, rawOptions: configuration.raw_options, sampleModes: validateFootprintSampleModes(configuration.sample_modes), configurationSha: sha256(stableJson(configuration.raw_options)), catalogSha: catalog };
}

export function brushFootprintCatalogSha(inventory: InstalledBrushInventory): string {
  return sha256(stableJson(inventory.presets));
}

function footprintFile(id: string, options: ProfileOptions): string {
  return path.join(footprintDirectory(options), sha256(id) + '.json');
}

function recordFootprint(args: Record<string, unknown>, options: ProfileOptions): Record<string, unknown> {
  if (args.brush_pack_id !== undefined) throw new Error('brush_footprint_installed_only');
  const row = args.profile as Record<string, unknown> | undefined;
  const intent = typeof args.footprint_intent === 'string' ? args.footprint_intent.trim() : '';
  const observed = typeof row?.observed === 'string' ? row.observed.trim() : '';
  const suitability = row?.suitability;
  const visualTraits = validateFootprintTraits(row?.visual_traits);
  if (!row || typeof row.probe_operation_id !== 'string' || !intent || intent.length > 400
    || observed.length < 12 || observed.length > 1200 || !['pass', 'fail', 'unknown'].includes(String(suitability)))
    throw new Error('brush_footprint_requires_visual_description_intent_and_suitability');
  const sample = footprintSample(row.probe_operation_id, options);
  if (!options.installedInventory || sample.operation.inventory_id !== options.installedInventory.id
    || sample.catalogSha !== brushFootprintCatalogSha(options.installedInventory)
    || sample.operation.runtime_revision !== RUNTIME_STATE_VERSION || sample.operation.bridge_revision !== UXP_BRIDGE_REVISION)
    throw new Error('brush_footprint_sample_stale');
  const profileId = footprintId(row.probe_operation_id, intent);
  const profile: FootprintObservation = { protocol: 'photoshop.brush_footprint.observation.v1', profile_id: profileId,
    requested_preset: sample.operation.preset_name, observed, suitability: suitability as FootprintObservation['suitability'],
    ...(visualTraits ? { visual_traits: visualTraits } : {}),
    ...(sample.sampleModes ? { sample_modes: sample.sampleModes } : {}),
    intent, probe_operation_id: row.probe_operation_id, evidence: sample.evidence, configuration_sha256: sample.configurationSha,
    catalog_sha256: sample.catalogSha, recorded_at: options.now ?? new Date().toISOString() };
  fs.mkdirSync(footprintDirectory(options), { recursive: true });
  const file = footprintFile(profileId, options);
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(profile, null, 2), 'utf8');
  fs.renameSync(temp, file);
  return { ok: true, action: 'record_footprint', profile, identity_claim: 'not-certified', preflight_eligible: false };
}

function readFootprintObservation(file: string, options: ProfileOptions) {
  const row = JSON.parse(fs.readFileSync(file, 'utf8')) as FootprintObservation;
  validateFootprintTraits(row.visual_traits);
  const sample = footprintSample(row.probe_operation_id, options);
  if (row.sample_modes !== undefined && stableJson(validateFootprintSampleModes(row.sample_modes)) !== stableJson(sample.sampleModes))
    throw new Error('brush_footprint_observation_corrupt');
  if (row.protocol !== 'photoshop.brush_footprint.observation.v1' || row.profile_id !== footprintId(row.probe_operation_id, row.intent)
    || path.basename(file) !== path.basename(footprintFile(row.profile_id, options))
    || row.requested_preset !== sample.operation.preset_name || row.configuration_sha256 !== sample.configurationSha
    || row.catalog_sha256 !== sample.catalogSha || stableJson(row.evidence) !== stableJson(sample.evidence)
    || typeof row.observed !== 'string' || row.observed.length < 12 || !['pass', 'fail', 'unknown'].includes(row.suitability))
    throw new Error('brush_footprint_observation_corrupt');
  return { row, sample };
}

/** Exact raw-configuration revalidation is performed by UXP immediately
 * before painting. A historical sample is never an exact preset certificate. */
export function resolveFootprintBinding(id: string, options: ProfileOptions): {
  profile_id: string; requested_preset: string; raw_options: Record<string, unknown>; sample_modes?: FootprintSampleModes;
} {
  if (!/^footprint-sha256:[a-f0-9]{64}$/.test(id) || !options.installedInventory)
    throw new Error('brush_footprint_profile_invalid');
  const { row, sample } = readFootprintObservation(footprintFile(id, options), options);
  const inventory = options.installedInventory;
  assertUniqueInstalledPreset(inventory, row.requested_preset, 0);
  if (row.suitability !== 'pass' || sample.operation.inventory_id !== inventory.id || row.catalog_sha256 !== brushFootprintCatalogSha(inventory)
    || sample.operation.runtime_revision !== RUNTIME_STATE_VERSION || sample.operation.bridge_revision !== UXP_BRIDGE_REVISION)
    throw new Error('brush_footprint_profile_stale_or_unsuitable');
  return { profile_id: id, requested_preset: row.requested_preset, raw_options: sample.rawOptions as Record<string, unknown>,
    ...(sample.sampleModes ? { sample_modes: sample.sampleModes } : {}) };
}

export function planFootprints(args: Record<string, unknown>, options: ProfileOptions): Record<string, unknown> {
  const inventory = options.installedInventory;
  if (!inventory || args.brush_pack_id !== undefined) throw new Error('brush_footprint_installed_only');
  const intent = typeof args.footprint_intent === 'string' ? args.footprint_intent.trim() : '';
  if (!intent || intent.length > 400) throw new Error('brush_footprint_intent_required');
  const searchIntent = normalizeFootprintIntent(intent);
  const queryTraits = { ...inferFootprintQueryTraits(intent), ...validateFootprintTraits(args.footprint_traits) };
  const limit = Math.max(1, Math.min(5, Math.floor(Number(args.candidate_limit ?? 4)) || 4));
  const names = args.candidate_presets;
  if (names !== undefined && (!Array.isArray(names) || names.length > 8 || names.some(n => typeof n !== 'string' || !n.trim())))
    throw new Error('brush_footprint_candidate_names_invalid');
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const desired = new Set(words(intent));
  const score = (s: string) => [...new Set(words(s))].filter(word => desired.has(word)).length;
  const catalogSha = brushFootprintCatalogSha(inventory);
  const directory = footprintDirectory(options);
  const cached: Array<FootprintObservation & { sample_current: boolean; fit_score: number; matched_traits: string[]; conflicting_traits: string[] }> = [];
  for (const name of fs.existsSync(directory) ? fs.readdirSync(directory).filter(n => n.endsWith('.json')).sort() : []) {
    try {
      const { row, sample } = readFootprintObservation(path.join(directory, name), options);
      assertUniqueInstalledPreset(inventory, row.requested_preset, 0);
      const matchedTraits = Object.entries(queryTraits).filter(([key, value]) => row.visual_traits?.[key as keyof FootprintTraits] === value).map(([key, value]) => `${key}=${value}`);
      const conflictingTraits = Object.entries(queryTraits).filter(([key, value]) => row.visual_traits?.[key as keyof FootprintTraits] !== undefined && row.visual_traits[key as keyof FootprintTraits] !== value).map(([key]) => key);
      const fitScore = score(row.intent + ' ' + row.observed) + matchedTraits.length * 100;
      if (!fitScore && normalizeFootprintIntent(row.intent) !== searchIntent && !((names as string[] | undefined)?.includes(row.requested_preset))) continue;
      cached.push({ ...row, fit_score: fitScore, matched_traits: matchedTraits, conflicting_traits: conflictingTraits, sample_current: sample.operation.inventory_id === inventory.id
        && row.catalog_sha256 === catalogSha && sample.operation.runtime_revision === RUNTIME_STATE_VERSION
        && sample.operation.bridge_revision === UXP_BRIDGE_REVISION });
    } catch { /* An invalid sample cannot be a recommendation. */ }
  }
  cached.sort((a, b) => Number(b.sample_current) - Number(a.sample_current)
    || Number(b.suitability === 'pass') - Number(a.suitability === 'pass') || Number(a.conflicting_traits.length > 0) - Number(b.conflicting_traits.length > 0) || b.fit_score - a.fit_score
    || a.profile_id.localeCompare(b.profile_id));
  const admitted = new Set(listBrushProbeOperations(resolveBrushPackRecordDirectory(options.recordDirectory))
    .filter(row => row.footprint_only && row.footprint_intent === searchIntent && row.inventory_id === inventory.id
      && row.runtime_revision === RUNTIME_STATE_VERSION && row.bridge_revision === UXP_BRIDGE_REVISION)
    .map(row => row.preset_name));
  const examined = new Set([...admitted, ...cached.filter(row => row.sample_current && normalizeFootprintIntent(row.intent) === searchIntent).map(row => row.requested_preset)]);
  const remaining = Math.max(0, 5 - admitted.size);
  const sufficientCached = cached.find(row => row.sample_current && row.suitability === 'pass' && normalizeFootprintIntent(row.intent) === searchIntent
    && row.catalog_sha256 === catalogSha && !row.conflicting_traits.length);
  const relatedProfiles = cached.filter(row => row.sample_current && row.suitability === 'pass' && row.matched_traits.length && !row.conflicting_traits.length
    && normalizeFootprintIntent(row.intent) !== searchIntent).slice(0, 2).map(row => ({ profile_id: row.profile_id, requested_preset: row.requested_preset,
      observed: row.observed, matched_traits: row.matched_traits, suitability_for_new_intent: 'not-assessed', evidence: row.evidence,
      ...(row.sample_modes ? { sample_modes: row.sample_modes } : {}) }));
  const candidates = sufficientCached ? [] : [...new Set(names as string[] | undefined ?? inventory.presets.filter(name => score(name) > 0))]
    .filter(name => !examined.has(name) && inventory.presets.filter(item => item === name).length === 1)
    .sort((a, b) => score(b) - score(a) || a.localeCompare(b)).slice(0, Math.min(limit, remaining));
  return { ok: true, action: 'plan_footprints', footprint_intent: intent, query_traits: queryTraits, cached: cached.slice(0, limit), related_profiles: relatedProfiles, candidates,
    ...(sufficientCached ? { suggested_profile_id: sufficientCached.profile_id, new_probes_needed: false } : { new_probes_needed: relatedProfiles.length ? null : candidates.length > 0 }),
    candidate_limit: limit, admitted_candidate_count: admitted.size, remaining_candidate_budget: remaining, identity_claim: 'not-certified', preflight_eligible: false,
    selection_policy: 'Review relevant cached samples first, including related_profiles with observed matching traits; they are candidates for choice, not proof of suitability for a new intent. Stop when one meets the authored mark intent. Probe at most the bounded new candidates if necessary; never treat a name match as an artistic result.' };
}

type BoundProfile = BrushPresetState & ProfileSource & ProbeBinding & { evidence: BrushProbeEvidence };

/** Every cache consumer validates the same native-completion and inventory
 * binding. A legacy file or a model-supplied image cannot mint authority. */
export function assertCurrentBrushProfileEvidence(input: BoundProfile, options: ProfileOptions): void {
  sourceKey(input);
  assertEvidence(input.evidence);
  const inventory = options.installedInventory;
  if (!inventory || !input.probe_inventory_id || input.probe_inventory_id !== inventory.id
    || (input.installed_inventory_id && input.installed_inventory_id !== inventory.id))
    throw new Error('brush_profile_inventory_stale_or_unverified');
  if (input.backend !== 'uxp' || input.runtime_revision !== RUNTIME_STATE_VERSION || input.bridge_revision !== UXP_BRIDGE_REVISION)
    throw new Error('brush_profile_runtime_stale');
  assertUniqueInstalledPreset(inventory, input.preset_name, input.occurrence_index);
  const directory = resolveBrushPackRecordDirectory(options.recordDirectory);
  if (input.brush_pack_id) {
    const pack = readBrushPackRecord(directory, input.brush_pack_id);
    if (!pack) throw new Error('brush_pack_profile_pack_not_found');
    assertPackPreset(pack, input.preset_name, input.occurrence_index);
  }
  const receipt = readBrushProbeReceipt(input.evidence.operation_id, options);
  const operation = readBrushProbeOperation(directory, input.evidence.operation_id);
  const result = operation?.state === 'completed' ? operation.result : undefined;
  const evidence = result?.evidence as BrushProbeEvidence | undefined;
  if (input.receipt_state !== 'completed' || !receipt || receipt.receipt_state !== 'completed'
    || receipt.probe_operation_id !== receipt.evidence.operation_id || cacheKey(receipt) !== cacheKey(input)
    || stableJson(receipt.evidence) !== stableJson(input.evidence)
    || operation?.state !== 'completed' || operation.inventory_id !== inventory.id
    || operation.brush_pack_id !== (input.brush_pack_id ?? null)
    || operation.preset_name !== input.preset_name || operation.occurrence_index !== input.occurrence_index
    || operation.runtime_revision !== input.runtime_revision || operation.bridge_revision !== input.bridge_revision
    || result?.preflight_eligible !== true || result.probe_inventory_id !== inventory.id
    || !verifiedBrushProbeExecution(receipt, input.preset_name)
    || !verifiedBrushProbeExecution(result, input.preset_name)
    || stableJson(receipt.identity_readback) !== stableJson(result.identity_readback)
    || stableJson(receipt.restoration) !== stableJson(result.restoration)
    || stableJson(receipt.pixel_evidence) !== stableJson(result.pixel_evidence)
    || stableJson(evidence) !== stableJson(input.evidence)
    || effectiveSettingsFingerprint((result.effective_settings ?? {}) as Record<string, unknown>) !== effectiveSettingsFingerprint(input.effective_settings))
    throw new Error('brush_profile_requires_verified_probe_receipt');
}

function boundProfileId(input: BoundProfile, stamp = false): string {
  return `${stamp ? 'stamp' : 'media'}-profile-sha256:${sha256(stableJson([cacheKey(input), input.evidence.operation_id]))}`;
}

function validateProfileInput(input: MediaBrushProfileInput): void {
  assertEvidence(input.evidence);
  if (!input.backend?.trim() || !input.runtime_revision?.trim()) throw new Error('brush_pack_profile_host_state_incomplete');
  if (!input.effective_settings || typeof input.effective_settings !== 'object') throw new Error('brush_pack_profile_effective_settings_required');
  if (!input.usable_visual_intents.length || input.usable_visual_intents.some(intent => !PAINTING_VISUAL_INTENTS.includes(intent))) {
    throw new Error('brush_pack_profile_visual_intents_invalid');
  }
  if (!input.material_roles.length || input.material_roles.some(role => !role.trim())) throw new Error('brush_pack_profile_material_roles_invalid');
  if (!input.mark_character.length || input.mark_character.some(mark => !MEDIA_MARK_CHARACTERS.includes(mark))) {
    throw new Error('brush_pack_profile_mark_character_invalid');
  }
  if (!Number.isFinite(input.useful_scale_range?.min_px) || !Number.isFinite(input.useful_scale_range?.max_px)
    || input.useful_scale_range.min_px <= 0 || input.useful_scale_range.max_px < input.useful_scale_range.min_px) {
    throw new Error('brush_pack_profile_scale_range_invalid');
  }
}

function validateStampProfileInput(input: StampMotifProfileInput, record: BrushPackIngestionRecord): void {
  assertPackPreset(record, input.preset_name, input.occurrence_index);
  assertEvidence(input.evidence);
  if (!input.backend?.trim() || !input.runtime_revision?.trim()) throw new Error('brush_pack_stamp_profile_host_state_incomplete');
  if (!input.effective_settings || typeof input.effective_settings !== 'object') throw new Error('brush_pack_stamp_profile_effective_settings_required');
  if (input.classification_status !== 'classified' && input.classification_status !== 'unclassified') {
    throw new Error('brush_pack_stamp_profile_classification_status_invalid');
  }
  const category = input.motif_category?.trim();
  const description = input.semantic_description?.trim();
  if (input.classification_status === 'classified' && (!category || !description)) {
    throw new Error('brush_pack_stamp_profile_classified_requires_evidence_based_semantics');
  }
  if (input.classification_status === 'unclassified' && (category || description)) {
    throw new Error('brush_pack_stamp_profile_unclassified_must_not_assign_semantics');
  }
  const bounds = input.canonical_footprint_bounds;
  if (!bounds || ![bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isFinite)
    || bounds.right <= bounds.left || bounds.bottom <= bounds.top) {
    throw new Error('brush_pack_stamp_profile_footprint_bounds_invalid');
  }
  if (!Number.isFinite(input.canonical_orientation_degrees)) throw new Error('brush_pack_stamp_profile_orientation_invalid');
  if (!Number.isFinite(input.useful_scale_range?.min_px) || !Number.isFinite(input.useful_scale_range?.max_px)
    || input.useful_scale_range.min_px <= 0 || input.useful_scale_range.max_px < input.useful_scale_range.min_px) {
    throw new Error('brush_pack_stamp_profile_scale_range_invalid');
  }
  const mirrorValues = new Set(['allowed', 'restricted', 'unknown']);
  if (!mirrorValues.has(input.mirror_x) || !mirrorValues.has(input.mirror_y)) throw new Error('brush_pack_stamp_profile_mirror_policy_invalid');
  if (!new Set(['free', 'restricted', 'fixed', 'unknown']).has(input.rotation_policy)) throw new Error('brush_pack_stamp_profile_rotation_policy_invalid');
  if (!Array.isArray(input.intended_use) || !input.intended_use.length
    || input.intended_use.some(use => !STAMP_INTENDED_USES.includes(use))) {
    throw new Error('brush_pack_stamp_profile_intended_use_invalid');
  }
  if (!new Set(['intentional_regular', 'organic_instances', 'unclassified']).has(input.repetition_class)) {
    throw new Error('brush_pack_stamp_profile_repetition_class_invalid');
  }
  if (!new Set(['finished-acceptable', 'needs-integration', 'unknown']).has(input.raw_placement)) {
    throw new Error('brush_pack_stamp_profile_raw_placement_invalid');
  }
}

export function recordMediaBrushProfile(
  input: MediaBrushProfileInput,
  options: ProfileOptions = {}
): MediaBrushProfile {
  const recordDirectory = resolveBrushPackRecordDirectory(options.recordDirectory);
  assertCurrentBrushProfileEvidence(input, options);
  validateProfileInput(input);
  const profileId = boundProfileId(input);
  const profile: MediaBrushProfile = {
    ...structuredClone(input),
    preset_name: input.preset_name.trim(),
    material_roles: [...new Set(input.material_roles.map(role => role.trim()))],
    usable_visual_intents: [...new Set(input.usable_visual_intents)],
    mark_character: [...new Set(input.mark_character)],
    known_caveats: [...new Set((input.known_caveats ?? []).map(item => item.trim()).filter(Boolean))],
    protocol: BRUSH_PACK_MEDIA_PROFILE_PROTOCOL,
    profile_id: profileId,
    effective_settings_fingerprint: effectiveSettingsFingerprint(input.effective_settings),
    recorded_at: options.now ?? new Date().toISOString(),
  };
  fs.mkdirSync(profileDirectory(recordDirectory), { recursive: true });
  const file = profileFile(recordDirectory, profileId);
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(profile, null, 2), 'utf8');
  fs.renameSync(temp, file);
  return profile;
}

export function listMediaBrushProfiles(
  brushPackId: string,
  options: ProfileOptions = {}
): MediaBrushProfile[] {
  const recordDirectory = resolveBrushPackRecordDirectory(options.recordDirectory);
  const dir = profileDirectory(recordDirectory);
  if (!fs.existsSync(dir)) return [];
  const out: MediaBrushProfile[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as MediaBrushProfile;
      if (parsed.protocol !== BRUSH_PACK_MEDIA_PROFILE_PROTOCOL || sourceKey(parsed) !== brushPackId) continue;
      assertCurrentBrushProfileEvidence(parsed, options);
      validateProfileInput(parsed);
      if (parsed.profile_id !== boundProfileId(parsed) || name !== path.basename(profileFile(recordDirectory, parsed.profile_id))
        || parsed.effective_settings_fingerprint !== effectiveSettingsFingerprint(parsed.effective_settings)) continue;
      out.push(parsed);
    } catch {
      // A corrupt unrelated cache entry is ignored here; exact requested profile ids are never synthesized.
    }
  }
  return out.sort((a, b) => a.profile_id.localeCompare(b.profile_id));
}

export function recordStampMotifProfile(
  input: StampMotifProfileInput,
  options: ProfileOptions = {}
): StampMotifProfile {
  const recordDirectory = resolveBrushPackRecordDirectory(options.recordDirectory);
  const pack = readBrushPackRecord(recordDirectory, input.brush_pack_id);
  if (!pack) throw new Error(`brush_pack_stamp_profile_pack_not_found: ${input.brush_pack_id}`);
  assertCurrentBrushProfileEvidence(input, options);
  validateStampProfileInput(input, pack);
  const profileId = boundProfileId(input, true);
  const profile: StampMotifProfile = {
    ...structuredClone(input),
    preset_name: input.preset_name.trim(),
    motif_category: input.classification_status === 'classified' ? input.motif_category!.trim() : undefined,
    semantic_description: input.classification_status === 'classified' ? input.semantic_description!.trim() : undefined,
    intended_use: [...new Set(input.intended_use)],
    known_caveats: [...new Set((input.known_caveats ?? []).map(item => item.trim()).filter(Boolean))],
    protocol: BRUSH_PACK_STAMP_PROFILE_PROTOCOL,
    profile_id: profileId,
    effective_settings_fingerprint: effectiveSettingsFingerprint(input.effective_settings),
    recorded_at: options.now ?? new Date().toISOString(),
  };
  fs.mkdirSync(profileDirectory(recordDirectory), { recursive: true });
  const file = profileFile(recordDirectory, profileId);
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(profile, null, 2), 'utf8');
  fs.renameSync(temp, file);
  return profile;
}

export function listStampMotifProfiles(
  brushPackId: string,
  options: ProfileOptions = {}
): StampMotifProfile[] {
  const recordDirectory = resolveBrushPackRecordDirectory(options.recordDirectory);
  const dir = profileDirectory(recordDirectory);
  if (!fs.existsSync(dir)) return [];
  const out: StampMotifProfile[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as StampMotifProfile;
      if (parsed.protocol !== BRUSH_PACK_STAMP_PROFILE_PROTOCOL || parsed.brush_pack_id !== brushPackId) continue;
      assertCurrentBrushProfileEvidence(parsed, options);
      const pack = readBrushPackRecord(recordDirectory, brushPackId);
      if (!pack) continue;
      validateStampProfileInput(parsed, pack);
      if (parsed.profile_id !== boundProfileId(parsed, true) || name !== path.basename(profileFile(recordDirectory, parsed.profile_id))
        || parsed.effective_settings_fingerprint !== effectiveSettingsFingerprint(parsed.effective_settings)) continue;
      out.push(parsed);
    } catch {
      continue;
    }
  }
  return out.sort((a, b) => a.profile_id.localeCompare(b.profile_id));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}
export function hasProfileBackedPreflight(value: unknown): boolean {
  const preflight = record(value);
  return !!preflight.probe_inventory_id || !!preflight.brush_pack_id
    || preflight.inventory_query === 'installed-inventory'
    || records(preflight.roles).some(role =>
    !!role.profile_id || records(role.candidate_evidence).some(candidate => !!candidate.profile_id));
}

/** Check persisted preflight as well as freshly built output. Never refresh
 * its witness merely because the caller is now in another runtime. */
export function assertCurrentBrushPreflight(value: unknown, options: ProfileOptions): void {
  if (!hasProfileBackedPreflight(value)) return;
  const preflight = record(value);
  const inventory = options.installedInventory;
  if (!inventory || preflight.probe_inventory_id !== inventory.id
    || preflight.runtime_instance_witness !== inventory.runtime_instance_witness
    || preflight.inventory_total !== inventory.presets.length)
    throw new Error('brush_profile_preflight_inventory_stale_or_unverified');
  const source = typeof preflight.brush_pack_id === 'string' && preflight.brush_pack_id
    ? preflight.brush_pack_id : inventory.id;
  const profiles = new Map(listMediaBrushProfiles(source, options).map(profile => [profile.profile_id, profile]));
  const verify = (candidate: Record<string, unknown>, name: unknown) => {
    const profile = profiles.get(String(candidate.profile_id));
    if (!profile || profile.preset_name !== name || !candidate.effective_settings
      || effectiveSettingsFingerprint(record(candidate.effective_settings)) !== profile.effective_settings_fingerprint)
      throw new Error('brush_profile_preflight_receipt_mismatch:' + String(candidate.profile_id));
    return profile;
  };
  const roles = records(preflight.roles);
  if (!roles.length) throw new Error('brush_profile_preflight_roles_missing');
  for (const role of roles) {
    const preferred = verify(role, role.preferred_preset);
    if (role.pressure_policy !== preferred.recommended_pressure_policy)
      throw new Error('brush_profile_preflight_pressure_mismatch');
    const candidates = records(role.candidate_evidence);
    const byName = new Map<string, string>();
    for (const candidate of candidates) {
      const profile = verify(candidate, candidate.preset_name);
      // The evidence fields are role-independent; only ranking is role-specific.
      const expected = roleCandidateEvidence(profile, 'broad-form');
      for (const field of ['mark_character', 'edge_behavior', 'buildup_behavior', 'useful_scale_range',
        'rotation_meaningful', 'pressure_policy', 'dynamics_capability'] as const) {
        if (stableJson(candidate[field]) !== stableJson(expected[field]))
          throw new Error('brush_profile_preflight_candidate_conflict:' + field);
      }
      if (byName.has(profile.preset_name)) throw new Error('brush_profile_preflight_candidate_ambiguous');
      byName.set(profile.preset_name, profile.profile_id);
    }
    if (byName.get(preferred.preset_name) !== preferred.profile_id
      || !Array.isArray(role.alternative_presets)
      || role.alternative_presets.some(name => !byName.has(String(name))))
      throw new Error('brush_profile_preflight_candidate_mismatch');
  }
}

function profileMatchesState(profile: MediaBrushProfile, state: BrushPresetState): boolean {
  return profile.preset_name === state.preset_name.trim()
    && profile.occurrence_index === state.occurrence_index
    && profile.effective_settings_fingerprint === effectiveSettingsFingerprint(state.effective_settings)
    && profile.backend === state.backend
    && profile.runtime_revision === state.runtime_revision
    && (profile.bridge_revision ?? null) === (state.bridge_revision ?? null);
}

/** A new completed attempt has its own profile identity. Select only one
 * current profile per exact preset so a repeat cannot create fake alternatives. */
function currentProfilesForStates(source: string, states: Map<string, BrushPresetState>, options: ProfileOptions): MediaBrushProfile[] {
  const directory = resolveBrushPackRecordDirectory(options.recordDirectory);
  const selected = new Map<string, { profile: MediaBrushProfile; attempt: number }>();
  for (const profile of listMediaBrushProfiles(source, options)) {
    const key = occurrenceKey(profile.preset_name, profile.occurrence_index);
    const state = states.get(key);
    if (!state || !profileMatchesState(profile, state)) continue;
    const attempt = readBrushProbeOperation(directory, profile.evidence.operation_id)?.probe_attempt ?? -1;
    if (!selected.has(key) || selected.get(key)!.attempt < attempt) selected.set(key, { profile, attempt });
  }
  return [...selected.values()].map(row => row.profile);
}

function rolesCovered(profiles: MediaBrushProfile[], roles: BrushSceneRole[]): Set<BrushSceneRole> {
  const covered = new Set<BrushSceneRole>();
  for (const role of roles) {
    const intents = new Set(ROLE_INTENTS[role]);
    if (profiles.some(profile => profile.usable_visual_intents.some(intent => intents.has(intent)))) covered.add(role);
  }
  return covered;
}

function sourcePresets(input: ProfileSource, options: ProfileOptions): BrushPresetOccurrence[] {
  sourceKey(input);
  const inventory = options.installedInventory;
  if (!inventory) throw new Error('brush_profile_inventory_unverified');
  if (input.installed_inventory_id) {
    if (!inventory || inventory.id !== input.installed_inventory_id) throw new Error('installed_brush_inventory_stale');
    const counts = new Map<string, number>();
    for (const name of inventory.presets) counts.set(name, (counts.get(name) ?? 0) + 1);
    return inventory.presets.flatMap((name, inventory_ordinal) =>
      counts.get(name) === 1 ? [{ name, inventory_ordinal, occurrence_index: 0 }] : []);
  }
  const pack = readBrushPackRecord(resolveBrushPackRecordDirectory(options.recordDirectory), input.brush_pack_id!);
  if (!pack || pack.ingestion_status !== 'imported') throw new Error('brush_pack_profile_requires_imported_pack');
  return (pack.attributed_presets ?? []).filter(row => row.occurrence_index === 0
    && inventory.presets.filter(name => name === row.name).length === 1);
}

export function planBrushPackProfiling(input: ProfileSource & {
  preset_states: BrushPresetState[];
  candidate_presets?: string[];
  required_roles?: BrushSceneRole[];
  candidate_limit?: number;
}, options: ProfileOptions = {}) {
  const attributed = sourcePresets(input, options);
  const candidateNames = new Set(input.candidate_presets ?? []);
  const sourceDetails = input.installed_inventory_id
    ? { installed_inventory_id: input.installed_inventory_id, inventory_total: options.installedInventory!.presets.length }
    : {};
  const requiredRoles = input.required_roles?.length ? [...new Set(input.required_roles)] : DEFAULT_BRUSH_SCENE_ROLES;
  const limit = Math.max(1, Math.min(8, Math.floor(input.candidate_limit ?? 4)));
  const stateByPreset = new Map(input.preset_states.map(state => [occurrenceKey(state.preset_name, state.occurrence_index), state]));
  const currentProfiles = currentProfilesForStates(sourceKey(input), stateByPreset, options);
  const covered = rolesCovered(currentProfiles, requiredRoles);
  const missingRoles = requiredRoles.filter(role => !covered.has(role));
  if (missingRoles.length === 0) {
    return { ...sourceDetails, complete: true, covered_roles: [...covered], missing_roles: [], candidates: [], cached_profile_ids: currentProfiles.map(p => p.profile_id) };
  }

  const cachedPresetKeys = new Set(currentProfiles.map(p => occurrenceKey(p.preset_name, p.occurrence_index)));
  const candidates = attributed
    .filter(row => stateByPreset.has(occurrenceKey(row.name, row.occurrence_index))
      || (!!input.installed_inventory_id && candidateNames.has(row.name)))
    .filter(row => !cachedPresetKeys.has(occurrenceKey(row.name, row.occurrence_index)))
    .slice(0, limit)
    .map((row, index) => ({
      candidate_id: `probe-${index + 1}`,
      preset_name: row.name,
      occurrence_index: row.occurrence_index,
      probe_cell: {
        isolated_dab: true,
        strokes: ['short', 'long', 'sparse-or-fast', 'dense-or-slow'],
        scales: ['small', 'medium', 'large'],
        overlap_build_up: true,
        directional_edge_test: true,
        pressure_response_when_available: true,
      },
    }));
  return {
    ...sourceDetails,
    complete: false,
    covered_roles: [...covered],
    missing_roles: missingRoles,
    candidates,
    bounded_candidate_limit: limit,
    selection_policy: 'deterministic verified inventory order; stop once required scene-role coverage is evidence-supported',
  };
}

function workingScale(profile: MediaBrushProfile): string {
  return `${Math.round(profile.useful_scale_range.min_px)}-${Math.round(profile.useful_scale_range.max_px)}px`;
}

export function buildBrushPreflightFromProfiles(input: ProfileSource & {
  inventory_total: number;
  preset_states: BrushPresetState[];
  required_roles?: BrushSceneRole[];
}, options: ProfileOptions = {}) {
  const requiredRoles = input.required_roles?.length ? [...new Set(input.required_roles)] : DEFAULT_BRUSH_SCENE_ROLES;
  const states = new Map(input.preset_states.map(state => [occurrenceKey(state.preset_name, state.occurrence_index), state]));
  sourcePresets(input, options);
  if (input.inventory_total !== options.installedInventory!.presets.length) throw new Error('brush_profile_inventory_total_mismatch');
  const profiles = currentProfilesForStates(sourceKey(input), states, options);
  const roles = [];
  const missingRoles: BrushSceneRole[] = [];
  for (const role of requiredRoles) {
    const acceptedIntents = new Set(ROLE_INTENTS[role]);
    const matches = rankProfilesForRole(
      profiles.filter(profile => profile.usable_visual_intents.some(intent => acceptedIntents.has(intent))),
      role
    );
    if (!matches.length) {
      missingRoles.push(role);
      continue;
    }
    const preferred = matches[0];
    roles.push({
      role_id: role,
      purpose: ROLE_PURPOSE[role],
      material_roles: preferred.material_roles,
      visual_intents: preferred.usable_visual_intents.filter(intent => acceptedIntents.has(intent)),
      preferred_preset: preferred.preset_name,
      alternative_presets: matches.slice(1).map(profile => profile.preset_name),
      candidate_evidence: matches.map(profile => roleCandidateEvidence(profile, role)),
      effective_settings: preferred.effective_settings,
      working_scale: workingScale(preferred),
      pressure_policy: preferred.recommended_pressure_policy,
      probe_status: 'cached',
      caveat: preferred.known_caveats.join('; ') || undefined,
      profile_id: preferred.profile_id,
    });
  }
  if (missingRoles.length) {
    return {
      complete: false,
      ...(input.installed_inventory_id ? { installed_inventory_id: input.installed_inventory_id } : { brush_pack_id: input.brush_pack_id }),
      missing_role_coverage: missingRoles,
      available_profile_ids: profiles.map(profile => profile.profile_id),
    };
  }
  return {
    complete: true,
    brush_preflight: {
      completed: true,
      inventory_observed: true,
      inventory_total: input.inventory_total,
      runtime_instance_witness: options.installedInventory!.runtime_instance_witness,
      probe_inventory_id: options.installedInventory!.id,
      ...(input.installed_inventory_id ? { inventory_query: 'installed-inventory' }
        : { inventory_query: `brush_pack_id=${input.brush_pack_id}`, brush_pack_id: input.brush_pack_id }),
      roles,
    },
  };
}

function presetStatesFromUnknown(value: unknown): BrushPresetState[] {
  if (!Array.isArray(value)) throw new Error('brush_pack_profile preset_states must be an array');
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`brush_pack_profile preset_states[${index}] must be an object`);
    }
    const row = item as Record<string, unknown>;
    const occurrenceIndex = Number(row.occurrence_index);
    if (typeof row.preset_name !== 'string' || !row.preset_name.trim()) {
      throw new Error(`brush_pack_profile preset_states[${index}] requires preset_name`);
    }
    if (!Number.isSafeInteger(occurrenceIndex) || occurrenceIndex < 0) {
      throw new Error(`brush_pack_profile preset_states[${index}] requires non-negative occurrence_index`);
    }
    if (!row.effective_settings || typeof row.effective_settings !== 'object' || Array.isArray(row.effective_settings)) {
      throw new Error(`brush_pack_profile preset_states[${index}] requires effective_settings`);
    }
    if (typeof row.backend !== 'string' || !row.backend.trim() || typeof row.runtime_revision !== 'string' || !row.runtime_revision.trim()) {
      throw new Error(`brush_pack_profile preset_states[${index}] requires backend and runtime_revision`);
    }
    return {
      preset_name: row.preset_name.trim(),
      occurrence_index: occurrenceIndex,
      effective_settings: structuredClone(row.effective_settings as Record<string, unknown>),
      backend: row.backend.trim(),
      runtime_revision: row.runtime_revision.trim(),
      ...(typeof row.bridge_revision === 'string' && row.bridge_revision.trim()
        ? { bridge_revision: row.bridge_revision.trim() }
        : {}),
    };
  });
}

function sceneRolesFromUnknown(value: unknown): BrushSceneRole[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('brush_pack_profile required_roles must be an array');
  const allowed = new Set<BrushSceneRole>(DEFAULT_BRUSH_SCENE_ROLES);
  const roles = value.map(item => String(item) as BrushSceneRole);
  for (const role of roles) if (!allowed.has(role)) throw new Error(`brush_pack_profile unknown required role: ${role}`);
  return [...new Set(roles)];
}

export function executeBrushPackProfileAction(
  args: Record<string, unknown>,
  options: ProfileOptions = {}
): Record<string, unknown> {
  const action = typeof args.action === 'string' ? args.action : '';
  if (action === 'record_footprint') return recordFootprint(args, options);
  if (action === 'plan_footprints') return planFootprints(args, options);
  const source = (): ProfileSource => {
    if (typeof args.brush_pack_id === 'string' && args.brush_pack_id.trim()) return { brush_pack_id: args.brush_pack_id.trim() };
    if (args.brush_pack_id !== undefined) throw new Error('brush_pack_id_invalid');
    if (!options.installedInventory) throw new Error('installed_brush_inventory_unavailable');
    return { installed_inventory_id: options.installedInventory.id };
  };
  if (action === 'plan') {
    const resolvedSource = source();
    const names = args.candidate_presets;
    if (names !== undefined && (!resolvedSource.installed_inventory_id || !Array.isArray(names)
      || names.length < 1 || names.length > 8 || names.some(name => typeof name !== 'string' || !name.trim()))) {
      throw new Error('brush_profile_candidate_presets_requires_installed_inventory_and_1_to_8_exact_names');
    }
    const candidatePresets = names as string[] | undefined;
    return {
      ok: true,
      action,
      ...planBrushPackProfiling({
        ...resolvedSource,
        preset_states: presetStatesFromUnknown(args.preset_states ?? (candidatePresets ? [] : undefined)),
        candidate_presets: candidatePresets,
        required_roles: sceneRolesFromUnknown(args.required_roles),
        ...(args.candidate_limit !== undefined ? { candidate_limit: Number(args.candidate_limit) } : {}),
      }, options),
    };
  }
  if (action === 'record_media') {
    const profile = args.profile;
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('brush_pack_profile record_media requires profile');
    const row = profile as Record<string, unknown>;
    if (typeof row.probe_operation_id === 'string' && row.probe_operation_id.trim()) {
      const receipt = readBrushProbeReceipt(row.probe_operation_id.trim(), options);
      if (!receipt) throw new Error(`brush_pack_probe_receipt_not_found:${row.probe_operation_id}`);
      if (args.brush_pack_id !== undefined && args.brush_pack_id !== receipt.brush_pack_id)
        throw new Error('brush_profile_receipt_conflict:brush_pack_id');
      for (const field of ['brush_pack_id', 'installed_inventory_id', 'probe_inventory_id', 'receipt_state', 'preset_name', 'occurrence_index', 'backend', 'runtime_revision', 'bridge_revision'] as const) {
        if (row[field] !== undefined && row[field] !== receipt[field]) throw new Error(`brush_profile_receipt_conflict:${field}`);
      }
      if (row.effective_settings !== undefined && stableJson(row.effective_settings) !== stableJson(receipt.effective_settings)
        || row.evidence !== undefined && stableJson(row.evidence) !== stableJson(receipt.evidence))
        throw new Error('brush_profile_receipt_conflict:settings_or_evidence');
      const classification = { ...row };
      delete classification.probe_operation_id;
      delete classification.brush_pack_id;
      delete classification.installed_inventory_id;
      return {
        ok: true,
        action,
        profile: recordMediaBrushProfile({
          ...classification,
          brush_pack_id: receipt.brush_pack_id,
          installed_inventory_id: receipt.installed_inventory_id,
          probe_inventory_id: receipt.probe_inventory_id,
          receipt_state: receipt.receipt_state,
          preset_name: receipt.preset_name,
          occurrence_index: receipt.occurrence_index,
          effective_settings: receipt.effective_settings,
          backend: receipt.backend,
          runtime_revision: receipt.runtime_revision,
          ...(receipt.bridge_revision ? { bridge_revision: receipt.bridge_revision } : {}),
          evidence: receipt.evidence,
        } as unknown as MediaBrushProfileInput, options),
      };
    }
    throw new Error('brush_pack_profile record_media requires probe_operation_id');
  }
  if (action === 'record_stamp') {
    const profile = args.profile;
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('brush_pack_profile record_stamp requires profile');
    const row = profile as Record<string, unknown>;
    if (typeof row.probe_operation_id !== 'string' || !row.probe_operation_id.trim()) {
      throw new Error('brush_pack_profile record_stamp requires probe_operation_id; filename/name semantics are not accepted as evidence');
    }
    const receipt = readBrushProbeReceipt(row.probe_operation_id.trim(), options);
    if (!receipt) throw new Error(`brush_pack_probe_receipt_not_found:${row.probe_operation_id}`);
    if (args.brush_pack_id !== undefined && args.brush_pack_id !== receipt.brush_pack_id)
      throw new Error('brush_profile_receipt_conflict:brush_pack_id');
    if (!receipt.brush_pack_id || receipt.installed_inventory_id) throw new Error('brush_pack_stamp_profile_requires_imported_pack');
    for (const field of ['brush_pack_id', 'installed_inventory_id', 'probe_inventory_id', 'receipt_state', 'preset_name', 'occurrence_index', 'backend', 'runtime_revision', 'bridge_revision'] as const) {
      if (row[field] !== undefined && row[field] !== receipt[field]) throw new Error(`brush_profile_receipt_conflict:${field}`);
    }
    if (row.effective_settings !== undefined && stableJson(row.effective_settings) !== stableJson(receipt.effective_settings)
      || row.evidence !== undefined && stableJson(row.evidence) !== stableJson(receipt.evidence))
      throw new Error('brush_profile_receipt_conflict:settings_or_evidence');
    const classification = { ...row };
    delete classification.probe_operation_id;
    return {
      ok: true,
      action,
      profile: recordStampMotifProfile({
        ...classification,
        brush_pack_id: receipt.brush_pack_id,
        probe_inventory_id: receipt.probe_inventory_id,
        receipt_state: receipt.receipt_state,
        preset_name: receipt.preset_name,
        occurrence_index: receipt.occurrence_index,
        effective_settings: receipt.effective_settings,
        backend: receipt.backend,
        runtime_revision: receipt.runtime_revision,
        ...(receipt.bridge_revision ? { bridge_revision: receipt.bridge_revision } : {}),
        evidence: receipt.evidence,
      } as unknown as StampMotifProfileInput, options),
    };
  }
  if (action === 'build_preflight') {
    const resolvedSource = source();
    const inventoryTotal = Number(args.inventory_total ?? options.installedInventory?.presets.length);
    if (!Number.isSafeInteger(inventoryTotal) || inventoryTotal < 1) throw new Error('brush_pack_profile build_preflight requires positive inventory_total');
    return {
      ok: true,
      action,
      ...buildBrushPreflightFromProfiles({
        ...resolvedSource,
        inventory_total: inventoryTotal,
        preset_states: presetStatesFromUnknown(args.preset_states),
        required_roles: sceneRolesFromUnknown(args.required_roles),
      }, options),
    };
  }
  throw new Error('brush_pack_profile action must be plan|record_media|record_stamp|build_preflight');
}
