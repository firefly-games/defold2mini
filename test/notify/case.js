// Test services added only to the local diagnostic export.
export function prepare(methods,bridge,lifecycle,module,diagnostics,durationMs,device,pump) {
  const started=Date.now();
  const log=s=>console.log('[NotifySoak] '+started+' '+(Date.now()-started)+' '+s);
  const holds=new Map(), subs=new Map(), retired=new Map();
  const calls=[], tickets=[];
  let stale=0, duplicate=0, turn=0;
  function ensure(ok,s){ if(!ok){ if(device)device.fail(s); log('FAIL '+s);throw new Error(s) } }
  const actor=/^(root|one|two)_(gui|go)$/;
  const validOwner=a=>actor.test(a.who)&&Number.isSafeInteger(a.gen)&&a.gen>0;
  const validSeq=a=>Number.isSafeInteger(a.seq)&&a.seq>0&&a.seq<=100000;
  function service(name,op,valid,call){
    methods.set('sc.'+name,{op,call,check(a){if(!valid(a))return 'INVALID_ARGUMENT'}});
  }
  function sizes(){
    const q=bridge.snapshot();
    return [q.requests,q.subscriptions,q.queueItems].join('/');
  }
  function expect(requests,subscriptions,queued) {
    const q=bridge.snapshot();
    ensure(q.requests===requests && q.subscriptions===subscriptions && q.queueItems>=queued &&
        q.queueItems<=queued+visibilityPending, 'bad queue '+sizes());
  }
  let visibilityPending=0;
  let foregroundSince=lifecycle.visible ? started : null;
  let lastSample=started;
  let hides=0;
  const foregroundMs=()=>foregroundSince===null ? 0 : Date.now()-foregroundSince;
  const previous=lifecycle.notify;
  lifecycle.notify=()=>{
    if (!lifecycle.visible) {
      foregroundSince=null;
      hides++;
    } else if (foregroundSince===null) foregroundSince=Date.now();
    visibilityPending++;
    previous();
    const q=bridge.snapshot();
    if(device)device.visibility(lifecycle,q);
    log('host '+lifecycle.version+' '+lifecycle.visible+' queue='+q.queueItems+' polls='+q.polls+' deferred='+q.deferredPolls);
  };
  const mode=pump ? "native" : "polling";
  function memory() {
    const {wasmMemoryBytes,frames}=diagnostics.snapshot(bridge,lifecycle);
    const allocated=pump ? module._SoakAllocated() : null;
    if(device)device.memory(wasmMemoryBytes,allocated);
    ensure(wasmMemoryBytes>0 && (!pump || wasmMemoryBytes===module._SoakCapacity()),'wasm capacity');
    if(pump)ensure(allocated>0 && allocated<=wasmMemoryBytes,'allocator reading');
    const js=typeof performance!=='undefined' && performance.memory;
    return ' wasmBytes='+wasmMemoryBytes+' allocated='+(allocated || 'na')+' jsUsed='+(js ? js.usedJSHeapSize : 'na')+
      ' fgMs='+foregroundMs()+' hides='+hides+' frames='+frames.count+' gapMs='+frames.maxGapMs;
  }
  if(device)service('screen','query',()=>true,()=>device.screen(turn,bridge.snapshot(),foregroundMs(),durationMs,
    diagnostics.snapshot().checkSessionFailures));
  if(pump){
    const before=module._SoakAllocated();
    const delta=module._SoakCalibrate();
    const after=module._SoakAllocated();
    log('start '+durationMs+' mode='+mode+' before='+before+' delta='+delta+' after='+after+memory());
    ensure(delta>=262144 && after===before,'allocator calibration');
  } else log('start '+durationMs+' mode='+mode+memory());
  service('done','query',()=>true,()=>({
    done:turn>=3 && foregroundMs()>=durationMs && (!device || device.resumed()),
    sample:Date.now()-lastSample>=15000,
  }));
  service('mark','command',a=>typeof a.text==='string'&&a.text.length<200,a=>{
    if(device)device.mark(a.text);
    if(a.text.startsWith('visibility ')) visibilityPending--;
    if(a.text.startsWith('sample ')) lastSample=Date.now();
    log('lua '+a.text+(a.text.startsWith('sample ')? memory()+' live='+sizes() : ''));
  });
  service('stream','subscribe',validOwner,(a,send)=>{
    ensure(!subs.has(a.who),'double subscription');
    const entry={...a,send};
    subs.set(a.who,entry);
    return ()=>{if(subs.get(a.who)===entry)subs.delete(a.who)};
  });
  service('hold','request',a=>validOwner(a)&&validSeq(a),(a,send)=>{
    ensure(!holds.has(a.who),'duplicate hold');
    const entry={...a,send};
    holds.set(a.who,entry);
    return ()=>{if(holds.get(a.who)===entry)holds.delete(a.who)};
  });
  service('reply','request',a=>validOwner(a)&&validSeq(a)&&[1,2].includes(a.n),(a,send)=>{
    calls.push({...a,send});
  });
  service('ticket','request',a=>validOwner(a)&&validSeq(a),(a,send)=>{
    tickets.push(send);
    if(tickets.length===4)for(const respond of tickets.splice(0))respond({state:'delayed'});
  });
  function replay(scene){
    const old=retired.get(scene)||[];
    for(const prior of old){
      const owner=subs.get(prior.who);
      if(owner)ensure(owner.gen!==prior.gen,'reused generation');
      prior.send({who:prior.who,gen:prior.gen,seq:prior.seq,kind:'expired',n:99});
      stale++;
    }
    retired.delete(scene);
    return old.length;
  }
  const validStage=a=>validSeq(a)&&a.scene===(a.seq%2?'a':'b');
  service('fire','command',validStage,a=>{
    ensure(a.seq===++turn && calls.length===12 && subs.size===6 && holds.size===6,'registration');
    expect(18,7,0);
    const ignored=replay(a.scene);
    expect(18,7,0);
    const outgoing=[];
    for(const x of [...holds.values(),...subs.values()]){
      if(!x.who.startsWith('root_'))outgoing.push({...x,seq:turn});
    }
    ensure(outgoing.length===8,'retired count');
    retired.set(a.scene,outgoing);
    for(const r of calls.splice(0).reverse()){
      const value={who:r.who,gen:r.gen,seq:r.seq,kind:'reply',n:r.n};
      r.send(value);r.send(value);duplicate++;
    }
    for(let n=1;n<=4;n++)for(const r of subs.values())
      r.send({who:r.who,gen:r.gen,seq:a.seq,kind:'stream',n});
    expect(6,7,36);
    ensure(ignored===(turn<=2?0:8),'retired callback count');
  });
  service('after','command',validStage,a=>{
    expect(2,3,0);
    ensure(holds.size===2&&subs.size===2,'leaked owner');
    for(const r of [...holds.values()]){
      ensure(r.who.startsWith('root_') && r.seq===a.seq,'wrong survivor');
      r.send({who:r.who,gen:r.gen,seq:r.seq,kind:'hold',n:0});
    }
    expect(0,3,2);

  });
  service('end','command',validStage,a=>{
    if(pump)ensure(pump.isBound(),'Native pump not bound');
    replay('a');replay('b');
    expect(0,0,0);
    ensure(!visibilityPending && turn===a.seq && !holds.size && !subs.size && !calls.length &&
        !tickets.length && !retired.size && stale===turn*8 && duplicate===turn*12,'cleanup');
    const q=bridge.snapshot();
    ensure(!q.rejected && !q.dropped && (!pump || !q.emptyPolls) && !q.queueBytes &&
      q.failedResults===(device ? device.sessionErrors() : 0),'diagnostics');
    setTimeout(()=>{
      expect(0,0,0);
      ensure(q.polls===bridge.snapshot().polls,'trailing poll');
      log('END turns='+turn+' stale='+stale+' duplicate='+duplicate+' polls='+q.polls+
          ' empty='+q.emptyPolls+' peak='+q.peakPending+' queue='+q.peakQueueItems+
          ' dropped='+q.dropped+' failed='+q.failedResults+' rejected='+q.rejected+' final='+sizes()+memory());
      if(device)device.complete();
    },1500);
  });
}
