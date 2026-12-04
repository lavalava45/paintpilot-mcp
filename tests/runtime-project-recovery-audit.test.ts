import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import { EmbeddedGuardRuntime } from '../src/core/guard/runtime.js';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { createGuardTools } from '../src/tools/guard-tools.js';
import { UXP_BRIDGE_REVISION } from '../src/core/guard/protocol-version.js';
import { normalizeSceneOwnershipPlan } from '../src/core/scene-ownership-plan.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root,{recursive:true,force:true})); });
const witness = (id:number) => ({protocol:'photoshop.uxp.document_instance_witness.v1',session_id:'runtime-audit-host',token:'document-'+id});
const textResult = (body:unknown) => ({content:[{type:'text' as const,text:JSON.stringify(body)}]});
const bytesFor = (value:number) => jpeg.encode({width:16,height:16,data:Buffer.alloc(16*16*4,value)},90).data;
const sha = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');

function fixture(profile='simple_graphic') {
  const root=mkdtempSync(path.join(tmpdir(),'runtime-project-audit-')); roots.push(root);
  const registry=new ToolRegistry();
  let active=42;
  let originalOpen=true;
  let cachedActive: number | undefined;
  let pixels=bytesFor(180);
  const layers=[{id:2,name:'Sky',kind:'LayerKind.NORMAL',isBackground:false,bounds:{left:0,top:0,right:16,bottom:16}}];
  const definition=(name:string,handler:any,properties:any={})=>registry.register(name,{
    tool:{name,inputSchema:{type:'object',properties}},handler});
  definition('photoshop_list_documents',async()=>{
    const documents=[...(originalOpen?[{id:42}]:[]),...(active===43?[{id:43}]:[])];
    return textResult({ok:true,documents,count:documents.length,active_document_id:active||null});
  });
  definition('photoshop_get_layers',async()=>textResult({ok:true,document_target:{id:active},details:{layers}}),{document_id:{type:'number'}});
  definition('photoshop_get_preview',async(args:any)=>{
    const file=String(args.materialize_path);mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,pixels);
    return textResult({ok:true,preview:{document_id:active,sha256:sha(pixels),materialized_path:file,width:16,height:16,canvas_width:16,canvas_height:16,mime_type:'image/jpeg'}});
  },{document_id:{type:'number'},materialize_path:{type:'string'},include_image:{type:'boolean'},max_dimension_px:{type:'number'},quality:{type:'number'}});
  const save=vi.fn(async(args:any)=>{writeFileSync(String(args.path),'simulated native PSD bytes');return textResult({ok:true,summary:'PSD saved'});});
  definition('photoshop_save_document',save,{document_id:{type:'number'},path:{type:'string'},format:{type:'string'}});
  const open=vi.fn(async()=>{active=43;return textResult({ok:true,details:{document:{id:43,instanceWitness:witness(43)}}});});
  definition('photoshop_open_image',open,{filePath:{type:'string'}});
  const mutation=vi.fn(async()=>textResult({ok:true,document_target:{id:active}}));
  definition('photoshop_set_layer_opacity',mutation,{document_id:{type:'number'},opacity:{type:'number'},layer_id:{type:'number'}});
  const runtime=new EmbeddedGuardRuntime(registry,{
    workspaceRoot:root,runtimeDirectory:path.join(root,'controller'),previewBarrierDirectory:path.join(root,'barriers'),
    executionLeaseFile:path.join(root,'execution.lock'),processVideoTraceEnabled:false,
    uxpReadinessProbe:async()=>({ready:true,revision_match:true,plugin_connected:true,document_count:active===43?2:1,
      active_document:active?{id:cachedActive??active}:null,bridge_revision:UXP_BRIDGE_REVISION,expected_bridge_revision:UXP_BRIDGE_REVISION} as any),
    uxpStateProbe:async()=>({ok:true,data:{document:{id:active,instanceWitness:witness(active),width:16,height:16},activeLayer:{id:2,name:'Sky'}}}),
  });
  runtime.store.observeDocumentInstance(42,witness(42));
  runtime.artRun({document_id:42,process_dir:'processes/runtime-checkpoint-process/run-01',painting_profile:profile,original_brief:'Editable flat sky chart'});
  const frame=path.join(root,'frame.jpg');writeFileSync(frame,pixels);
  const preview={ok:true,sha256:sha(pixels),width:16,height:16,canvas_width:16,canvas_height:16,materialized_path:frame,document_id:42,mime_type:'image/jpeg'};
  const owner={hypothesis_id:'sky',hypothesis:'Independent flat field',layer_id:2,layer_name:'Sky',physical_layer_ids:[2],
    physical_role:'atmosphere',opacity_role:'effect-only',component_space:'canvas',rollback_value:'moderate',decision:'create-new',temporary:false};
  const plan=normalizeSceneOwnershipPlan({plan_id:'sky-chart',units:[{semantic_id:'sky-unit',owner_id:'sky',role:'Flat sky',editability:'continuous-field',edit_axes:['color','rollback']}],
    objects:[{object_id:'sky-field',subject_kind:'continuous-field',kind:'single-part',component_semantic_ids:['sky-unit']}]});
  for(let sequence=1;sequence<=8;sequence++)runtime.store.write({
    id:'paint-'+sequence,sequence,created_at:new Date(Date.now()+sequence).toISOString(),completed_at:new Date(Date.now()+sequence).toISOString(),
    tool:'photoshop_execute_visual_microplan',args:{document_id:42,risk:'low',logical_layer:owner},scene_ownership_plan:plan,
    phase:'completed',dispatched:true,failed:false,visual:true,preview,verdict:{verdict:'improvement',disposition:'accept',target_resolved:'yes'},
    report:{did:'Painted the field'},operation_ack:{},result:textResult({ok:true,document_target:{id:42},continuation_layers:[owner]}),
  });
  runtime.store.updatePaintingState(42,current=>({...current,current_stage:'GLOBAL_BLOCK_IN',
    current_frame:{operation_id:'paint-8',sha256:preview.sha256,accepted:true}}));
  const auto=()=> (runtime as any).ensureAutomaticCheckpointBeforeVisualMutation({id:'next-paint',tool:'photoshop_set_layer_opacity',args:{document_id:42,opacity:50}});
  const reopen=async(file:string)=>runtime.cycle({next_pass:{request_key:'open-project',goal:'Reopen the verified saved project',actions:[{tool:'photoshop_open_image',args:{filePath:file}}]}});
  const nextVisual=()=>runtime.cycle({next_pass:{request_key:'next-paint',document_id:42,
    goal:'Refine sky opacity on the existing layer',stage:'FORM',region:'whole-canvas',scale:'global',
    logical_layer:{...owner,decision:'continue-logical-layer'},
    actions:[{tool:'photoshop_set_layer_opacity',args:{layer_id:2,opacity:50}}]}});
  const closeOriginal=async()=>{
    originalOpen=false;active=0;
    return runtime.handleUxpBridgeEvent({event:'document_closed',document_id:42,controlled:false,document_instance_witness:witness(42)});
  };
  return {root,runtime,registry,save,open,auto,reopen,preview,mutation,nextVisual,closeOriginal,changePixels:()=>{pixels=bytesFor(120);},activate:(id:number)=>{active=id;},cachedActive:(id:number)=>{cachedActive=id;}};
}

describe('runtime automatic checkpoint to restored owners (simulated native receipts)',()=>{
  it.each(['simple_graphic','nontrivial_painting'])('dispatches the due automatic save from a public visual cycle and restores its owners in %s',async profile=>{
    const f=fixture(profile);
    expect(f.runtime.store.checkpointState(42).due).toBe(true);
    const result=await f.nextVisual();
    expect(result.preflight_rejection,JSON.stringify(result.preflight_rejection)).toBeUndefined();
    expect(result.automatic_checkpoint,JSON.stringify(result)).toMatchObject({verified:true,project_recovery_ready:true});
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.mutation).toHaveBeenCalledTimes(1);
    expect(f.save.mock.invocationCallOrder[0]).toBeLessThan(f.mutation.mock.invocationCallOrder[0]);
    const receipt=result.automatic_checkpoint as any;
    const manifest=f.runtime.store.loadProjectCheckpoint(f.runtime.store.read(receipt.operation_id).project_checkpoint);
    expect(manifest.preview.sha256).toBe(f.preview.sha256);
    expect(manifest.owners).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
    expect(f.runtime.store.checkpointState(42).due).toBe(false);
    expect(await f.closeOriginal()).toMatchObject({abandoned:true});
    const reopened=await f.reopen(receipt.path);
    expect(reopened.project_recovery,JSON.stringify(reopened.preflight_rejection)).toMatchObject({status:'verified',source_document_id:42});
    expect(f.runtime.store.semanticLayerOwners(43)).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
    expect(f.runtime.store.read('open-project').native_history_available).toBe(false);
    expect(f.runtime.store.visualBarrier(43)?.operationId).toBe('open-project');
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it.each(['error','no-file','empty-file'] as const)('blocks visual dispatch on automatic PSD save %s',async kind=>{
    const f=fixture();
    f.save.mockImplementationOnce(async args=>{
      if(kind==='error')return textResult({ok:false,message:'Native save failed'});
      if(kind==='empty-file')writeFileSync(String(args.path),'');
      return textResult({ok:true,summary:'Unverified save'});
    });
    await expect(f.nextVisual()).rejects.toThrow(/automatic_checkpoint_failed/);
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.mutation).not.toHaveBeenCalled();
    const record=f.runtime.store.records().find(r=>r.id.startsWith('auto-checkpoint-'));
    expect(record).toMatchObject({phase:'uncertain',failed:true});
    expect(record.checkpoint).toBeUndefined();
    expect(record.project_checkpoint).toBeUndefined();
    expect(f.runtime.store.checkpointState(42).due).toBe(true);
  });
  it.each(['simple_graphic','nontrivial_painting'])('creates the actual manifest and reopens the automatic PSD in %s',async profile=>{
    const f=fixture(profile);
    expect(f.runtime.store.checkpointState(42).due).toBe(true);
    expect(f.runtime.store.semanticLayerOwners(42)).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
    const receipt=await f.auto();
    expect(receipt).toMatchObject({verified:true,project_recovery_ready:true,project_checkpoint:{save_operation_id:receipt.operation_id}});
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(existsSync(receipt.path)).toBe(true);
    const reference=f.runtime.store.read(receipt.operation_id).project_checkpoint;
    const manifest=f.runtime.store.loadProjectCheckpoint(reference);
    expect(manifest.owners).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
    expect(manifest.preview.sha256).toBe(f.preview.sha256);
    const result=await f.reopen(receipt.path);
    expect(result.preflight_rejection,JSON.stringify(result.preflight_rejection)).toBeUndefined();
    expect(result.project_recovery).toMatchObject({status:'verified',source_document_id:42});
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.runtime.store.semanticLayerOwners(43)).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
    expect(f.runtime.store.read('open-project').native_history_available).toBe(false);
    expect(f.runtime.store.visualBarrier(43)?.operationId).toBe('open-project');
  });
  it('keeps ordinary save/open on the same verified manifest route',async()=>{
    const f=fixture();
    const file=path.join(f.root,'processes','runtime-checkpoint-process','run-01','manual.psd');
    const saved=await f.runtime.cycle({next_pass:{request_key:'manual-save',document_id:42,goal:'Save layered project',
      actions:[{tool:'photoshop_save_document',args:{document_id:42,path:file,format:'PSD'}}]}});
    expect(saved.project_checkpoint,JSON.stringify(saved)).toBeTruthy();
    await f.runtime.cycle({previous_operation_id:'manual-save'});
    const opened=await f.reopen(file);
    expect(opened.project_recovery).toMatchObject({status:'verified',source_document_id:42});
    expect(f.runtime.store.semanticLayerOwners(43)).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
  });
  it('recovers an interrupted state commit without opening the PSD twice',async()=>{
    const f=fixture(); const receipt=await f.auto();
    const original=f.runtime.store.updatePaintingState.bind(f.runtime.store);
    let injected=false;
    const spy=vi.spyOn(f.runtime.store,'updatePaintingState').mockImplementation((id,fn)=>{
      if(id===43 && !injected && f.runtime.store.read('open-project')?.project_recovery?.status==='verified'){
        injected=true; throw Error('injected restore state commit failure');
      }
      return original(id,fn);
    });
    const opened=await f.reopen(receipt.path);
    expect(injected).toBe(true);
    expect(opened.project_recovery).toMatchObject({status:'blocked'});
    spy.mockRestore();
    await f.runtime.resumeWithRecovery({document_id:43});
    expect(f.runtime.store.read('open-project').project_recovery.status).toBe('verified');
    expect(f.runtime.store.semanticLayerOwners(43)).toContainEqual(expect.objectContaining({hypothesis_id:'sky',layer_id:2}));
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it('retries a blocked checkpoint restore after the frame was committed but the final barrier write failed',async()=>{
    const f=fixture();const receipt=await f.auto();
    const original=f.runtime.store.setVisualBarrier.bind(f.runtime.store);
    let injected=false;
    const spy=vi.spyOn(f.runtime.store,'setVisualBarrier').mockImplementation((id,value)=>{
      if(id===43&&!injected&&f.runtime.store.artRunState(43)?.current_frame?.operation_id==='open-project'){
        injected=true;throw Error('injected final barrier commit failure');
      }
      return original(id,value);
    });
    const opened=await f.reopen(receipt.path);
    expect(injected).toBe(true);
    expect(opened.project_recovery).toMatchObject({status:'blocked'});
    expect(f.runtime.store.artRunState(43).current_frame.operation_id).toBe('open-project');
    spy.mockRestore();
    await f.runtime.resumeWithRecovery({document_id:43});
    expect(f.runtime.store.read('open-project').project_recovery.status).toBe('verified');
    expect(f.runtime.store.artRunState(43).project_recovery?.status).not.toBe('blocked');
    expect(f.runtime.store.visualBarrier(43)?.operationId).toBe('open-project');
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it.each(['missing','corrupt','pixels','commit'] as const)('does not adopt owners after %s evidence fails',async kind=>{
    const f=fixture();
    if(kind==='commit')vi.spyOn(f.runtime.store,'writeProjectCheckpoint').mockImplementationOnce(()=>{throw Error('simulated manifest commit failure');});
    const receipt=await f.auto();
    expect(receipt.verified).toBe(true);
    if(kind==='commit'){
      expect(receipt).toMatchObject({project_recovery_ready:false,project_checkpoint_error:expect.stringContaining('simulated manifest commit failure')});
      expect(f.runtime.store.read(receipt.operation_id).project_checkpoint).toBeUndefined();
    }else{
      expect(receipt.project_recovery_ready).toBe(true);
      const manifest=path.join(f.runtime.runtimeDirectory,'project-checkpoints',receipt.operation_id+'.json');
      if(kind==='missing')rmSync(manifest);
      if(kind==='corrupt')writeFileSync(manifest,'corrupted manifest');
      if(kind==='pixels')f.changePixels();
    }
    const opened=await f.reopen(receipt.path);
    expect(opened.project_recovery).toMatchObject({status:'blocked'});
    expect(f.runtime.store.semanticLayerOwners(43)).toEqual([]);
    expect(f.runtime.store.artRunState(43).project_recovery.status).toBe('blocked');
    expect(existsSync(receipt.path)).toBe(true);
  });
});

it('scopes all status readiness to the requested inactive document, not the active tab',async()=>{
  const f=fixture('simple_graphic');
  f.activate(43);
  f.runtime.store.observeDocumentInstance(43,witness(43));
  f.runtime.artRun({document_id:43,process_dir:'processes/active-other-process/run-01',painting_profile:'nontrivial_painting'});
  const status:any=await f.runtime.statusWithCapabilitySnapshots(42);
  expect(status.paint_readiness).toMatchObject({document_id:42,active_document_id:43,document:'mismatch',
    painting_profile:'simple_graphic',art_run:'ready',brush_preflight:'not_required',
    can_submit_visual_pass:false,can_submit_brush_independent_visual_pass:false,can_submit_brush_dependent_visual_pass:false,
    next_required_action:expect.stringContaining('restore the pinned document')});
  expect(status.capability_snapshots['42']).toMatchObject({painting_profile:'simple_graphic',pinned_targets:{
    document_id:42,active_document_id:43,document_matches:false,active_layer_id:null,active_layer_name:null,layer_target_status:'unavailable'}});
  expect(Object.keys(status.documents)).toEqual(['42']);
  expect(status.capability_snapshots['42'].supported_semantic_methods).toEqual([]);
  expect(status.capability_snapshots['42'].preparation_facts).toMatchObject({art_run_bound:true,active_document_matches:false});
  const handler=createGuardTools(f.runtime).find(t=>t.tool.name==='photoshop_guard_status')!.handler;
  const scoped=JSON.parse((await handler({document_id:42})).content[0].text);
  expect(scoped).toMatchObject({document_id:42,mutation_allowed:false,paint_readiness:{document_id:42,active_document_id:43,document:'mismatch'}});
  const candidate={request_key:'paint-inactive',document_id:42,goal:'Modify sky opacity',actions:[{tool:'photoshop_set_layer_opacity',args:{opacity:50}}]};
  for(const args of [{document_id:42,next_pass:candidate},{next_pass:candidate}]){
    const row=JSON.parse((await handler(args)).content[0].text);
    expect(row).toMatchObject({document_id:42,mutation_allowed:false,paint_readiness:{document_id:42,active_document_id:43,
      painting_profile:'simple_graphic',can_submit_visual_pass:false,can_submit_brush_independent_visual_pass:false,
      can_submit_brush_dependent_visual_pass:false}});
  }
  const global:any=await f.runtime.statusWithCapabilitySnapshots();
  expect(global.paint_readiness).toMatchObject({document_id:43,active_document_id:43,painting_profile:'nontrivial_painting'});
  const publicGlobal=JSON.parse((await handler({})).content[0].text);
  expect(publicGlobal.paint_readiness).toMatchObject({document_id:43,active_document_id:43,painting_profile:'nontrivial_painting'});
});
it('does not project cached active-tab readiness as current when a fresh state names a different tab',async()=>{
  const f=fixture();f.activate(43);f.cachedActive(42);
  f.runtime.store.observeDocumentInstance(43,witness(43));
  f.runtime.artRun({document_id:43,process_dir:'processes/active-other-process/run-01',painting_profile:'nontrivial_painting'});
  const status:any=await f.runtime.statusWithCapabilitySnapshots(42);
  expect(status.paint_readiness).toMatchObject({document_id:42,active_document_id:43,document:'mismatch',
    can_submit_visual_pass:false,can_submit_brush_independent_visual_pass:false,can_submit_brush_dependent_visual_pass:false});
  const handler=createGuardTools(f.runtime).find(t=>t.tool.name==='photoshop_guard_status')!.handler;
  const row=JSON.parse((await handler({document_id:42})).content[0].text);
  expect(row).toMatchObject({document_id:42,mutation_allowed:false,paint_readiness:{document_id:42,active_document_id:43,document:'mismatch'}});
});
