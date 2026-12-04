import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicJson } from './guard/session-file-storage.js';

/** Identity is independent of the mutable catalog, backend generation and
 * source attribution. Changing from installed to pack cannot dodge uncertainty. */
export function brushProbeCommandId(name: string, occurrence: number, attempt: number): string {
  return 'brush-probe-operation:' + createHash('sha256').update(JSON.stringify([name, occurrence, attempt])).digest('hex');
}

/** These are stable native command identities, not SessionStore filenames.
 * Keep the original colon form: existing admissions and bridge receipts are
 * keyed by the hash of this exact string. */
export function isBrushProbeCommandId(id: unknown): id is string {
  return typeof id === 'string' && id.length === 'brush-probe-operation:'.length + 64
    && /^brush-probe-operation:[a-f0-9]{64}$/.test(id);
}

/** An upgrade cannot infer that expired legacy bridge receipts never existed.
 * This operator-owned record is never created by the profiling tool. */
export function assertBrushProbeMigrationReady(root: string): void {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(fs.readFileSync(path.join(root, 'probe-migration.v1.json'), 'utf8'));
  } catch {
    throw new Error('brush_probe_migration_required: reconcile legacy native probe receipts and explicitly attest the activation boundary before new probes');
  }
  if (record?.protocol !== 'photoshop.brush_probe.migration.v1'
    || !['fresh-installation', 'legacy-reconciled'].includes(String(record.disposition))
    || record.unresolved_legacy_probes !== false)
    throw new Error('brush_probe_migration_required: invalid or unresolved activation record');
}

type Base = {
  protocol: 'photoshop.brush_probe.operation.v1';
  command_id: string;
  brush_pack_id: string | null;
  preset_name: string;
  occurrence_index: number;
  probe_attempt: number;
  inventory_id: string;
  runtime_revision: string;
  bridge_revision: string;
  footprint_only?: true;
  footprint_intent?: string;
};
export type BrushProbeOperation = Base & ({ state: 'admitted' } | { state: 'completed'; result: Record<string, unknown> });

export function brushProbeRestorationVerified(operation: BrushProbeOperation, value: unknown): boolean {
  const restored = value as Record<string, unknown> | undefined;
  return operation.footprint_only
    ? restored?.observed_configuration_verified === true && restored.empty_workspace_verified === true
      && restored.color_verified === true && restored.preset_identity_verified === false
    : restored?.verified === true && typeof restored.document_id === 'number'
      && Number.isSafeInteger(restored.document_id) && restored.document_id > 0
      && typeof restored.preset === 'string' && !!restored.preset;
}
/** A completion must describe this probe, not merely contain a restoration
 * flag. The stable receipt ID alone cannot repair contradictory result data. */
export function brushProbeCompletionVerified(operation: BrushProbeOperation, value: unknown): boolean {
  const data = value as Record<string, unknown> | undefined;
  return data?.operation === 'probe_media_brush' && data.preset_name === operation.preset_name
    && (data.occurrence_index === undefined ? operation.occurrence_index === 0 : data.occurrence_index === operation.occurrence_index)
    && (operation.footprint_only ? data.footprint_only === true : data.footprint_only === undefined || data.footprint_only === false)
    && brushProbeRestorationVerified(operation, data.restoration);
}
/** A failed native operation can become terminal only when the original
 * command was never claimed, or UXP verified disposal AND restoration.
 * The returned result is deliberately never profile-eligible. */
export function terminalBrushProbeFailure(operation: BrushProbeOperation, receipt: unknown): Record<string, unknown> | undefined {
  const row = receipt as Record<string, any> | undefined;
  if (!row || row.protocol !== 'photoshop.uxp.command_receipt.v1' || row.command_id !== operation.command_id
    || row.action !== 'probe_media_brush' || row.terminal !== true
    || row.result?.protocol !== 'photoshop.uxp.command_result.v1' || row.result.id !== operation.command_id
    || row.result.ok !== false) return;
  const notClaimed = row.state === 'not-claimed';
  if (notClaimed && (row.claimed_at !== undefined || row.completed_at !== undefined || row.failed_at !== undefined)) return;
  const proof = row.result.data?.finalization;
  const restored = proof?.restoration;
  if (!notClaimed) {
    if (row.state !== 'failed' || proof?.protocol !== 'photoshop.brush_probe.finalization.v1'
      || proof.preset_name !== operation.preset_name || proof.occurrence_index !== operation.occurrence_index
      || proof.footprint_only !== (operation.footprint_only === true)
      || proof.cleanup_verified !== true || !Number.isSafeInteger(proof.probe_document_id) || proof.probe_document_id <= 0
      || proof.probe_document_witness?.protocol !== 'photoshop.uxp.document_instance_witness.v1'
      || typeof proof.probe_document_witness.session_id !== 'string' || !proof.probe_document_witness.session_id
      || typeof proof.probe_document_witness.token !== 'string' || !proof.probe_document_witness.token
      || (operation.footprint_only
        ? restored?.observed_configuration_verified !== true || restored.empty_workspace_verified !== true
          || restored.color_verified !== true || restored.preset_identity_verified !== false
        : restored?.verified !== true || !Number.isSafeInteger(restored.document_id) || restored.document_id <= 0
          || restored.document_id === proof.probe_document_id || typeof restored.preset !== 'string' || !restored.preset)) return;
  }
  return { ok: false, stable_command_id: operation.command_id, probe_attempt: operation.probe_attempt,
    requested_preset: operation.preset_name, classification_status: notClaimed ? 'not-executed' : 'failed-restored',
    receipt_state: row.state, native_terminal_verified: true,
    preflight_eligible: false, footprint_eligible: false, profile_current: false,
    mutation_replay_permitted: false, error: row.result.error ?? 'brush_probe_failed',
    ...(notClaimed ? {} : { finalization: proof }) };
}
/** A failed/unresolved probe can leave global brush state
 * uncertain. Changing the candidate name cannot bypass that debt. */
export function assertNoOtherUnresolvedFootprintProbe(root: string, currentId: string): void {
  for (const checked of listBrushProbeOperations(root)) {
    if (checked.state === 'admitted' && checked.command_id !== currentId)
      throw new Error((checked.footprint_only ? 'brush_footprint_execution_unresolved:' : 'brush_probe_execution_unresolved:') + checked.command_id);
  }
}
export function listBrushProbeOperations(root: string): BrushProbeOperation[] {
  const directory = path.join(root, 'probe-operations');
  if (!fs.existsSync(directory)) return [];
  const operations: BrushProbeOperation[] = [];
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith('.json')) continue;
    const row = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')) as BrushProbeOperation;
    const checked = readBrushProbeOperation(root, row.command_id);
    if (!checked || path.basename(operationFile(root, checked.command_id)) !== name)
      throw new Error('brush_probe_operation_corrupt:' + name);
    operations.push(checked);
  }
  return operations;
}
export function normalizeFootprintIntent(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 400)
    throw new Error('brush_footprint_intent_required');
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}
export type FootprintStrokeMode = { size: number; opacity: number; flow: number };
export type FootprintSampleModes = { strokes: FootprintStrokeMode[]; dabs: FootprintStrokeMode[] };
/** Native probe readbacks only. Legacy receipts have no measured modes. */
export function validateFootprintSampleModes(value: unknown): FootprintSampleModes | undefined {
  if (value === undefined) return undefined;
  const row = value as Record<string, unknown> | null;
  const validModes = (modes: unknown): modes is FootprintStrokeMode[] => Array.isArray(modes) && modes.length > 0 && modes.length <= 16
    && modes.every(mode => mode && typeof mode === 'object' && Object.keys(mode).length === 3
      && typeof mode.size === 'number' && Number.isFinite(mode.size) && mode.size > 0
      && typeof mode.opacity === 'number' && Number.isFinite(mode.opacity) && mode.opacity >= 0 && mode.opacity <= 100
      && typeof mode.flow === 'number' && Number.isFinite(mode.flow) && mode.flow >= 0 && mode.flow <= 100);
  if (!row || Object.keys(row).length !== 2 || !validModes(row.strokes) || !validModes(row.dabs))
    throw new Error('brush_footprint_sample_modes_invalid');
  return { strokes: row.strokes.map(mode => ({ ...mode })), dabs: row.dabs.map(mode => ({ ...mode })) };
}
export const FOOTPRINT_TRAIT_VALUES = {
  shape: ['single-line', 'bundle'],
  continuity: ['continuous', 'broken'],
  edge: ['soft', 'hard'],
  weight: ['thin', 'broad'],
} as const;
export type FootprintTraits = { [K in keyof typeof FOOTPRINT_TRAIT_VALUES]?: typeof FOOTPRINT_TRAIT_VALUES[K][number] };
export const FOOTPRINT_TRAITS_SCHEMA = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: Object.fromEntries(Object.entries(FOOTPRINT_TRAIT_VALUES).map(([key, values]) => [key, { type: 'string', enum: [...values] }])),
};
export function validateFootprintTraits(value: unknown): FootprintTraits | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length
    || Object.entries(value).some(([key, trait]) => !(Object.prototype.hasOwnProperty.call(FOOTPRINT_TRAIT_VALUES, key))
      || !(FOOTPRINT_TRAIT_VALUES[key as keyof FootprintTraits] as readonly unknown[]).includes(trait)))
    throw new Error('brush_footprint_traits_invalid');
  return { ...value } as FootprintTraits;
}
/** Limited bilingual query vocabulary, not automatic classification of saved pixels. */
export function inferFootprintQueryTraits(intent: string): FootprintTraits {
  const s = normalizeFootprintIntent(intent);
  const result: FootprintTraits = {};
  const pairs = [
    ['shape', 'single-line', /\b(?:single|individual) (?:line|hair|strand)\b|одиночн\p{L}* (?:лини|волоск)/u, 'bundle', /\b(?:bundles?|tufts?|clumps?|strands)\b|(?:пряд|пуч|клоч)\p{L}*/u],
    ['continuity', 'continuous', /\b(?:continuous|unbroken|solid)\b|сплошн\p{L}*|непрерывн\p{L}*/u, 'broken', /\b(?:broken|intermittent|dashed)\b|прерывист\p{L}*|рван\p{L}*/u],
    ['edge', 'soft', /\b(?:soft|feathered)\b|мягк\p{L}*/u, 'hard', /\b(?:hard|crisp|sharp)\b|(?:ж[её]стк|резк|ч[её]тк)\p{L}*/u],
    ['weight', 'thin', /\b(?:fine|thin|delicate)\b|тонк\p{L}*/u, 'broad', /\b(?:broad|thick|wide)\b|(?:толст|широк)\p{L}*/u],
  ] as const;
  for (const [key, first, a, second, b] of pairs) {
    if (a.test(s) !== b.test(s)) Object.assign(result, { [key]: a.test(s) ? first : second });
  }
  return result;
}
function operationFile(root: string, id: string): string {
  return path.join(root, 'probe-operations', createHash('sha256').update(id).digest('hex') + '.json');
}
function validateBrushProbeOperation(operation: BrushProbeOperation, id: string): void {
    if (operation.protocol !== 'photoshop.brush_probe.operation.v1' || operation.command_id !== id
      || brushProbeCommandId(operation.preset_name, operation.occurrence_index, operation.probe_attempt) !== id
      || typeof operation.preset_name !== 'string' || !operation.preset_name.trim() || operation.preset_name.trim() !== operation.preset_name
      || !Number.isSafeInteger(operation.occurrence_index) || operation.occurrence_index < 0
      || !Number.isSafeInteger(operation.probe_attempt) || operation.probe_attempt < 0
      || (operation.brush_pack_id !== null && (typeof operation.brush_pack_id !== 'string' || !operation.brush_pack_id.trim()))
      || !operation.inventory_id || !operation.runtime_revision || !operation.bridge_revision
      || (operation.footprint_only !== undefined && (operation.footprint_only !== true || operation.brush_pack_id !== null))
      || (operation.footprint_intent !== undefined && (!operation.footprint_only || normalizeFootprintIntent(operation.footprint_intent) !== operation.footprint_intent))
      || (operation.state !== 'admitted' && operation.state !== 'completed')
      || (operation.state === 'completed' && (!operation.result || operation.result.stable_command_id !== id
        || (operation.result.receipt_state !== 'completed'
          && (!['failed', 'not-claimed'].includes(String(operation.result.receipt_state))
            || operation.result.ok !== false || operation.result.native_terminal_verified !== true
            || operation.result.preflight_eligible !== false || operation.result.footprint_eligible !== false)))))
      throw new Error('brush_probe_operation_corrupt:' + id);
}
export function readBrushProbeOperation(root: string, id: string): BrushProbeOperation | undefined {
  if (!isBrushProbeCommandId(id)) return undefined;
  try {
    const operation = JSON.parse(fs.readFileSync(operationFile(root, id), 'utf8')) as BrushProbeOperation;
    validateBrushProbeOperation(operation, id);
    return operation;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
export function writeBrushProbeOperation(root: string, operation: BrushProbeOperation): void {
  if (!isBrushProbeCommandId(operation.command_id)) throw new Error('brush_probe_operation_id_invalid');
  validateBrushProbeOperation(operation, operation.command_id);
  const previous = readBrushProbeOperation(root, operation.command_id);
  if (previous) {
    const binding = (entry: BrushProbeOperation) => [entry.protocol, entry.command_id, entry.brush_pack_id,
      entry.preset_name, entry.occurrence_index, entry.probe_attempt, entry.inventory_id,
      entry.runtime_revision, entry.bridge_revision, entry.footprint_only, entry.footprint_intent];
    if (previous.state === 'completed' || JSON.stringify(binding(previous)) !== JSON.stringify(binding(operation)))
      throw new Error('brush_probe_operation_binding_conflict:' + operation.command_id);
  }
  atomicJson(operationFile(root, operation.command_id), operation);
}
