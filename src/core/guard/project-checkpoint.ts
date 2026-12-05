import { createHash } from 'node:crypto';
import fs from 'node:fs';

type Row = Record<string, any>;
export const PROJECT_CHECKPOINT_PROTOCOL = 'paintpilot.project-checkpoint.v1';
export const sha256Bytes = (value: Buffer | string): string => createHash('sha256').update(value).digest('hex');

export function projectFileIdentity(file: string): Row {
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd);
    if (before.size === 0) throw Error('project_checkpoint_empty_file');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes = 0;
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!count) break;
      hash.update(buffer.subarray(0, count)); bytes += count;
    }
    const after = fs.statSync(file);
    if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs
      || after.ino !== before.ino) throw Error('project_checkpoint_file_changed');
    return { sha256: hash.digest('hex'), bytes };
  } finally { fs.closeSync(fd); }
}

export function nativeLayers(result: Row, documentId: number): Row[] {
  if (result.isError) throw Error('project_checkpoint_layers_unavailable');
  const bodies = (result.content ?? []).flatMap((item: Row) => {
    try { return [JSON.parse(item.text)]; } catch { return []; }
  });
  const envelope = bodies.find((body: Row) => Array.isArray((body.details ?? body).layers));
  const body = envelope?.details ?? envelope;
  if (!body || envelope.ok === false
    || (envelope.document_target?.id !== undefined && envelope.document_target.id !== documentId)
    || (body.context?.document?.id !== undefined && body.context.document.id !== documentId)) {
    throw Error('project_checkpoint_layers_unavailable');
  }
  const flattened: Row[] = [];
  const visit = (rows: Row[], parent: number | null): void => {
    for (const layer of rows) {
      if (!Number.isSafeInteger(layer.id) || layer.id <= 0) throw Error('project_checkpoint_layer_identity_invalid');
      flattened.push({ id: layer.id, name: layer.name, kind: layer.kind, parent,
        isBackground: layer.isBackground === true, bounds: layer.bounds ?? null });
      visit(layer.children ?? layer.layers ?? [], layer.id);
    }
  };
  visit(body.layers, null);
  if (new Set(flattened.map(layer => layer.id)).size !== flattened.length) throw Error('project_checkpoint_layer_identity_ambiguous');
  return flattened;
}

/** This is restoration of recorded authority, not registration from layer names.
 * All native ids, topology, pixels, file bytes and origin must agree. */
export function verifyProjectCheckpoint(checkpoint: Row, observation: Row): void {
  if (checkpoint.protocol !== PROJECT_CHECKPOINT_PROTOCOL || !checkpoint.source_incarnation
    || !checkpoint.state || !Array.isArray(checkpoint.records) || !checkpoint.records.length) {
    throw Error('project_checkpoint_invalid');
  }
  if (checkpoint.file.sha256 !== observation.file?.sha256 || checkpoint.file.bytes !== observation.file?.bytes) {
    throw Error('project_checkpoint_file_changed');
  }
  if (checkpoint.preview.sha256 !== observation.preview?.sha256
    || checkpoint.preview.canvas_width !== observation.preview?.canvas_width
    || checkpoint.preview.canvas_height !== observation.preview?.canvas_height) throw Error('project_checkpoint_frame_mismatch');
  if (JSON.stringify(checkpoint.layers) !== JSON.stringify(observation.layers)) throw Error('project_checkpoint_layer_mismatch');
  if (!observation.witness?.session_id || !observation.witness?.token) throw Error('project_checkpoint_witness_missing');
  const ids = new Set(checkpoint.layers.map((layer: Row) => layer.id));
  const owners = checkpoint.owners ?? [];
  const claimed = new Set<number>();
  for (const owner of owners) for (const id of owner.physical_layer_ids ?? [owner.layer_id]) {
    if (!ids.has(id) || claimed.has(id)) throw Error('project_checkpoint_owner_mismatch');
    claimed.add(id);
  }
}

/** Recover a flat, receipt-owned raster document without a pre-existing save
 * manifest. This is intentionally narrower than ordinary checkpoint recovery:
 * unknown layer edits, missing receipts, or unaccounted layers require more
 * evidence, never a name-based owner adoption. No journal is written here. */
export function verifyRetainedRasterJournal(source: Row, bootstrap: Row, records: Row[], observation: Row): Row {
  function fail(reason: string): never { throw Error(`project_journal_recovery_${reason}`); }
  const documentId = source.document_id;
  const expectedWitness = source.document_instance?.confirmed_host_witness ?? source.document_instance?.host_witness;
  const live = observation.document;
  const witness = observation.witness;
  if (!Number.isSafeInteger(documentId) || !source.process_dir || !source.original_brief
    || expectedWitness?.protocol !== 'photoshop.uxp.document_instance_witness.v1' || !expectedWitness.token
    || witness?.protocol !== expectedWitness.protocol || !witness.token || witness.session_id === expectedWitness.session_id
    || !live || live.id !== observation.preview?.document_id) fail('identity_unproven');
  const original = bootstrap?.bootstrap_outcome?.document;
  if (bootstrap?.id !== source.document_instance.bootstrap_operation_id || bootstrap.tool !== 'photoshop_create_document'
    || bootstrap.phase !== 'completed' || bootstrap.failed !== false || original?.id !== documentId
    || original.width !== live.width || original.height !== live.height || original.resolution !== live.resolution) fail('bootstrap_mismatch');
  const frame = records.find(record => record.id === source.current_frame?.operation_id);
  if (!frame || frame.phase !== 'completed' || frame.failed !== false || frame.verdict?.disposition !== 'accept'
    || source.current_frame?.accepted !== true || source.current_frame.sha256 !== source.accepted_frame?.sha256
    || frame.preview?.sha256 !== source.current_frame.sha256 || frame.preview.sha256 !== observation.preview.sha256
    || frame.preview.canvas_width !== live.width || frame.preview.canvas_height !== live.height
    || observation.preview.canvas_width !== live.width || observation.preview.canvas_height !== live.height) fail('frame_mismatch');
  if (projectFileIdentity(source.current_frame.path).sha256 !== frame.preview.sha256
    || projectFileIdentity(observation.preview.materialized_path).sha256 !== frame.preview.sha256) fail('frame_bytes_mismatch');
  const ordered = [...records].sort((a,b) => Number(a.sequence) - Number(b.sequence));
  const layers = new Map<number, Row>();
  const ownerLayers = new Map<string, number>();
  const pending: string[] = [];
  const bodies = (record: Row): Row[] => (record.result?.content ?? []).flatMap((item: Row) => {
    try { return [JSON.parse(item.text)]; } catch { return []; }
  });
  for (const record of ordered) {
    if (record.args?.document_id !== documentId || record.checkpoint_origin) fail('source_scope');
    if (record.execution === 'not-executed') continue;
    if (record.tool === 'photoshop_save_document') {
      if (record.phase !== 'completed' || record.failed || !record.report || (record.operation_receipt && !record.operation_ack)) pending.push(record.id);
      continue;
    }
    if (['photoshop_get_state', 'photoshop_get_layers', 'photoshop_get_preview', 'photoshop_get_history', 'photoshop_list_documents'].includes(record.tool)) continue;
    if (record.tool !== 'photoshop_execute_visual_microplan' || Number(record.sequence) > Number(frame.sequence)
      || record.phase !== 'completed' || record.failed !== false || record.verdict?.disposition !== 'accept'
      || !record.report || !record.operation_receipt || record.operation_ack?.receipt_token !== record.operation_receipt.token) fail('unproven_mutation');
    const body = bodies(record).find(item => item.plan_id && item.document_id === documentId);
    if (!body || body.ok !== true || body.document_target?.id !== documentId || body.pass_execution?.state !== 'completed'
      || !Array.isArray(body.continuation_layers) || body.continuation_layers.length !== 1 || !Array.isArray(record.args.steps)) fail('receipt_missing');
    const owner = body.continuation_layers[0];
    if (!Number.isSafeInteger(owner.layer_id) || owner.layer_id <= 0 || !owner.layer_name || !owner.hypothesis_id) fail('owner_receipt');
    if (owner.decision === 'create-new') {
      const create = record.args.steps.find((step: Row) => step.id === owner.step_id && step.tool === 'photoshop_create_layer');
      if (!create || create.args?.name !== owner.layer_name || create.args?.manual_edit_group || create.args?.relative_to_layer_id
        || layers.has(owner.layer_id) || ownerLayers.has(owner.hypothesis_id)) fail('layer_creation_ambiguous');
      if (!body.steps?.some((step: Row) => step.id === create.id && step.ok === true && step.execution === 'completed')) fail('layer_creation_unproven');
      layers.set(owner.layer_id, { id: owner.layer_id, name: owner.layer_name, owner_id: owner.hypothesis_id });
      ownerLayers.set(owner.hypothesis_id, owner.layer_id);
    } else if (owner.decision !== 'continue-logical-layer' || ownerLayers.get(owner.hypothesis_id) !== owner.layer_id
      || layers.get(owner.layer_id)?.name !== owner.layer_name) fail('owner_conflict');
    for (const step of record.args.steps) {
      if (step.tool === 'photoshop_get_preview') continue;
      if (step.tool === 'photoshop_create_layer' && owner.decision === 'create-new' && step.id === owner.step_id) continue;
      if (step.tool !== 'photoshop_paint_regions' || step.args?.replace_contents || !Array.isArray(step.args?.regions)) fail('unsupported_layer_mutation');
      const mutation = body.mutation_results?.[step.id];
      const painted = mutation?.details?.painted_regions;
      const requested = step.args.regions;
      if (mutation?.ok !== true || mutation.document_target?.id !== documentId || !Array.isArray(painted)
        || mutation.details.region_count !== requested.length || painted.length !== requested.length) fail('region_receipt_incomplete');
      const ids = new Set<string>();
      for (let index = 0; index < requested.length; index++) {
        const region = requested[index];
        const id = typeof region.id === 'string' && region.id.trim() ? region.id.trim() : String(index);
        const layerId = region.layer_id === `$steps.${owner.step_id}.details.layerId` ? owner.layer_id : region.layer_id;
        if (ids.has(id) || layerId !== owner.layer_id || !painted.some((row: Row) => row.id === id && row.layer_id === owner.layer_id && row.layer_name === owner.layer_name)) fail('region_owner_mismatch');
        ids.add(id);
      }
    }
  }
  if (!layers.size || !Array.isArray(observation.layers) || observation.layers.length !== layers.size + 1) fail('layer_inventory_mismatch');
  const expected = [...layers.values()].reverse();
  for (let index = 0; index < expected.length; index++) {
    const actual = observation.layers[index];
    if (actual.id !== expected[index].id || actual.name !== expected[index].name || actual.parent !== null
      || actual.isBackground || actual.kind !== 'LayerKind.NORMAL' || !actual.bounds
      || !(actual.bounds.right > actual.bounds.left && actual.bounds.bottom > actual.bounds.top)) fail('layer_inventory_mismatch');
  }
  const background = observation.layers.at(-1);
  if (!background?.isBackground || background.parent !== null || background.kind !== 'LayerKind.NORMAL'
    || layers.has(background.id) || background.bounds?.left !== 0 || background.bounds?.top !== 0
    || background.bounds?.right !== live.width || background.bounds?.bottom !== live.height) fail('background_mismatch');
  return { source_document_id: documentId, document_id: live.id, frame_sha256: frame.preview.sha256,
    source_incarnation: expectedWitness.token, owner_layers: expected, unresolved_operation_ids: pending,
    native_history_available: false, evidence_mode: 'retained_raster_journal' };
}

/** Pure view of the saved project timeline in the proven new document. Original
 * journal records and native receipts are never rewritten. Old Undo history is
 * deliberately absent: only subsequent native operations can own undo steps. */
export function restoredProjectRecords(checkpoint: Row, documentId: number, incarnation: string, restoreId: string): Row[] {
  const last = Math.max(0, ...checkpoint.records.map((record: Row) => Number(record.sequence ?? 0)));
  const rebase = (value: any, key?: string): any => {
    if (Array.isArray(value)) return value.map(item => rebase(item));
    if (!value || typeof value !== 'object') {
      if (key === 'document_id' && value === checkpoint.document_id) return documentId;
      if (['document_incarnation', 'document_incarnation_id'].includes(key ?? '') && value === checkpoint.source_incarnation) return incarnation;
      return value;
    }
    const copy = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, rebase(child, name)]));
    if ((key === 'document_target' || key === 'document') && copy.id === checkpoint.document_id) copy.id = documentId;
    return copy;
  };
  return checkpoint.records.map((original: Row) => {
    const record = rebase(original);
    if (record.result?.content) record.result.content = record.result.content.map((item: Row) => {
      if (item.type !== 'text') return item;
      try { return { ...item, text: JSON.stringify(rebase(JSON.parse(item.text))) }; } catch { return item; }
    });
    return { ...record, sequence: Number(original.sequence ?? 0) - last - 1,
      checkpoint_origin: { save_operation_id: checkpoint.save_operation_id, restore_operation_id: restoreId,
        source_document_id: checkpoint.document_id, source_incarnation: checkpoint.source_incarnation,
        source_operation_id: original.id }, native_history_available: false };
  });
}
