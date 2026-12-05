import { createHash } from 'node:crypto';
import { normalizeSceneOwnershipPlan, MANUAL_EDIT_GUIDANCE, type SceneOwnershipPlan } from '../scene-ownership-plan.js';
import { DEPICTION_DETAIL_GUIDANCE, wholeObjectDepiction } from '../depiction-detail.js';

const STATUSES = ['independent', 'combined', 'missing', 'unknown', 'reference'] as const;
const idSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$' };
export const EDITABLE_SCOPE_REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false,
  description: 'Same delivered-image review, no extra model call. Compare independently editable visible parts with the declared inventory AND actual owner/layer topology. Report undeclared parts even if the artist called the whole object single-component. Composite appearance alone does not prove pixel separation; use read-only owner/mask evidence or exact owner-bound BEFORE/AFTER pixel changes with topology; otherwise unknown. Command success alone is not evidence. Many marks for one part are legal.',
  properties: {
    request_id: { type: 'string' },
    parts: { type: 'array', maxItems: 128, items: { type: 'object', additionalProperties: false,
      properties: { semantic_id: idSchema, layer_id: { type: ['integer', 'null'], minimum: 1 },
        status: { type: 'string', enum: [...STATUSES] }, visible: { type: 'string', minLength: 10, maxLength: 400 },
        manual_edit_review: { type: 'object', additionalProperties: false, required: ['status','visible'], properties: { status: { type: 'string', enum: ['pass','fail','unknown'] }, visible: { type: 'string', minLength: 10, maxLength: 400 } } } },
      required: ['semantic_id', 'layer_id', 'status', 'visible'] } },
    unmapped_parts: { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: false,
      properties: { owner_id: idSchema, visible: { type: 'string', minLength: 10, maxLength: 400 } }, required: ['owner_id', 'visible'] } },
    replacements: { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: false,
      properties: { owner_id: idSchema, semantic_ids: { type: 'array', minItems: 1, maxItems: 128, uniqueItems: true, items: idSchema } },
      required: ['owner_id', 'semantic_ids'] } },
  }, required: ['request_id', 'parts', 'unmapped_parts'],
};

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ownerId = (record: any) => record?.args?.logical_layer?.hypothesis_id ?? record?.logical_layer?.hypothesis_id;
const positiveLayer = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;

function manualEvidence(record: any, plan: SceneOwnershipPlan, layerByOwner: Map<string, number | null>) {
  const snapshot = record.preview?.edit_topology;
  const rows: any[] = snapshot?.protocol === 'photoshop.edit_topology.v1' && snapshot.status === 'observed'
    && snapshot.document_id === record.args?.document_id && Array.isArray(snapshot.layers) && snapshot.layers.length <= 512 ? snapshot.layers : [];
  const byId = new Map(rows.map(row => [row.id, row]));
  const valid = rows.length > 0 && byId.size === rows.length && rows.every(row => positiveLayer(row.id) && (row.parent_id === null || (byId.get(row.parent_id)?.kind === 'group' && rows.indexOf(byId.get(row.parent_id)) < rows.indexOf(row))));
  const binding = (semantic: string) => layerByOwner.get(plan.units.find(unit => unit.semantic_id === semantic)?.owner_id ?? '') ?? null;
  const ancestry = (id: number | null): number[] => {
    const parents: number[] = [];
    let parent = byId.get(id)?.parent_id;
    while (positiveLayer(parent) && !parents.includes(parent)) { parents.push(parent); parent = byId.get(parent)?.parent_id; }
    return parents;
  };
  const evidence = new Map<string, any>();
  for (const unit of plan.units) {
    const edit = unit.manual_edit;
    if (!edit) continue;
    const id = binding(unit.semantic_id);
    const actual = valid ? byId.get(id) : undefined;
    const group = edit.transform_group;
    const members = group ? plan.units.filter(row => row.manual_edit?.transform_group?.id === group.id).map(row => binding(row.semantic_id)).filter((id): id is number => id !== null) : [];
    const stationary = edit.stationary_semantic_ids.map(semantic_id => ({ semantic_id, layer_id: binding(semantic_id) }));
    const parent = actual && byId.get(actual.parent_id);
    const groupRequired = members.length > 1;
    const groupOk = !!parent && parent.kind === 'group' && parent.name === group?.name && parent.opacity === 100 && parent.visible === true
      && parent.clipping === false && /pass.?through/i.test(parent.blend_mode)
      && rows.filter(row => row.parent_id === parent.id).length === members.length
      && members.every(member => byId.get(member)?.parent_id === parent.id);
    const moving = groupRequired && groupOk && ['move','scale'].includes(edit.action) ? parent.id : id;
    const stationaryOk = stationary.every(row => row.layer_id !== null && byId.has(row.layer_id) && row.layer_id !== moving && !ancestry(row.layer_id).includes(moving));
    const top = rows.filter(row => row.parent_id === null);
    const receiver = edit.receiver_semantic_id ? binding(edit.receiver_semantic_id) : null;
    const otherGroupMembers = edit.lighting === 'cast-shadow' ? plan.units.filter(row => row.manual_edit?.transform_group && row.manual_edit.transform_group.id !== plan.units.find(part => part.semantic_id === edit.receiver_semantic_id)?.manual_edit?.transform_group?.id).map(row => binding(row.semantic_id)) : [];
    const shadowInObjectGroup = !!actual && otherGroupMembers.some(member => member !== null && ancestry(member).some(parentId => ancestry(id).includes(parentId)));
    const shadowOk = !edit.receiver_semantic_id || (receiver !== null && byId.has(receiver) && rows.indexOf(actual) < rows.indexOf(byId.get(receiver)) && !shadowInObjectGroup);
    const physical = !actual ? 'unknown' : actual.kind === 'group' || actual.name !== edit.layer_name || (groupRequired && !groupOk) || !shadowOk
      || (edit.lighting === 'scene-wide' && top[0]?.id !== id)
      || stationary.some(row => row.layer_id !== null && (row.layer_id === moving || ancestry(row.layer_id).includes(moving))) ? 'fail'
      : !stationaryOk ? 'unknown' : 'pass';
    const baseId = edit.underlay ? binding(edit.underlay.semantic_id) : null;
    const bounds = edit.underlay?.reveal_bounds;
    const coverage = valid && bounds && Array.isArray(snapshot.underlay_checks) ? snapshot.underlay_checks.find((row: any) =>
      row.semantic_id === unit.semantic_id && row.layer_id === baseId && JSON.stringify(row.bounds) === JSON.stringify(bounds)) : undefined;
    const area = bounds ? (bounds.right - bounds.left) * (bounds.bottom - bounds.top) : 0;
    const coverageStatus = coverage && area > 0 && coverage.checked_pixels === area && Number.isSafeInteger(coverage.opaque_pixels)
      && coverage.opaque_pixels >= 0 && coverage.opaque_pixels <= area && byId.has(baseId) && rows.indexOf(byId.get(baseId)) > rows.indexOf(actual)
      ? coverage.status === 'covered' && coverage.opaque_pixels === area ? 'covered' : coverage.status === 'holes' && coverage.opaque_pixels < area ? 'holes' : 'unknown' : 'unknown';
    evidence.set(unit.semantic_id, { plan: edit, actual_layer: actual ? { id, name: actual.name, parent_id: actual.parent_id, kind: actual.kind } : null,
      group: group ? { required: groupRequired, status: !actual ? 'unknown' : !groupRequired ? 'single-layer' : groupOk ? 'verified' : 'mismatch', group_id: groupOk ? parent.id : null, member_layer_ids: members } : null,
      stationary, physical_status: physical, ...(edit.underlay ? { underlay: { layer_id: baseId, coverage: coverageStatus, content: 'not-assessed' } } : {}), manual_transform_undo: 'not-tested' });
  }
  return evidence;
}

/** Host judges arbitrary visual semantics; the server checks identity and topology. */
export function editableScopeRequest(record: any, state: any, rawPlan: any, owners: any[], whole = false) {
  if (!record?.visual || !record.preview?.sha256 || !rawPlan || record.rolled_back
    || record.current_frame_authority === false || record.verdict?.disposition === 'rollback') return undefined;
  const plan = normalizeSceneOwnershipPlan(rawPlan);
  const currentOwner = ownerId(record);
  const layerByOwner = new Map(owners.map(row => [row.hypothesis_id, positiveLayer(row.layer_id)]));
  const manual = manualEvidence(record, plan, layerByOwner);
  const topology = plan.units.map(unit => ({ semantic_id: unit.semantic_id, owner_id: unit.owner_id,
    role: unit.role, editability: unit.editability, edit_axes: unit.edit_axes ?? [], layer_id: layerByOwner.get(unit.owner_id) ?? null,
    ...(manual.has(unit.semantic_id) ? { manual_edit_evidence: manual.get(unit.semantic_id) } : {}) }));
  const signature = hash({ plan, topology: topology.map(row => {
    const { manual_edit_evidence, ...rest } = row;
    if (!manual_edit_evidence) return rest;
    const { underlay, ...physical } = manual_edit_evidence;
    return { ...rest, manual_edit_evidence: { ...physical, ...(underlay ? { underlay: { layer_id: underlay.layer_id } } : {}) } };
  }) });
  const wholeScene = whole || !currentOwner || state.editable_scope_review?.topology_signature !== signature
    || (state.editable_scope_review?.operation_id === record.id && state.editable_scope_review.scope === 'whole-scene');
  const parts = wholeScene ? topology : topology.filter(row => row.owner_id === currentOwner);
  if (!parts.length) return undefined;
  const request_id = hash({ version: 'editable-scope-v1', operation_id: record.id, frame: record.preview.sha256,
    brief: state.original_brief, incarnation: state.document_incarnation_id, signature, wholeScene, currentOwner });
  return { required: wholeScene, request_id, operation_id: record.id, scope: wholeScene ? 'whole-scene' : 'touched-owner', parts,
    whole_object_components: (plan.objects ?? []).filter(object => wholeObjectDepiction(object.depiction))
      .map(object => ({ object_id: object.object_id, component_semantic_ids: object.component_semantic_ids, depiction: object.depiction })),
    detail_policy: DEPICTION_DETAIL_GUIDANCE,
    ...(manual.size ? { manual_edit_policy: MANUAL_EDIT_GUIDANCE + ' For manual_edit_evidence, evaluate the likely correction in manual_edit_review. Topology proves structure, not hidden painted content. Underlay alpha coverage does not establish absence of baked contours; use owner-bound base evidence, otherwise unknown. Never assert actual transform or Undo from this review.' } : {}),
    topology_signature: signature, frame_sha256: record.preview.sha256,
    instruction: 'Review the brief, exact pixels and these layer bindings together. Use detail_policy and whole_object_components to choose inventory at delivered scale and for requested edits. Do not invent anatomical subparts of a permitted contextual whole figure. List any part requiring independent editing at that scale absent from this map in unmapped_parts, pinned to its current owner. Single-component and continuous-field labels do not certify completeness. For each required part return its exact layer_id, status and concrete visible evidence. An unpainted planned part is missing with layer_id=null; it does not block its creation. Confirm separation with layer-isolated evidence or exact owner-bound BEFORE/AFTER pixel changes and topology; command success alone does not prove it. Otherwise use unknown. Combined owners are frozen; repair on distinct new layers and visually confirm replacements. Retain old pixels as reference; no automatic split or erase.' };
}

export function validateEditableScopeReview(value: any, request: any, state: any, completion?: any) {
  if (!request) {
    if (value !== undefined) throw new Error('editable_scope_review_unbound: no exact ownership review request');
    if (completion?.criteria?.editable_parts === 'pass') throw new Error('editable_scope_plan_required: whole-scene editability requires an inventory bound to actual owners/layers and the exact image review');
    return undefined;
  }
  // A previously VALIDATED review can be reused only for the identical
  // retained frame, operation, inventory topology and request. Never reuse
  // conclusions across painting, a layer move, a changed plan, or completion
  // certification (which has its own explicit final proof obligation).
  const retained = state?.editable_scope_review;
  if (value === undefined && completion === undefined && retained
    && retained.request_id === request.request_id
    && retained.operation_id === request.operation_id
    && retained.frame_sha256 === request.frame_sha256
    && retained.topology_signature === request.topology_signature
    && retained.scope === request.scope
    && Array.isArray(retained.parts) && Array.isArray(retained.unmapped_parts)
    && retained.parts.length === request.parts.length
    && retained.parts.every((part: any, i: number) =>
      part.semantic_id === request.parts[i]?.semantic_id
      && part.layer_id === request.parts[i]?.layer_id
      && part.owner_id === request.parts[i]?.owner_id)) {
    return { review: retained, debt: { ...(state.editable_scope_debt ?? {}) } };
  }
  if (value === undefined && !request.required && completion === undefined) return undefined;
  if (value && value.request_id !== request.request_id)
    throw new Error(`editable_scope_review_binding_mismatch: expected request_id=${request.request_id}, scope=${request.scope}; use the current exact-frame ownership request, preserving actual layer IDs and uncertainty. No new capture or source reads.`);
  if (!value || !Array.isArray(value.parts) || !Array.isArray(value.unmapped_parts)
    || value.parts.length > 128 || value.unmapped_parts.length > 32
    || Object.keys(value).some(key => !['request_id', 'parts', 'unmapped_parts', 'replacements'].includes(key)))
    throw new Error('editable_scope_review_required: submit request_id, parts and unmapped_parts in the existing exact-image observation; no source reads or separate Critic call');
  const expected = new Map<string, any>(request.parts.map((row: any) => [row.semantic_id, row]));
  const seen = new Set<string>();
  const evidence = (text: any) => typeof text === 'string' && text.trim().length >= 10 && text.trim().length <= 400;
  const debts: Record<string, any> = { ...(state.editable_scope_debt ?? {}) };
  const rows: any[] = [];
  for (const row of value.parts) {
    const part = expected.get(row?.semantic_id);
    if (!part || seen.has(row.semantic_id) || !STATUSES.includes(row.status) || row.layer_id !== part.layer_id || !evidence(row.visible)
      || Object.keys(row).some(key => !['semantic_id', 'layer_id', 'status', 'visible', 'manual_edit_review'].includes(key)))
      throw new Error('editable_scope_review_invalid: unique declared semantic_id, exact current layer_id, status and concrete visible evidence required');
    seen.add(row.semantic_id);
    if (row.status === 'independent' && !part.layer_id) throw new Error('editable_scope_layer_missing: unpainted declarations cannot pass');
    if (row.status === 'reference' && part.editability !== 'temporary' && !debts[part.owner_id]?.frozen)
      throw new Error('editable_scope_reference_invalid: an active editable part cannot be relabelled as reference');
    const manual = part.manual_edit_evidence;
    const review = row.manual_edit_review;
    if (review !== undefined && (!manual || !review || !['pass','fail','unknown'].includes(review.status) || !evidence(review.visible) || Object.keys(review).some(key => !['status','visible'].includes(key)))) throw new Error('manual_edit_review_invalid');
    const manualStatus = !manual ? undefined : manual.physical_status === 'fail' || manual.underlay?.coverage === 'holes' || review?.status === 'fail' ? 'fail'
      : manual.physical_status !== 'pass' || (manual.underlay && manual.underlay.coverage !== 'covered') || review?.status !== 'pass' ? 'unknown' : 'pass';
    rows.push({ ...row, owner_id: part.owner_id, ...(manual ? { manual_edit_status: manualStatus, manual_edit_evidence: manual } : {}) });
    if (part.layer_id && (['combined', 'missing', 'unknown'].includes(row.status) || (row.status === 'independent' && manual && manualStatus !== 'pass'))) {
      const prior = debts[part.owner_id];
      debts[part.owner_id] = { ...prior, status: prior?.status === 'replaced' ? 'replaced' : 'open',
        frozen: prior?.frozen === true || row.status === 'combined', layer_id: part.layer_id, visible: manual && manualStatus !== 'pass' ? 'Manual edit ' + manualStatus + ': ' + (review?.visible ?? row.visible) : row.visible };
    } else if (row.status === 'independent' && !debts[part.owner_id]?.frozen) delete debts[part.owner_id];
  }
  if (seen.size !== expected.size) throw new Error('editable_scope_review_incomplete: cover every part in the supplied review request once');
  const independent = rows.filter(row => row.status === 'independent');
  const independentOwners = new Map<number, string>();
  for (const row of independent) {
    const previous = independentOwners.get(row.layer_id);
    if (previous && previous !== row.owner_id) throw new Error('scene_component_layer_conflict: independent owners share a physical layer');
    independentOwners.set(row.layer_id, row.owner_id);
  }
  for (const row of value.unmapped_parts) {
    const part = request.parts.find((part: any) => part.owner_id === row?.owner_id);
    if (!part || !part.layer_id || !evidence(row.visible) || Object.keys(row).some(key => !['owner_id', 'visible'].includes(key)))
      throw new Error('editable_scope_unmapped_invalid: identify a reviewed painted owner and its undeclared visible part');
    debts[row.owner_id] = { status: 'open', frozen: true, layer_id: part.layer_id, visible: row.visible };
  }
  const replacements = value.replacements ?? [];
  if (!Array.isArray(replacements) || replacements.length > 32) throw new Error('editable_scope_replacements_invalid');
  const replaced = new Set<string>();
  for (const replacement of replacements) {
    const debt = debts[replacement?.owner_id];
    if (!debt?.frozen || replaced.has(replacement.owner_id) || !Array.isArray(replacement.semantic_ids) || !replacement.semantic_ids.length
      || replacement.semantic_ids.length > 128 || new Set(replacement.semantic_ids).size !== replacement.semantic_ids.length
      || Object.keys(replacement).some(key => !['owner_id', 'semantic_ids'].includes(key))) throw new Error('editable_scope_replacement_invalid');
    for (const id of replacement.semantic_ids) {
      const part = independent.find(row => row.semantic_id === id);
      if (!part || part.owner_id === replacement.owner_id || part.layer_id === debt.layer_id)
        throw new Error('editable_scope_replacement_unproven: confirm new independent replacement parts on distinct actual layers in a whole-scene review');
    }
    if (request.scope !== 'whole-scene') throw new Error('editable_scope_replacement_requires_whole_scene');
    replaced.add(replacement.owner_id);
    debts[replacement.owner_id] = { ...debt, status: 'replaced', replacement_semantic_ids: replacement.semantic_ids };
  }
  const failedParts = rows.some(row => row.status !== 'independent'
    && !(row.status === 'reference' && (debts[row.owner_id]?.status === 'replaced' || expected.get(row.semantic_id)?.editability === 'temporary')));
  const openDebt = Object.values(debts).some((row: any) => row.status !== 'replaced');
  if (completion?.criteria?.editable_parts === 'pass'
    && (request.scope !== 'whole-scene' || !independent.length || failedParts || openDebt || value.unmapped_parts.length))
    throw new Error('editable_parts_completion_unproven: missing, combined, unknown or undeclared parts leave whole-scene editability unfinished');
  return { review: { request_id: request.request_id, operation_id: request.operation_id, frame_sha256: request.frame_sha256,
    topology_signature: request.topology_signature, scope: request.scope, parts: rows, unmapped_parts: value.unmapped_parts }, debt: debts };
}

export function persistEditableScopeReview(review: any) {
  return review ? { editable_scope_review: review.review, editable_scope_debt: review.debt } : {};
}

export function editableOwnerScopeIssue(debts: any, owner: string) {
  const debt = debts?.[owner];
  if (!debt?.frozen) return undefined; // missing/unknown dedicated components retain completion debt but remain repairable
  return { code: 'scene_editable_scope_blocked', message: `Owner ${owner} lacks confirmed independent editable scope: ${debt.visible}. ${debt.frozen ? 'This combined/reference owner is permanently frozen; preserve its pixels and build independently editable replacement parts on distinct new layers.' : 'Use the same delivered-image review to confirm its isolated scope; unknown evidence is not pass.'}` };
}
