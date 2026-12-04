/** Resolve only mechanically shared fields; never choose or change an owner. */
export function resolveConstructionLayerName(explicit: unknown, partRole: unknown): string | undefined {
  const value = explicit === undefined ? partRole : explicit;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

type NameResolution = { ok: true; name?: string; source: 'explicit' | 'computed' | 'absent' }
  | { ok: false; field: string; kind: 'invalid' | 'conflict'; message: string };

/** A physical producer name and logical name are duplicate declarations of
 * one new layer, whereas a semantic part role is only a computed fallback. */
export function resolveNewLayerName(logical: unknown, producer: unknown, fallback?: unknown): NameResolution {
  const logicalName = resolveConstructionLayerName(logical, undefined);
  const producerName = resolveConstructionLayerName(producer, undefined);
  if (logical !== undefined && !logicalName)
    return { ok: false, field: 'logical_layer.layer_name', kind: 'invalid', message: 'Choose a non-empty string for the new layer name.' };
  if (producer !== undefined && !producerName)
    return { ok: false, field: 'actions[].args.name', kind: 'invalid', message: 'Choose a non-empty physical layer producer name or omit it.' };
  if (logicalName && producerName && logicalName !== producerName)
    return { ok: false, field: 'actions[].args.name', kind: 'conflict',
      message: `Explicit new-layer names disagree: logical_layer=${JSON.stringify(logicalName)}, producer=${JSON.stringify(producerName)}.` };
  const explicit = logicalName ?? producerName;
  const name = explicit ?? resolveConstructionLayerName(undefined, fallback);
  if (!name && fallback !== undefined)
    return { ok: false, field: 'logical_layer.layer_name', kind: 'invalid', message: 'The computed name must be a non-empty string.' };
  return { ok: true, name, source: explicit ? 'explicit' : name ? 'computed' : 'absent' };
}

export type RollbackValue = 'low' | 'moderate' | 'high';
type RollbackField = 'logical_layer.rollback_value' | 'layer_separation_check.rollback_value';
type RollbackResolution = { ok: true; value: RollbackValue | undefined; source: 'logical_layer' | 'layer_separation_check' | 'fallback' | 'absent' }
  | { ok: false; field: RollbackField; kind: 'invalid' | 'conflict'; message: string };

function normalizeRollbackValue(value: unknown): RollbackValue | undefined {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : undefined;
  return normalized === 'low' || normalized === 'moderate' || normalized === 'high' ? normalized : undefined;
}

export function resolveLayerRollbackValue(logical: unknown, separation: unknown, fallback: unknown): RollbackResolution {
  const logicalValue = normalizeRollbackValue(logical);
  const separationValue = normalizeRollbackValue(separation);
  if (logical !== undefined && logicalValue === undefined) return {
    ok: false, field: 'logical_layer.rollback_value', kind: 'invalid', message: 'Choose low, moderate or high.',
  };
  if (separation !== undefined && separationValue === undefined) return {
    ok: false, field: 'layer_separation_check.rollback_value', kind: 'invalid', message: 'Choose low, moderate or high.',
  };
  if (logicalValue !== undefined && separationValue !== undefined && logicalValue !== separationValue) return {
    ok: false, field: 'layer_separation_check.rollback_value', kind: 'conflict',
    message: `Explicit rollback values disagree: logical_layer=${logical}, layer_separation_check=${separation}. Choose one consistent assessment.`,
  };
  const value = logicalValue ?? separationValue ?? normalizeRollbackValue(fallback);
  if (value === undefined && fallback !== undefined) return {
    ok: false, field: 'logical_layer.rollback_value', kind: 'invalid', message: 'The inherited rollback value is invalid; choose low, moderate or high explicitly.',
  };
  return { ok: true, value, source: logicalValue !== undefined ? 'logical_layer'
    : separationValue !== undefined ? 'layer_separation_check' : value !== undefined ? 'fallback' : 'absent' };
}

type Row = Record<string, unknown>;
export type PaintingLayerLifecycle =
  | { kind: 'create'; ownerId: string; decision: 'create-new' | 'temporary-hypothesis'; defaultName?: unknown; producerName?: unknown; createStepId?: string }
  | { kind: 'continue' | 'reconstruct'; ownerId: string; decision: 'continue-logical-layer' | 'adjust'; layerId: unknown; durableName?: unknown };

export type ResolvedPaintingLayer =
  | { kind: 'create'; ownerId: string; decision: 'create-new' | 'temporary-hypothesis'; layerName?: string; target?: string }
  | { kind: 'continue' | 'reconstruct'; ownerId: string; decision: 'continue-logical-layer' | 'adjust'; layerId: number; target: number };

export function layerIdentityExpectations(lifecycle: PaintingLayerLifecycle): Row {
  return { hypothesis_id: lifecycle.ownerId, decision: lifecycle.decision,
    layer_id: lifecycle.kind === 'create' ? undefined : lifecycle.layerId };
}

type LayerIssue = { ok: false; field: string; kind: 'invalid' | 'conflict'; message: string };
type LayerResolution = LayerIssue | { ok: true; binding?: ResolvedPaintingLayer; logical?: Row; separation?: Row;
  rollback: Extract<RollbackResolution, { ok: true }>; rollbackSource: 'explicit' | 'computed' | 'durable' | 'absent';
  nameSource: 'explicit' | 'computed' | 'durable' | 'absent' };
const row = (value: unknown): Row | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;

/** A duplicate durable owner is ambiguous, never a last-row-wins binding. */
export function indexPaintingLayerOwners(value: unknown): { unique: Map<string, Row>; ambiguous: Set<string> } {
  const unique = new Map<string, Row>(), ambiguous = new Set<string>();
  for (const item of Array.isArray(value) ? value : []) {
    const owner = row(item), id = resolveConstructionLayerName(owner?.hypothesis_id, undefined);
    if (!owner || !id || ambiguous.has(id)) continue;
    if (unique.has(id)) { unique.delete(id); ambiguous.add(id); }
    else unique.set(id, owner);
  }
  return { unique, ambiguous };
}

export function physicalLayerId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** The lifecycle is selected by the existing semantic registry/method, not by
 * this resolver. Defaults are never mistaken for authored duplicate fields.
 * No Photoshop authority is granted; special migration/recovery stays in Guard. */
export function resolvePaintingLayerContract(input: {
  logical?: unknown; separation?: unknown; logicalDefaults?: Row; separationDefaults?: Row;
  lifecycle?: PaintingLayerLifecycle; rollbackFallback?: unknown; rollbackFallbackSource?: 'computed' | 'durable';
}): LayerResolution {
  const authored = row(input.logical), assessment = row(input.separation);
  const fail = (field: string, kind: LayerIssue['kind'], message: string): LayerIssue => ({ ok: false, field, kind, message });
  if (input.logical !== undefined && !authored) return fail('logical_layer', 'invalid', 'Expected a logical layer object.');
  if (input.separation !== undefined && !assessment) return fail('layer_separation_check', 'invalid', 'Expected a layer separation assessment object.');
  const logical = authored || input.logicalDefaults || input.lifecycle
    ? { ...structuredClone(input.logicalDefaults ?? {}), ...structuredClone(authored ?? {}) } : undefined;
  const separation = assessment || input.separationDefaults
    ? { ...structuredClone(input.separationDefaults ?? {}), ...structuredClone(assessment ?? {}) } : undefined;
  const rollback = resolveLayerRollbackValue(authored?.rollback_value, assessment?.rollback_value, input.rollbackFallback);
  if (!rollback.ok) return rollback;
  if (logical && rollback.value !== undefined) logical.rollback_value = rollback.value;
  if (separation && rollback.value !== undefined) separation.rollback_value = rollback.value;
  let binding: ResolvedPaintingLayer | undefined;
  let nameSource: 'explicit' | 'computed' | 'durable' | 'absent' = 'absent';
  const lifecycle = input.lifecycle;
  if (lifecycle && logical) {
    for (const [key, expected] of Object.entries(layerIdentityExpectations(lifecycle))) {
      if (authored?.[key] !== undefined && authored[key] !== expected)
        return fail(`logical_layer.${key}`, 'conflict', `Authored ${key} must match the selected owner and exact physical layer (${String(expected)}).`);
      if (expected !== undefined) logical[key] = expected;
      else delete logical[key];
    }
    if (lifecycle.kind === 'create') {
      const resolvedName = resolveNewLayerName(authored?.layer_name, lifecycle.producerName, lifecycle.defaultName);
      if (!resolvedName.ok) return resolvedName;
      const name = resolvedName.name;
      if (name) logical.layer_name = name;
      else delete logical.layer_name;
      nameSource = resolvedName.source;
      binding = { kind: 'create', ownerId: lifecycle.ownerId, decision: lifecycle.decision, layerName: name,
        ...(lifecycle.createStepId ? { target: layerCreationTarget(lifecycle.createStepId) } : {}) };
    } else {
      const id = physicalLayerId(lifecycle.layerId);
      if (id === undefined)
        return fail('logical_layer.layer_id', 'invalid', 'The selected durable owner has no valid physical layer id.');
      const name = resolveConstructionLayerName(authored?.layer_name, lifecycle.durableName);
      if (authored?.layer_name !== undefined && !name) return fail('logical_layer.layer_name', 'invalid', 'Choose a non-empty layer name.');
      if (name) logical.layer_name = name;
      nameSource = name ? authored?.layer_name !== undefined ? 'explicit' : 'durable' : 'absent';
      binding = { kind: lifecycle.kind, ownerId: lifecycle.ownerId, decision: lifecycle.decision, layerId: id, target: id };
    }
  }
  const rollbackSource = rollback.source === 'fallback' ? input.rollbackFallbackSource ?? 'computed'
    : rollback.source === 'absent' ? 'absent' : 'explicit';
  return { ok: true, binding, logical, separation, rollback, rollbackSource, nameSource };
}

export function layerCreationTarget(stepId: string): string {
  return `$steps.${stepId}.details.layerId`;
}

/** Only target positions, never a source/receiver/mask or a document pin.
 * Callers retain their method-specific eligibility and history rules. */
export const DIRECT_PAINTING_LAYER_TARGET_TOOLS = new Set([
  'photoshop_move_layer', 'photoshop_rotate_layer', 'photoshop_scale_layer',
  'photoshop_paint_strokes', 'photoshop_paint_dabs', 'photoshop_fill_layer',
  'photoshop_transform_layer', 'photoshop_set_layer_opacity', 'photoshop_delete_layer',
  'photoshop_paint_color_gradient',
]);

export function bindPaintingActionLayer(
  original: Row, target: number | string, allowedExplicit: readonly (number | string)[] = [],
): { action: Row; injected: string[]; conflicts: string[] } {
  const action = structuredClone(original);
  const args = row(action.args);
  const injected: string[] = [], conflicts: string[] = [];
  if (!args) return { action, injected, conflicts };
  const bind = (item: Row, path: string, required: boolean) => {
    const value = item.layer_id;
    if (value === undefined && required) {
      item.layer_id = target;
      injected.push(path);
    } else if (value !== undefined && value !== target && !allowedExplicit.includes(value as number | string)) {
      conflicts.push(path);
    }
  };
  if (DIRECT_PAINTING_LAYER_TARGET_TOOLS.has(String(action.tool))) bind(args, 'args.layer_id', true);
  else if (action.tool === 'photoshop_paint_regions') {
    bind(args, 'args.layer_id', false);
    if (Array.isArray(args.regions)) args.regions.forEach((region, index) => {
      const item = row(region);
      if (item) bind(item, `args.regions[${index}].layer_id`, true);
    });
  }
  return conflicts.length ? { action: original, injected: [], conflicts } : { action, injected, conflicts };
}
