import { createHash } from 'node:crypto';
import { readContractPath } from './contract-error-provenance.js';
import type { RepairableViolation } from './preflight-repair.js';
import { strokeExecutionBudget } from '../../tools/painting-tools.js';

type Row = Record<string, unknown>;
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(record) : [];
const canonical = (value: unknown): string => JSON.stringify(value, (_key, entry) =>
  entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry) ?? 'null';
const hash = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
const sorted = (values: unknown[]): unknown[] => [...new Map(values.map(value => [canonical(value), value])).entries()]
  .sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
const pick = (row: Row, keys: string[]): Row => Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
const actions = (pass: Row) => rows(pass.actions);
const targets = (pass: Row) => sorted([
  record(pass.logical_layer).layer_id,
  ...actions(pass).flatMap(action => {
    const args = record(action.args);
    return [args.layer_id, ...rows(args.regions).map(region => region.layer_id)];
  }),
].filter(value => value !== undefined));
const owner = (pass: Row) => pass.target_owner_id ?? record(pass.logical_layer).hypothesis_id;
const actionKind = (pass: Row) => String(pass.action ?? pass.action_class ?? '').toLowerCase();

/** Persist only bounded hashes of relevant facts, not prompts/geometry or raw
 * diagnostics. A request ID is transport identity, not semantic progress. */
export interface SemanticRetryWitness {
  protocol: 'photoshop.guard.semantic_retry.v1';
  scope: string;
  facts: Array<{ reason: string; hash: string }>;
  native_reason?: string;
}
export function sanitizeSemanticRetryWitness(value: unknown): SemanticRetryWitness | undefined {
  const row = record(value);
  if (row.protocol !== 'photoshop.guard.semantic_retry.v1' || typeof row.scope !== 'string'
    || !/^[a-f0-9]{64}$/.test(row.scope) || !Array.isArray(row.facts) || row.facts.length > 64) return;
  const facts: SemanticRetryWitness['facts'] = [];
  for (const value of row.facts) {
    const fact = record(value);
    if (typeof fact.reason !== 'string' || !/^[a-f0-9]{64}$/.test(fact.reason)
      || typeof fact.hash !== 'string' || !/^[a-f0-9]{64}$/.test(fact.hash)) return;
    facts.push({ reason: fact.reason, hash: fact.hash });
  }
  return { protocol: 'photoshop.guard.semantic_retry.v1', scope: row.scope, facts,
    ...(typeof row.native_reason === 'string' && /^[a-z0-9_-]{1,100}$/.test(row.native_reason)
      ? { native_reason: row.native_reason } : {}) };
}

/** Called only for a Guard-classified terminal non-execution, never a timeout
 * or a failed/partially applied native mutation. Unknown causes are deliberately
 * not interpreted as permission to repaint. */
export function nativeRetryWitness(pass: Row, reason: string, context: Row): SemanticRetryWitness | undefined {
  const witness = semanticRetryWitness(pass, [], context);
  if (!witness || !/^[a-z0-9_-]{1,100}$/.test(reason)) return undefined;
  const target = targets(pass);
  const owners = sorted(rows(context.logical_layer_owners)
    .filter(row => row.hypothesis_id === owner(pass) || target.includes(row.layer_id))
    .map(row => pick(row, ['hypothesis_id', 'layer_id'])));
  let relevant: unknown = [target, owners];
  if (/budget|reserve/.test(reason) || reason === 'no_stroke_batch_dispatched') {
    relevant = [relevant, actions(pass).map(action => {
      const args = record(action.args);
      if (action.tool === 'photoshop_paint_strokes') {
        try {
          const cost = strokeExecutionBudget(args);
          return [action.tool, String(args.batch_mode ?? 'AUTO').toUpperCase(), cost.render_strokes, cost.auto_batches];
        } catch { /* Malformed authoring is still rejected by ordinary preflight. */ }
      }
      return [action.tool, args.batch_mode, ...['strokes', 'dabs', 'regions'].map(key =>
        rows(args[key]).map(mark => [rows(mark.points).length, rows(mark.contours).map(contour => rows(contour.points).length)]))];
    })];
  } else if (/brush|footprint|preset/.test(reason)) {
    relevant = [relevant, pick(pass, ['preferred_brush_role', 'brush_role', 'preferred_method_id']),
      context.brush_inventory_scope, context.brush_pack_id,
      actions(pass).map(action => pick(record(action.args), ['preset', 'name', 'footprint_profile_id']))];
  }
  return { ...witness, native_reason: reason, facts: [{ reason: hash(['native-not-executed', reason]), hash: hash(relevant) }] };
}

export function unresolvedNativeRetry(pass: Row, context: Row): SemanticRetryWitness | undefined {
  const scope = semanticRetryWitness(pass, [], context)?.scope;
  if (!scope) return undefined;
  const recent = rows(context.recent_semantic_retry_attempts).filter(row => sanitizeSemanticRetryWitness(row.semantic_retry)?.scope === scope);
  let start = 0;
  recent.forEach((row, index) => { if (row.outcome !== 'rejected') start = index + 1; });
  for (const row of recent.slice(start).reverse()) {
    const previous = sanitizeSemanticRetryWitness(row.semantic_retry);
    if (!previous?.native_reason) continue;
    const current = nativeRetryWitness(pass, previous.native_reason, context);
    if (semanticRetryDecision(current, recent) === 'no-progress') return current;
  }
  return undefined;
}

export function semanticRetryWitness(pass: Row, violations: readonly RepairableViolation[], context: Row): SemanticRetryWitness | undefined {
  if (typeof context.document_incarnation_id !== 'string' || !context.document_incarnation_id
    || !Number.isSafeInteger(pass.document_id) || typeof pass.problem_id !== 'string' || !pass.problem_id) return;
  const director = record(context.art_director);
  const ownerId = owner(pass);
  const tools = sorted(actions(pass).map(action => action.tool));
  const scope = hash([pass.document_id, context.document_incarnation_id,
    director.directive_id, director.current_task_id, pass.problem_id, ownerId ?? targets(pass), actionKind(pass), tools]);
  const relevantOwners = rows(context.logical_layer_owners).filter(row =>
    row.hypothesis_id === ownerId || targets(pass).includes(row.layer_id)
    || (Array.isArray(pass.preserve) && pass.preserve.includes(row.hypothesis_id)));
  const ownerFacts = sorted(relevantOwners.map(row => pick(row, ['hypothesis_id', 'layer_id', 'temporary', 'physical_layer_ids'])));
  const layerFacts = {
    targets: targets(pass), owner: ownerId, owners: ownerFacts,
    decision: record(pass.logical_layer).decision,
    preserve: sorted(Array.isArray(pass.preserve) ? pass.preserve : []),
    protected: sorted(Array.isArray(pass.protected_layer_ids) ? pass.protected_layer_ids : []),
    replace: sorted(Array.isArray(pass.replace_protected_layer_ids) ? pass.replace_protected_layer_ids : []),
    // Keep explicit conflict fields; never treat a display name as authority.
    cross_layer_correction: pass.cross_layer_correction,
  };
  const facts = violations.filter(v => v.scope === 'next_operation').slice(0, 64).map(v => {
    const details = record(v.details);
    const path = typeof details.path === 'string' ? details.path : v.message.match(/(?:next_pass|painting_intent)\.[A-Za-z0-9_.[\]-]+/)?.[0];
    const relative = path?.replace(/^(next_pass|painting_intent)\./, '').replace(/^next_operation\.args\.steps/, 'actions');
    const boundary = details.boundary_id;
    const reason = hash([v.code, relative?.replace(/\[\d+\]/g, '[]'), boundary, details.cause_code]);
    let relevant: unknown;
    if (/edge_(?:boundary|intent|method)|edge_control/.test(v.code)) {
      relevant = [boundary, rows(pass.edges).filter(edge => boundary === undefined || edge.boundary_id === boundary),
        sorted(actions(pass).filter(action => boundary === undefined || (Array.isArray(action.edge_boundary_ids) && action.edge_boundary_ids.includes(boundary)))
          .map(action => [action.tool, action.method_id, sorted(Array.isArray(action.edge_boundary_ids) ? action.edge_boundary_ids : []), targets({ actions: [action] })]))];
    } else if (/layer|owner|protection|technical_binding/.test(v.code)) {
      relevant = [layerFacts, details.target_layer_id, details.owner_id, details.target_present,
        details.candidates === undefined ? undefined : sorted(Array.isArray(details.candidates) ? details.candidates : [details.candidates])];
    } else if (/geometry|attention_binding|scene_.*model|perspective|construction/.test(v.code)) {
      const field = relative ? readContractPath(pass, relative) : undefined;
      relevant = [field?.present ? field : pick(pass, ['region_bounds', 'scene_geometry_model', 'construction', 'painterly', 'scene_camera_imaging_model', 'scene_lighting_color_model']),
        pick(record(pass.logical_layer), ['geometry_binding', 'attention_binding', 'camera_binding', 'lighting_color_binding']),
        context.current_frame_sha256,
        ...['scene_geometry_model', 'scene_camera_imaging_model', 'scene_lighting_color_model'].map(key =>
          pick(record(context[key]), ['model_id', 'revision', 'source_frame'])),
        sorted(Array.isArray(details.allowed_ids) ? details.allowed_ids : []),
        ownerFacts];
    } else if (/brush|method|strategy/.test(v.code)) {
      relevant = [pick(pass, ['preferred_method_id', 'preferred_brush_role', 'brush_role', 'material_role', 'visual_intent', 'scale']),
        sorted(actions(pass).map(action => [action.tool, action.method_id, pick(record(action.args), ['preset', 'name', 'tool', 'size', 'opacity', 'flow'])])),
        context.brush_inventory_scope, context.brush_pack_id,
        details.exhausted_method_classes, details.exhausted_paint_techniques];
    } else if (relative && !/^(request_key|goal|artistic_commentary|description)(\.|$)/.test(relative)) {
      relevant = readContractPath(pass, relative);
    } else {
      // Unstructured diagnostics do not establish a causal change. Only
      // stable typed evidence (not new prose or arbitrary geometry) can.
      relevant = pick(details, ['expected', 'actual', 'allowed_ids', 'allowed_commands', 'cause_code']);
    }
    return { reason, hash: hash(relevant) };
  });
  return { protocol: 'photoshop.guard.semantic_retry.v1', scope,
    facts: sorted(facts) as SemanticRetryWitness['facts'] };
}

export function semanticRetryDecision(current: SemanticRetryWitness | undefined, recent: unknown): 'first' | 'changed' | 'no-progress' | 'unavailable' {
  if (!current || !current.facts.length) return 'unavailable';
  const attempts = rows(recent).filter(attempt => sanitizeSemanticRetryWitness(attempt.semantic_retry)?.scope === current.scope);
  let start = 0;
  attempts.forEach((attempt, index) => { if (attempt.outcome !== 'rejected') start = index + 1; });
  const pending = attempts.slice(start);
  if (!pending.length) return 'first';
  // Catch A->B->A as well as immediate duplicates. A removed or changed
  // reason is progress only relative to the outstanding rejection chain.
  return pending.some(attempt => {
    const old = sanitizeSemanticRetryWitness(attempt.semantic_retry)!;
    const now = new Set(current.facts.map(fact => canonical(fact)));
    return old.facts.length > 0 && old.facts.every(fact => now.has(canonical(fact)));
  }) ? 'no-progress' : 'changed';
}
