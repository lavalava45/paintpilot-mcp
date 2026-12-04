import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import { EmbeddedGuardRuntime } from '../src/core/guard/runtime.js';
import { isVisual } from '../src/core/guard/session-store.js';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { createGuardTools } from '../src/tools/guard-tools.js';
import { UXP_BRIDGE_REVISION } from '../src/core/guard/protocol-version.js';
import { normalizeSceneOwnershipPlan } from '../src/core/scene-ownership-plan.js';
import { cycleEnvelope } from '../src/core/guard/cycle.js';
import { createJob, writeJobResult, writeJobCompleted, updateJob, writeJobStarted } from '../src/core/guard/async-job.js';
import { compileGuardCycle } from '../src/core/guard/cycle-compiler.js';
import { ExecutionLease } from '../src/core/execution-lease.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'component-recovery-')); roots.push(root);
  const registry = new ToolRegistry();
  const data = Buffer.alloc(16 * 16 * 4, 180); for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const bytes = jpeg.encode({ data, width: 16, height: 16 }, 80).data;
  const witness = { protocol: 'photoshop.uxp.document_instance_witness.v1', session_id: 'test-session', token: 'test-document' };
  const state = vi.fn(async () => ({ content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, document: { id: 42, width: 16, height: 16, instanceWitness: witness } }) }] }));
  const preview = vi.fn(async (args: Record<string, unknown>) => {
    const file = String(args.materialize_path); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, bytes);
    return { content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, preview: { document_id: 42, sha256: createHash('sha256').update(bytes).digest('hex'), materialized_path: file, canvas_width: 16, canvas_height: 16 } }) },
      { type: 'image' as const, mimeType: 'image/jpeg', data: bytes.toString('base64') }] };
  });
  registry.register('photoshop_get_state', { tool: { name: 'photoshop_get_state', inputSchema: { type: 'object' } }, handler: state });
  registry.register('photoshop_get_preview', { tool: { name: 'photoshop_get_preview', inputSchema: { type: 'object' } }, handler: preview });
  const runtime = new EmbeddedGuardRuntime(registry, { workspaceRoot: root, runtimeDirectory: path.join(root, 'controller'),
    previewBarrierDirectory: path.join(root, 'barriers'), executionLeaseFile: path.join(root, 'execution.lock'), processVideoTraceEnabled: false,
    uxpReadinessProbe: async () => ({ ready: true, revision_match: true, plugin_connected: true, active_document: { id: 42 }, bridge_revision: UXP_BRIDGE_REVISION } as any),
    uxpStateProbe: async () => ({ ok: true, data: { document: { id: 42, instanceWitness: witness } } }),
  });
  runtime.store.observeDocumentInstance(42, witness);
  return { runtime, registry, state, preview, bytes };
}
function uncertain(runtime: EmbeddedGuardRuntime) {
  runtime.store.write({ id: 'partial-leaves', tool: 'photoshop_paint_strokes', args: { document_id: 42, layer_id: 7 },
    summary: 'Interrupted stroke operation', purpose: 'Recovery regression', hash: 'original', sequence: 1,
    created_at: '2026-01-01T00:00:00.000Z', phase: 'uncertain', visual: true, failed: true, execution: 'uncertain', dispatched: true });
  runtime.store.setVisualBarrier(42, { planId: 'partial-leaves', operationId: 'partial-leaves', operationSequence: 1, requiresExternalPreview: true });
}
it.each(['state', 'preview'] as const)('retries failed internal %s evidence without creating closure debt', async which => {
  const f = fixture(); uncertain(f.runtime);
  const failed = { content: [{ type: 'text' as const, text: '{"ok":false,"message":"Temporary disconnect"}' }] };
  f[which].mockResolvedValueOnce(failed as any).mockResolvedValueOnce(failed as any);
  const barrier = f.runtime.store.visualBarrier(42);
  for (let i = 0; i < 2; i++) {
    await expect(f.runtime.captureRecoveryEvidence('partial-leaves')).rejects.toThrow(/Fresh photoshop_get_/);
    expect(f.runtime.store.visualBarrier(42)).toEqual(barrier);
    expect(f.runtime.store.read('partial-leaves').resolved).toBeUndefined();
    const reads = f.runtime.store.records().filter(r => r.recovery_evidence_for === 'partial-leaves');
    expect(reads.some(r => r.failed)).toBe(true);
    for (const r of reads) {
      expect(r.report).toBeTruthy();
      expect(r.operation_ack).toBeTruthy();
      expect(r.recovery_evidence_binding).toBeUndefined();
    }
  }
  const recovered = await f.runtime.captureRecoveryEvidence('partial-leaves');
  expect(recovered.body.ok).toBe(true);
  expect(f[which]).toHaveBeenCalledTimes(3);
  expect(f.runtime.store.visualBarrier(42)).toEqual(barrier);
  await f.runtime.reconcile({ id: 'partial-leaves', state_id: recovered.body.state_id,
    preview_id: recovered.body.preview_id, outcome: 'completed', reason: 'Fresh state and pixels establish completion in this controlled fixture.' });
  expect(f.runtime.store.read('partial-leaves').resolved.outcome).toBe('completed');
});
it.each(['state','preview'] as const)('failed %s response carrying a foreign preview remains retryable', async which => {
  const f = fixture(); uncertain(f.runtime);
  const original = f.runtime.store.read('partial-leaves');
  const barrier = f.runtime.store.visualBarrier(42);
  f[which].mockResolvedValueOnce({isError:true,content:[{type:'text',text:JSON.stringify({
    ok:false,message:'Native read failed',preview:{document_id:43,sha256:'bad',materialized_path:'foreign.jpg'},
  })}]} as any);
  await expect(f.runtime.captureRecoveryEvidence(original.id)).rejects.toThrow();
  const records=f.runtime.store.records().filter(r=>r.recovery_evidence_for===original.id);
  expect(records.some(r=>r.failed)).toBe(true);
  expect(records.every(r=>r.phase==='completed'&&r.report&&r.operation_ack)).toBe(true);
  expect(records.filter(r=>r.failed).every(r=>!r.preview&&!r.recovery_evidence_binding)).toBe(true);
  expect(f.runtime.store.read(original.id)).toEqual(original);
  expect(f.runtime.store.visualBarrier(42)).toEqual(barrier);
  expect((await f.runtime.captureRecoveryEvidence(original.id)).body.ok).toBe(true);
});
it.each(['capture','identity'] as const)('releases execution lease after a real controller collision in %s', async route=>{
  const f=fixture();uncertain(f.runtime);
  const controllerPath=path.join(f.runtime.runtimeDirectory,'controller.lock');
  const held=f.runtime.store.lock();
  const owner=readFileSync(controllerPath,'utf8');
  try {
    const call=route==='capture' ? f.runtime.captureRecoveryEvidence('partial-leaves')
      : f.runtime.resumeWithRecovery({document_id:42,same_document_confirmed:true});
    await expect(call).rejects.toThrow(/controller owns/);
    expect(readFileSync(controllerPath,'utf8')).toBe(owner);
    expect(existsSync(f.runtime.executionLeaseFile)).toBe(false);
    const independent=new ExecutionLease(f.runtime.executionLeaseFile).acquire('independent-test');
    independent();
    expect(f.state).not.toHaveBeenCalled();
  } finally {held();}
});
it.each(['capture','identity'] as const)('preserves a competing execution lease in %s', async route=>{
  const f=fixture();uncertain(f.runtime);
  const held=new ExecutionLease(f.runtime.executionLeaseFile).acquire('other-owner');
  const owner=readFileSync(f.runtime.executionLeaseFile,'utf8');
  try {
    await expect(route==='capture' ? f.runtime.captureRecoveryEvidence('partial-leaves')
      : f.runtime.resumeWithRecovery({document_id:42,same_document_confirmed:true})).rejects.toThrow(/execution busy/);
    expect(readFileSync(f.runtime.executionLeaseFile,'utf8')).toBe(owner);
    expect(existsSync(path.join(f.runtime.runtimeDirectory,'controller.lock'))).toBe(false);
    expect(f.state).not.toHaveBeenCalled();
  } finally {held();}
});
it.each(['capture','identity'] as const)('releases execution lease when controller release throws in %s', async route=>{
  const f=fixture();uncertain(f.runtime);
  const originalLock=f.runtime.store.lock.bind(f.runtime.store);
  vi.spyOn(f.runtime.store,'lock').mockImplementationOnce(()=>{
    const release=originalLock();
    return ()=>{release();throw Error('controller release failed');};
  });
  await expect(route==='capture' ? f.runtime.captureRecoveryEvidence('partial-leaves')
    : f.runtime.resumeWithRecovery({document_id:42,same_document_confirmed:true})).rejects.toThrow('controller release failed');
  expect(existsSync(f.runtime.executionLeaseFile)).toBe(false);
  const independent=new ExecutionLease(f.runtime.executionLeaseFile).acquire('independent-test');
  independent();
  originalLock()();
  expect(f.runtime.store.read('partial-leaves').resolved).toBeUndefined();
  expect(f.runtime.store.visualBarrier(42)?.operationId).toBe('partial-leaves');
});
it('allows fresh capture after a malformed preview targets a different document', async () => {
  const f=fixture(); uncertain(f.runtime);
  f.preview.mockResolvedValueOnce({content:[{type:'text',text:JSON.stringify({ok:true,preview:{document_id:43,sha256:'bad',materialized_path:'wrong.jpg'}})}]} as any);
  await expect(f.runtime.captureRecoveryEvidence('partial-leaves')).rejects.toThrow(/Fresh photoshop_get_preview failed/);
  expect(f.runtime.store.records().filter(r=>r.recovery_evidence_for==='partial-leaves').every(r=>r.phase==='completed'&&r.report&&r.operation_ack)).toBe(true);
  expect(f.runtime.store.visualBarrier(42)?.operationId).toBe('partial-leaves');
  expect((await f.runtime.captureRecoveryEvidence('partial-leaves')).body.ok).toBe(true);
});
it.each(['acquire', 'release'] as const)('project resume releases the real execution lease after controller %s fails', async kind => {
  const f = fixture();
  const file = path.join(path.dirname(f.runtime.runtimeDirectory), 'project.psd');
  writeFileSync(file, 'test project bytes');
  f.runtime.store.write({ id:'saved-project', sequence:1, created_at:'2026-01-01T00:00:00Z',
    tool:'photoshop_save_document', args:{document_id:41,path:file}, checkpoint:file, phase:'completed', failed:false });
  f.runtime.store.write({ id:'opened-project', sequence:2, created_at:'2026-01-01T00:00:01Z',
    tool:'photoshop_open_image', args:{filePath:file}, bootstrap_outcome:{document_id:42}, phase:'completed', failed:false });
  f.runtime.store.updatePaintingState(42, current=>({...current, document_instance:{...current.document_instance,bootstrap_operation_id:'opened-project'}}));
  const originalLock = f.runtime.store.lock.bind(f.runtime.store);
  const held = kind === 'acquire' ? originalLock() : undefined;
  if (kind === 'release') vi.spyOn(f.runtime.store,'lock').mockImplementationOnce(()=>{
    const release = originalLock();
    return ()=>{release(); throw Error('controller release failure');};
  });
  try {
    await expect(f.runtime.resumeWithRecovery({document_id:42,projection:'recovery'})).rejects.toThrow();
    const independent = new ExecutionLease(f.runtime.executionLeaseFile).acquire('independent-test');
    independent();
    if (held) expect(()=>originalLock()).toThrow();
  } finally { held?.(); }
});
it('collects and closes fresh state/image evidence through the public tool without clearing the original barrier or replaying', async () => {
  const f = fixture(); uncertain(f.runtime);
  const tool = createGuardTools(f.runtime).find(tool => tool.tool.name === 'photoshop_guard_reconcile')!;
  const result = await tool.handler({ id: 'partial-leaves', capture_evidence: true });
  const body = JSON.parse((result.content[0] as any).text);
  expect(result.isError, body.message).not.toBe(true);
  expect(body).toMatchObject({ ok: true, execution_classified: false, mutation_replayed: false, document_id: 42 });
  expect(result.content.some(row => row.type === 'image')).toBe(true);
  expect(createHash('sha256').update(readFileSync(body.materialized_path)).digest('hex')).toBe(body.sha256);
  expect(f.runtime.store.read('partial-leaves').resolved).toBeUndefined();
  expect(f.runtime.store.visualBarrier(42)).toMatchObject({ operationId: 'partial-leaves', requiresExternalPreview: true });
  expect(f.runtime.store.read(body.preview_id).recovery_evidence_binding).toMatchObject({
    operation_id: 'partial-leaves', state_id: body.state_id, preview_sha256: body.sha256,
    witness: expect.objectContaining({ token: 'test-document' }),
  });
  for (const id of [body.state_id, body.preview_id]) {
    expect(f.runtime.store.read(id)).toMatchObject({ phase: 'completed', failed: false });
    expect(f.runtime.store.read(id).report).toBeTruthy();
    expect(f.runtime.store.read(id).operation_ack).toBeTruthy();
  }
  const rejected = await tool.handler({ id: 'partial-leaves', capture_evidence: true, outcome: 'completed' });
  expect(rejected.isError).toBe(true);
  expect(f.state).toHaveBeenCalledTimes(1); expect(f.preview).toHaveBeenCalledTimes(1);
  const reconciled = await tool.handler({ id: 'partial-leaves', state_id: body.state_id, preview_id: body.preview_id,
    outcome: 'partial', reason: 'Fresh pixels show earlier leaf batches while later marks are absent.' });
  expect(reconciled.isError).not.toBe(true);
  expect(f.runtime.store.read('partial-leaves').execution).toBe('partial');
});
it('public recovery subset omits bulky art histories while preserving exact pending identity and commands', async () => {
  const f = fixture(); uncertain(f.runtime);
  f.runtime.store.updatePaintingState(42, current => ({ ...current, art_director: { tasks: Array(1000).fill({ description: 'x'.repeat(2000) }) } }));
  const tool = createGuardTools(f.runtime).find(tool => tool.tool.name === 'photoshop_guard_resume')!;
  const result = await tool.handler({ document_id: 42, projection: 'recovery' });
  const text = (result.content[0] as any).text; const body = JSON.parse(text);
  expect(body.uncertain).toContain('partial-leaves');
  expect(body.recovery.args).toEqual({ id: 'partial-leaves', capture_evidence: true });
  expect(body.document).not.toHaveProperty('art_director');
  expect(Buffer.byteLength(text)).toBeLessThan(8000);
});
it('uses the newest surviving additive ownership plan and restores the prior plan after its rollback', () => {
  const f = fixture();
  const unit = (id: string) => ({ semantic_id: id, owner_id: id, role: `Editable ${id}`, editability: 'independent' });
  const before = normalizeSceneOwnershipPlan({ plan_id: 'cabin', units: [unit('bed-frame')] });
  const after = normalizeSceneOwnershipPlan({ plan_id: 'cabin', units: [...before.units, unit('lamp')] });
  for (const [sequence, plan] of [[1, before], [2, after]] as const) f.runtime.store.write({ id: `plan-${sequence}`,
    tool: 'photoshop_paint_regions', args: { document_id: 42 }, sequence, created_at: '2026-01-01T00:00:00.000Z', phase: 'completed', scene_ownership_plan: plan });
  expect(f.runtime.store.sceneOwnershipPlan(42)?.units).toHaveLength(2);
  f.runtime.store.write({ ...f.runtime.store.read('plan-2'), rolled_back: true });
  expect(f.runtime.store.sceneOwnershipPlan(42)?.units).toHaveLength(1);
});
it('classifies copy export as nonvisual while retaining visual painting and mask work', () => {
  expect(isVisual('photoshop_export_as')).toBe(false);
  expect(isVisual('photoshop_save_document')).toBe(false);
  expect(isVisual('photoshop_paint_strokes')).toBe(true);
  expect(isVisual('photoshop_create_layer_mask')).toBe(true);
});
it('requires component declarations for a new committed nontrivial owner before dispatch', async () => {
  const f = fixture();
  f.runtime.store.updatePaintingState(42, current => ({ ...current, painting_profile: 'nontrivial_painting', commentary_mode: 'technical' }));
  for (const name of ['photoshop_create_layer', 'photoshop_paint_regions', 'photoshop_execute_visual_microplan']) {
    f.registry.register(name, { tool: { name, inputSchema: { type: 'object' } }, handler: async () => { throw new Error('Never dispatch'); } });
  }
  const compiled = await compileGuardCycle({ next_pass: { request_key: 'new-bed', document_id: 42, goal: 'Construct editable bed',
    stage: 'SHAPE', scale: 'global', logical_layer: { decision: 'create-new', hypothesis_id: 'bed' },
    layer_separation_check: { change_kind: 'new-object', substantial: true, rollback_value: 'high', independent_adjustment_expected: true },
    scene_ownership_plan: { plan_id: 'cabin', units: [{ semantic_id: 'bed', owner_id: 'bed', role: 'Bed mass', editability: 'independent' }] },
    actions: [{ id: 'layer', tool: 'photoshop_create_layer', args: { name: 'Bed' } },
      { id: 'paint', tool: 'photoshop_paint_regions', args: { regions: [{ layer_id: '$steps.layer.details.layerId' }] } }],
  } }, f.runtime.store, f.registry);
  expect(compiled.violations.some(row => row.code === 'scene_component_plan_required')).toBe(true);
  expect(f.runtime.store.records()).toEqual([]);
});

it('rejects raw painting and keep relabelling of the observed cafe scaffold without altering journals', () => {
  const f = fixture();
  const plan = normalizeSceneOwnershipPlan({ plan_id: 'cafe',
    units: [{ semantic_id: 'study', owner_id: 'cafe_underpainting', role: 'Composition study', editability: 'temporary' }],
    objects: [{ object_id: 'study', kind: 'single-part', subject_kind: 'single-component', component_semantic_ids: ['study'] }],
  });
  vi.spyOn(f.runtime.store, 'sceneOwnershipPlan').mockReturnValue(plan);
  vi.spyOn(f.runtime.store, 'semanticLayerOwners').mockReturnValue([{ hypothesis_id: 'cafe_underpainting', layer_id: 2, temporary: true }]);
  const before = f.runtime.store.records();
  const paint = { id: 'cafe-windows', tool: 'photoshop_paint_regions', args: { document_id: 42, regions: [{ layer_id: 2 }] }, summary: 'Windows', purpose: 'Add new windows', stage: 'GLOBAL_BLOCK_IN', scale: 'medium' };
  expect(f.runtime.store.collectPreflightErrors(paint).some(error => error.startsWith('scene_scaffold_frozen:'))).toBe(true);
  const relabelled = { ...plan, units: plan.units.map(row => ({ ...row, editability: 'independent' })) };
  expect(() => f.runtime.store.keepSemanticLayerOwner({ document_id: 42, request_key: 'keep-study', hypothesis_id: 'cafe_underpainting', layer_id: 2, scene_ownership_plan: relabelled })).toThrow(/scene_scaffold_frozen/);
  expect(f.runtime.store.records()).toEqual(before);
  expect(f.preview).not.toHaveBeenCalled();
});

it('refuses promoting a whole person as a single component without rewriting journals' , () => {
  const f = fixture();
  const plan = { plan_id: 'woman-plan', units: [{ semantic_id: 'woman-whole', owner_id: 'woman', role: 'Body hair and garment', editability: 'independent' }],
    objects: [{ object_id: 'woman', subject_kind: 'person', kind: 'single-part', component_semantic_ids: ['woman-whole'] }] };
  expect(() => f.runtime.store.keepSemanticLayerOwner({ document_id: 42, request_key: 'keep-woman',
    hypothesis_id: 'woman', layer_id: 7, scene_ownership_plan: plan })).toThrow(/scene_component_decomposition_required/);
  expect(f.runtime.store.records()).toEqual([]);
});

async function publicPoll(runtime:EmbeddedGuardRuntime,jobId:string) {
  const handler=createGuardTools(runtime).find(t=>t.tool.name==='photoshop_guard_job_poll')!.handler;
  const response=await handler({job_id:jobId});
  expect(response.isError).not.toBe(true);
  return JSON.parse(response.content[0].text);
}

it('reports a finished async process as uncertain when its operation needs reconciliation, keeping the actual partial failure visible', async () => {
  const f = fixture(); uncertain(f.runtime);
  const record = f.runtime.store.read('partial-leaves');
  f.runtime.store.write({ ...record, error: 'Logical cycle deadline exhausted before preview dispatch',
    result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'preview_required_before_next_mutation',
      failed_mutation_step: 'paint', mutation_results: { paint: { ok: false, code: 'uxp_bridge_unavailable', message: 'Batch 85/228 failed after 336/912 render strokes; earlier batches remain applied.' } } }) }] } });
  const envelope = cycleEnvelope(f.runtime.store, f.runtime.store.read('partial-leaves'));
  expect(envelope.execution_failure.mutation.message).toContain('336/912');
  expect(envelope.execution_failure.followup_error).toContain('deadline');
  expect(envelope.delivery_recovery.args).toEqual({ id: 'partial-leaves', capture_evidence: true });
  const job = createJob(f.runtime.runtimeDirectory, { next_operation: { id: 'partial-leaves', args: { document_id: 42 } } }, {});
  writeJobResult(job.dir, envelope); writeJobCompleted(job.dir, 0);
  expect(await publicPoll(f.runtime,job.meta.job_id)).toMatchObject({ ok: false, process_state: 'completed', state: 'uncertain',
    operation_state:'uncertain',execution:{operation_id:record.id,execution:'uncertain'},next: expect.stringContaining('never replay') });
  f.runtime.store.abandonClosedDocument(42, {
    document_instance_witness: { protocol: 'photoshop.uxp.document_instance_witness.v1', session_id: 'test-session', token: 'test-document' },
  });
  expect(await publicPoll(f.runtime,job.meta.job_id)).toMatchObject({
    ok: false, process_state: 'completed', state: 'completed',operation_state:'abandoned',
    result: { next_state: 'terminal_abandoned', required_operation_ack: null, required_user_report: null },
    next: expect.stringContaining('no reconciliation or replay'),
  });
});
it.each(['completed','partial'] as const)('polls the actual %s recovery rather than stale worker uncertainty', async outcome => {
  const f = fixture(); uncertain(f.runtime);
  const original = f.runtime.store.read('partial-leaves');
  f.runtime.store.write({...original,error:'interrupted native readback'});
  const old = cycleEnvelope(f.runtime.store, f.runtime.store.read(original.id));
  const job = createJob(f.runtime.runtimeDirectory, { next_operation: { id: original.id, args: {document_id:42} } }, {});
  updateJob(job.dir,{operation_id:original.id});
  writeJobStarted(job.dir,{operation_id:original.id});
  writeJobResult(job.dir,old); writeJobCompleted(job.dir,0);
  expect(f.runtime.pollJob(job.jobId)).toMatchObject({ok:false,process_state:'completed',state:'uncertain'});
  const evidence = await f.runtime.captureRecoveryEvidence(original.id);
  await f.runtime.reconcile({id:original.id,outcome,state_id:evidence.body.state_id,preview_id:evidence.body.preview_id,
    reason:'The fresh state and pixel evidence establish the recorded outcome.'});
  const poll = await publicPoll(f.runtime,job.jobId);
  expect(poll).toMatchObject({ok:outcome==='completed',process_state:'completed',state:'completed',operation_state:outcome,
    execution:{operation_id:original.id,execution:outcome,phase:'completed',failed:false},
    worker_outcome:{execution:{execution:'uncertain'},next_state:'awaiting_reconcile'},
    result:{next_state:'awaiting_visual_review'}});
  expect(String(poll.next)).not.toContain('capture_evidence');
  expect(String(poll.next)).toContain('previous_observation');
  expect(f.runtime.store.visualBarrier(42)?.operationId).toBe(original.id);
  // Already-reviewed work must not resurrect closure debt on a later poll.
  const record = f.runtime.store.read(original.id);
  f.runtime.store.write({...record,report:{did:'Reviewed recovery'},operation_ack:{},verdict:{disposition:'accept',target_resolved:'no'}});
  expect(f.runtime.pollJob(job.jobId)).toMatchObject({result:{next_state:'ready',required_operation_ack:null,required_user_report:null}});
  expect(String(f.runtime.pollJob(job.jobId).next)).not.toContain('previous_observation');
});
it('separates zero process exit from a terminal preflight rejection with no imaginary frame', async () => {
  const f=fixture();
  const id='rejected-before-dispatch';
  const job=createJob(f.runtime.runtimeDirectory,{next_operation:{id,args:{document_id:42}}},{});
  updateJob(job.dir,{operation_id:id});writeJobStarted(job.dir,{operation_id:id});
  const rejection={execution:{operation_id:id,phase:'completed',failed:true,execution:'not-executed'},
    preflight_rejection:{errors:['brush_profile_evidence_stale']},next_state:'terminal_not_executed',
    next_required_action:'Rebuild brush preflight from current verified probes.'};
  writeJobResult(job.dir,rejection);writeJobCompleted(job.dir,0);
  const poll=await publicPoll(f.runtime,job.jobId);
  expect(poll).toMatchObject({ok:false,process_state:'completed',state:'failed',operation_state:'not-executed',execution:rejection.execution,result:rejection,
    next:rejection.next_required_action});
  expect(String(poll.next)).not.toContain('previous_observation');
  expect(f.runtime.store.read(id)).toBeUndefined();
});
it('refuses to adopt another journal operation on mismatched job identity', async () => {
  const f=fixture();uncertain(f.runtime);
  const job=createJob(f.runtime.runtimeDirectory,{next_operation:{id:'expected',args:{document_id:42}}},{});
  updateJob(job.dir,{operation_id:'expected'});writeJobStarted(job.dir,{operation_id:'expected'});
  writeJobResult(job.dir,cycleEnvelope(f.runtime.store,f.runtime.store.read('partial-leaves')));writeJobCompleted(job.dir,0);
  const poll=await publicPoll(f.runtime,job.jobId);
  expect(poll).toMatchObject({ok:false,process_state:'completed',state:'uncertain',operation_identity_error:'job_operation_id_mismatch'});
  expect(poll.result).toBeUndefined();
  expect(poll.execution).toBeUndefined();
  expect(String(poll.next)).toContain('do not adopt');
});
it('retains normal completed job result and its nonvisual closure instruction', async () => {
  const f=fixture();
  const id='normal-read';
  const job=createJob(f.runtime.runtimeDirectory,{next_operation:{id,args:{document_id:42}}},{});
  const record=f.runtime.store.begin({id,tool:'photoshop_get_state',args:{document_id:42},summary:'Read state',purpose:'Verify state'}).record;
  f.runtime.store.markDispatched(record);
  f.runtime.store.complete(record,{content:[{type:'text',text:'{"ok":true}'}]});
  const result=cycleEnvelope(f.runtime.store,f.runtime.store.read(id));
  writeJobResult(job.dir,result);writeJobCompleted(job.dir,0);
  const poll=await publicPoll(f.runtime,job.jobId);
  expect(poll).toMatchObject({ok:true,state:'completed',process_state:'completed',operation_state:'completed',
    execution:JSON.parse(JSON.stringify(result.execution)),result:{execution:JSON.parse(JSON.stringify(result.execution)),next_state:result.next_state,next_required_action:result.next_required_action}});
  expect(String(poll.next)).toContain('without previous_observation');
});
it('does not let an old successful worker result override current unresolved execution',async()=>{
  const f=fixture();uncertain(f.runtime);
  const id='partial-leaves';
  const job=createJob(f.runtime.runtimeDirectory,{next_operation:{id,args:{document_id:42}}},{});
  updateJob(job.dir,{operation_id:id});writeJobStarted(job.dir,{operation_id:id});
  writeJobResult(job.dir,{execution:{operation_id:id,phase:'completed',failed:false,execution:'completed'},
    next_state:'awaiting_visual_review',next_required_action:'Inspect the delivered frame.'});
  writeJobCompleted(job.dir,0);
  const tool=createGuardTools(f.runtime).find(t=>t.tool.name==='photoshop_guard_job_poll')!;
  const poll=JSON.parse((await tool.handler({job_id:job.jobId})).content[0].text);
  expect(poll).toMatchObject({ok:false,process_state:'completed',state:'uncertain',operation_state:'uncertain',
    execution:{operation_id:id,phase:'uncertain',execution:'uncertain'},
    worker_outcome:{execution:{execution:'completed'}}});
  expect(poll.next).toContain('capture_evidence');
  expect(f.runtime.store.visualBarrier(42)?.operationId).toBe(id);
});
it('refuses recovery evidence from a different active document without invoking preview or classifying the original', async () => {
  const f = fixture(); uncertain(f.runtime);
  f.state.mockResolvedValueOnce({ content: [{ type: 'text', text: JSON.stringify({ document: { id: 43 } }) }] });
  await expect(f.runtime.captureRecoveryEvidence('partial-leaves')).rejects.toThrow(/different\/no document/);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.runtime.store.read('partial-leaves').resolved).toBeUndefined();
});

it('rejects recovery when the same numeric ID changes incarnation during preview capture', async () => {
  const f = fixture(); uncertain(f.runtime);
  vi.spyOn(f.runtime as any, 'uxpStateProbe').mockResolvedValue({
    ok: true, data: { document: { id: 42, instanceWitness: {
      protocol: 'photoshop.uxp.document_instance_witness.v1', session_id: 'test-session', token: 'replacement',
    } } },
  });
  await expect(f.runtime.captureRecoveryEvidence('partial-leaves')).rejects.toThrow(/stale_document_instance/);
  expect(f.preview).toHaveBeenCalledTimes(1);
  expect(f.runtime.store.read('partial-leaves').resolved).toBeUndefined();
  expect(f.runtime.store.visualBarrier(42)).toMatchObject({ operationId: 'partial-leaves', requiresExternalPreview: true });
  expect(f.runtime.store.records().filter(row => row.tool === 'photoshop_get_preview').every(row => !row.recovery_evidence_binding)).toBe(true);
});
