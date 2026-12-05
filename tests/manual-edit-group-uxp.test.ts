import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../uxp-plugin/main.js', import.meta.url), 'utf8').replace(/\npollLoop\(\);\s*$/, '\n');
type Row = { id:number; name:string; kind:string; parent_id:number|null; x:number; mask:boolean; pixels:string; clipping?:boolean };
function fixture() {
  let rows: Row[] = [
    {id:7,name:'Eyes',kind:'normal',parent_id:null,x:0,mask:true,pixels:'eyes'},
    {id:8,name:'Muzzle or wall',kind:'normal',parent_id:null,x:0,mask:false,pixels:'continuous base'},
  ];
  let active = 7, nextId=20, suspended:Row[]|null=null, corrupt=false, commitFails=false, hole=false;
  const clone = () => structuredClone(rows);
  let history:Row[][] = [clone()];
  const resumeCalls:boolean[] = [];
  const push = () => { if (!suspended) history.push(clone()); };
  const children = (id:number|null) => rows.filter(row=>row.parent_id===id).map(row=>wrap(row.id));
  const wrap = (id:number):any => {
    const get = () => rows.find(row=>row.id===id)!;
    return { id, get name(){return get().name;},get kind(){return get().kind;},get parent(){return get().parent_id===null?null:wrap(get().parent_id!);},
      get layers(){return children(id);},get isClippingMask(){return get().clipping??false;},visible:true,opacity:100,blendMode:get().kind==='group'?'passThrough':'normal',allLocked:false,isBackgroundLayer:false,
      boundsNoEffects:{left:0,top:0,right:100,bottom:100},
      async move(target:any,placement:string) {const moving=get();rows=rows.filter(row=>row.id!==id);moving.parent_id=rows.find(row=>row.id===target.id)!.parent_id;
        rows.splice(rows.findIndex(row=>row.id===target.id)+(placement==='after'?1:0),0,moving);push();},
    };
  };
  const doc:any = {id:42,width:100,height:100,get layers(){return children(null);},get activeLayers(){return [wrap(active)];},
    async createLayer(_kind:string,options:any) {
      const id=++nextId;rows.unshift({id,name:options.name,kind:'normal',parent_id:null,x:0,mask:false,pixels:''});active=id;push();return wrap(id);
    },
    async createLayerGroup(options:any){
      const ids=options.fromLayers.map((layer:any)=>layer.id);
      const first=rows.findIndex(row=>ids.includes(row.id));
      const parent_id=rows[first].parent_id;
      const groupId=++nextId;
      rows.splice(first,0,{id:groupId,name:options.name,kind:'group',parent_id,x:0,mask:false,pixels:''});
      for(const row of rows) if(ids.includes(row.id))row.parent_id=groupId;
      if(corrupt) rows.find(row=>row.id===7)!.parent_id=groupId;
      push();return wrap(groupId);
    }
  };
  const action = {batchPlay:async(items:any[])=>items.map(item=>{
    const target=item._target?.[0];
    if(target?._ref==='historyState'){
      if(item._obj==='select'){history.pop();rows=structuredClone(history.at(-1)!);active=7;return {};}
      return {itemIndex:history.length,count:history.length};
    }
    if(item._obj==='select'){active=target._id;return {};}
    return {hasUserMask:rows.find(row=>row.id===target?._id)?.mask??false,hasVectorMask:false,fillOpacity:{_value:100}};
  })};
  const hostControl={
    suspendHistory:async()=>{if(suspended)throw Error('nested history');suspended=clone();return 1;},
    resumeHistory:async(_id:number,commit:boolean)=>{resumeCalls.push(commit);if(!suspended)throw Error('no suspension');if(commit){history.push(clone());suspended=null;if(commitFails)throw Error('ambiguous commit');}else{rows=suspended;suspended=null;}}
  };
  const api=runInNewContext(source+`
    prepareLayerMutation=async()=>({doc:fixture.doc,originalActiveLayerId:fixture.active()});
    readSessionDescriptors=async()=>({});
    normalizeSessionState=()=>({document_id:42});
    ({createLayerMutation,editLayerTopology,captureManualEditTopology,undoMutation});
  `,{fixture:{doc,active:()=>active},require:(name:string)=>name==='uxp'?{entrypoints:{setup(){}},storage:{}}:name==='photoshop'?{
      app:{activeDocument:doc,documents:[doc]},action,constants:{LayerKind:{NORMAL:'normal',GROUP:'group'},BlendMode:{PASSTHROUGH:'passThrough'},ElementPlacement:{PLACEBEFORE:'before',PLACEAFTER:'after'}},
      core:{executeAsModal:async(callback:any)=>callback({hostControl,isCancelled:false})},
      imaging:{getPixels:async({sourceBounds:b}:any)=>{const width=b.right-b.left,height=b.bottom-b.top;return {level:0,sourceBounds:b,imageData:{components:4,componentSize:8,width,height,getData:async()=>{const pixels=new Uint8Array(width*height*4).fill(255);if(hole)pixels[3]=0;return pixels;},dispose(){}}};}},
    }:{}});
  return {api,doc,rows:clone,resumeCalls,paint:(id:number,pixels:string)=>{rows.find(row=>row.id===id)!.pixels=pixels;push();},
    // Simulate the user's native group move; the production code under test
    // creates the group and issues the real Undo descriptor, not the DOM mock.
    moveGroup:(id:number,dx:number)=>{for(const row of rows)if(row.id===id||row.parent_id===id)row.x+=dx;push();},
    setCorrupt:()=>{corrupt=true;},setCommitFails:()=>{commitFails=true;},setHole:()=>{hole=true;},
  };
}

describe('Native grouping contract with simulated Photoshop DOM and History',()=>{
  it.each([{group:'Нос',accent:'Блик носа'},{group:'Вывеска',accent:'Надпись'}])('creates $group only on second owner, preserves neighbours, independent content and Undo',async names=>{
    const f=fixture();
    const first=await f.api.createLayerMutation({document_id:42,name:names.group,above_layer_id:8});
    expect(f.rows().filter(row=>row.kind==='group')).toHaveLength(0);
    f.paint(first.layerId,'object pixels');
    const before=f.rows();
    const second=await f.api.createLayerMutation({document_id:42,name:names.accent,above_layer_id:first.layerId,
      manual_edit_group:{name:names.group,member_layer_ids:[first.layerId],protected_layer_ids:[7,8]}});
    expect(second).toMatchObject({manual_edit_group_verified:true,group_name:names.group,history_steps:1,member_layer_ids:[second.layerId,first.layerId]});
    expect(f.resumeCalls).toEqual([true]);
    expect(f.rows().filter(row=>row.kind==='group')).toHaveLength(1);
    expect(f.rows().filter(row=>[7,8].includes(row.id))).toEqual(before.filter(row=>[7,8].includes(row.id)));
    f.paint(second.layerId,'accent pixels');
    const painted=f.rows();
    f.moveGroup(second.group_id,10);
    expect(f.rows().filter(row=>[first.layerId,second.layerId].includes(row.id)).map(row=>row.x)).toEqual([10,10]);
    expect(f.rows().filter(row=>[7,8].includes(row.id))).toEqual(before.filter(row=>[7,8].includes(row.id)));
    await f.api.undoMutation({document_id:42,steps:1});
    expect(f.rows()).toEqual(painted);
    f.paint(second.layerId,'replacement accent');
    expect(f.rows().find(row=>row.id===first.layerId)?.pixels).toBe('object pixels');
    await f.api.undoMutation({document_id:42,steps:1});
    expect(f.rows()).toEqual(painted);
    const bounds={left:10,top:10,right:20,bottom:20};
    const evidence=await f.api.captureManualEditTopology(42,[{semantic_id:'object',layer_id:8,bounds},{semantic_id:'accent',layer_id:first.layerId,bounds}],{});
    expect(evidence).toMatchObject({status:'observed',document_id:42,underlay_checks:[{status:'covered',opaque_pixels:100},{status:'covered',opaque_pixels:100}]});
    f.setHole();
    expect((await f.api.captureManualEditTopology(42,[{semantic_id:'object',layer_id:8,bounds}],{})).underlay_checks[0]).toMatchObject({status:'holes',opaque_pixels:99});
    await f.api.undoMutation({document_id:42,steps:2});
    expect(f.rows()).toEqual(before);
  });
  it('aborts wrong native group membership and refuses a protected member before changing anything',async()=>{
    const f=fixture(),before=f.rows();
    await expect(f.api.createLayerMutation({document_id:42,name:'new',above_layer_id:8,manual_edit_group:{name:'group',member_layer_ids:[8],protected_layer_ids:[8]}})).rejects.toThrow('protected_member');
    expect(f.rows()).toEqual(before);
    f.setCorrupt();
    await expect(f.api.createLayerMutation({document_id:42,name:'new',above_layer_id:8,manual_edit_group:{name:'group',member_layer_ids:[8],protected_layer_ids:[7]}})).rejects.toThrow('structure_mismatch');
    expect(f.resumeCalls).toEqual([false]);expect(f.rows()).toEqual(before);
  });
  it('never replays or aborts after ambiguous native commit',async()=>{
    const f=fixture();f.setCommitFails();
    await expect(f.api.createLayerMutation({document_id:42,name:'new',above_layer_id:8,manual_edit_group:{name:'group',member_layer_ids:[8],protected_layer_ids:[7]}})).rejects.toThrow('ambiguous commit');
    expect(f.resumeCalls).toEqual([true]);
  });
});
