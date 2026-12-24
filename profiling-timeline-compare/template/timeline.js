"use strict";
const data = JSON.parse(document.getElementById("data").textContent);
data.pairs=data.pairs.map(([g,ns,q,label])=>[[g],ns,q,label]);
const sides = data.devices;
const SCOPES=data.sideLabels??sides.map(d=>d.name);
let defaultPhase=data.defaultPhase??"microbatch0";
const el = id => document.getElementById(id);
const canvas = el("view");
const ctx = canvas.getContext("2d");
const TRACKS = ["计算","集合通信 / P2P","DeepEP","搬运"];
const COLORS = ["#375ad0","#b96b1a","#087e76","#78869b"];
const LINK_COLORS = ["#087f70","#7751b3","#8996ab","#d04c3f"];
const RULES = ["微批 0 流程锚点已复核","通信组、调用序列结构和数据签名匹配","同名或同类、调用次数一致，按顺序候选配对","手动规则，按所选范围的出现顺序配对"];
const MS = 1000000;
const sideTop = [55,232];
const trackSpace = 32;
const axisY = 29;
const leftMargin = 105;
const rightMargin = 15;
const state = {lo:0,hi:1,offset:[0,0],selected:[0,0],selectedAlign:null,drag:null,ranges:[null,null],summary:[],page:0,brush:false,tick:0};
const names = (side, idx) => sides[side].names[sides[side].events[idx][2]];
const position = (side, idx, unit=0) => sides[side].events[idx][unit] - state.offset[side];

const rawCounts=sides.map(d=>d.events.length);
const ordered=sides.map(buildIdleAndOrder);
const pairMaps = sides.map(d => new Int32Array(d.events.length).fill(-1));
data.pairs.forEach((_,i)=>bindMatch(i));
const suffix=sides.map((d,s)=>{
  let max=0;
  return ordered[s].map(i=>max=Math.max(max,d.events[i][1]));
});
const counts=[0,0,0];
for (const p of data.pairs) counts[p[2]]++;
el("provenance").textContent =
  "设备事件 "+SCOPES[0]+" " + rawCounts[0].toLocaleString("zh-CN") + " 条，"+SCOPES[1]+" " +
  rawCounts[1].toLocaleString("zh-CN") + " 条。已复核锚点及算子 " + counts[0]+
  " 组，通信签名匹配 "+counts[1].toLocaleString("zh-CN")+" 组，顺序候选 "+counts[2].toLocaleString("zh-CN")+" 组。";

function span() { return state.hi-state.lo; }
function overall() {
  return [Math.min(-state.offset[0],-state.offset[1]),
    Math.max(suffix[0].at(-1)-state.offset[0],suffix[1].at(-1)-state.offset[1])];
}
function width() {return Math.max(320,canvas.clientWidth);}
function plotWidth() {return width()-leftMargin-rightMargin;}
function xAt(t) {return leftMargin+(t-state.lo)/span()*plotWidth();}
function timeAt(x) {return state.lo+(x-leftMargin)/plotWidth()*span();}
function formatMs(ns, precision=3) {return (ns/MS).toFixed(precision);}
function rowY(side,event) {
  let count=0;
  for (const c of event[4]) count=(count*31+c.charCodeAt(0))%3;
  return sideTop[side]+event[3]*trackSpace+3+count*6;
}
function selectPair(i) {
  selectEvent(0,data.pairs[i][0][0]);
}
function currentPair() {
  if(!state.selected)return -1;
  const [side,id]=state.selected, pair=pairMaps[side][id];
  return pair>=0&&activeMatch(pair)?pair:-1;
}
function bound(lo,hi) {
  const [a,b]=overall();
  const limit=Math.max(1000,(b-a)*1.06);
  const size=Math.max(2000,Math.min(hi-lo,limit));
  const slack=Math.max(15000,Math.min(limit*.021,size*.22));
  state.lo=Math.max(a-slack,Math.min(b+slack-size,lo));
  state.hi=state.lo+size;
}
function sample() {applyPhase(defaultPhase);}
function full() {applyPhase("whole");}
function changeAlignment(keep=true) {
  const prev=state.offset;
  const v=el("align").value;
  if(v.startsWith("phase:")){applyPhase(v.slice(6));return;}
  state.offset=v==="selected"&&state.selectedAlign?state.selectedAlign.slice():[0,0];
  markPhase(null);
  el("phaseNote").textContent="";
  if (keep) {
    const shift=prev[0]-state.offset[0];
    bound(state.lo+shift,state.hi+shift);
    schedule();
  }
}
function zoom(factor, anchor=(state.lo+state.hi)/2) {
  const left=anchor-(anchor-state.lo)*factor;
  const right=anchor+(state.hi-anchor)*factor;
  bound(left,right);
  schedule();
}
function lower(array, target) {
  let a=0,b=array.length;
  while(a<b) {
    const m=(a+b)>>>1;
    if(array[m]<target) a=m+1; else b=m;
  }
  return a;
}
function available(side, min=state.lo, max=state.hi) {
  const offs=state.offset[side];
  const events=sides[side].events;
  const out=[];
  const ids=ordered[side];
  for(let i=lower(suffix[side],min+offs);i<ids.length;i++) {
    const id=ids[i],e=events[id];
    if(e[0]>max+offs)break;
    if(e[1]>=min+offs)out.push(id);
  }
  return out;
}
function intervalTick(range) {
  const n=range/9; const m=10**Math.floor(Math.log10(n)); const v=n/m;
  return m*(v<=1?1:v<=2?2:v<=5?5:10);
}
function linkGroup(hs,ns,quality,emphasized=false) {
  const [left,right]=[hs,ns].map((ids,s)=>ids.map(id=>[
    xAt(Math.max(state.lo,Math.min(state.hi,position(s,id)))),
    rowY(s,sides[s].events[id])+(s===0?5:0)
  ]));
  ctx.globalAlpha=emphasized?.96:quality===0?.48:quality===1?.31:.27;
  ctx.strokeStyle=LINK_COLORS[quality];ctx.lineWidth=emphasized?2.5:1;
  ctx.setLineDash(quality===2?[4,3]:[]);
  ctx.beginPath();
  if(left.length===1&&right.length===1) {
    const [[x1,y1]]=left, [[x2,y2]]=right;
    ctx.moveTo(x1,y1);ctx.bezierCurveTo(x1,y1+57,x2,y2-57,x2,y2);
  } else {
    const middle=(sideTop[0]+TRACKS.length*trackSpace+sideTop[1])/2;
    const average=points=>points.reduce((sum,[x])=>sum+x,0)/points.length;
    const lx=average(left),rx=average(right),ly=middle-8,ry=middle+8;
    for(const [x,y] of left){ctx.moveTo(x,y);ctx.lineTo(lx,ly);}
    ctx.moveTo(lx,ly);ctx.lineTo(rx,ry);
    for(const [x,y] of right){ctx.moveTo(rx,ry);ctx.lineTo(x,y);}
  }
  ctx.stroke();
  ctx.setLineDash([]);ctx.globalAlpha=1;
}
function draw() {
  state.tick=0;
  const w=width(),h=380;
  const factor=Math.min(2,devicePixelRatio||1);
  if(canvas.width!==Math.round(w*factor)||canvas.height!==Math.round(h*factor)){
    canvas.width=Math.round(w*factor);canvas.height=Math.round(h*factor);
  }
  ctx.setTransform(factor,0,0,factor,0,0);
  ctx.clearRect(0,0,w,h);
  ctx.fillStyle="#f9fbfe";ctx.fillRect(0,0,w,h);
  ctx.font="12px system-ui, sans-serif";ctx.textBaseline="middle";
  ctx.fillStyle="#435671";ctx.fillText("对齐时间（ms）",8,axisY);
  for(let side=0;side<2;side++) {
    ctx.font="bold 13px system-ui, sans-serif";ctx.fillStyle="#172843";
    ctx.fillText(sides[side].name,8,sideTop[side]-10);
    for(let i=0;i<TRACKS.length;i++) {
      const y=sideTop[side]+i*trackSpace;
      ctx.fillStyle=i%2?"#f0f4fa":"#f7f9fc";ctx.fillRect(leftMargin,y,plotWidth(),29);
      ctx.font="11px system-ui, sans-serif";ctx.fillStyle="#435671";ctx.fillText(TRACKS[i],8,y+14);
    }
  }
  const step=intervalTick(span());const dec=Math.max(0,Math.min(6,Math.ceil(-Math.log10(step/MS))));
  ctx.font="11px system-ui, sans-serif";
  for(let t=Math.ceil(state.lo/step)*step;t<=state.hi+1e-6;t+=step) {
    const x=xAt(t);
    ctx.strokeStyle=Math.abs(t)<.01?"#8ea1bd":"#dce6f3";
    ctx.beginPath();ctx.moveTo(x,38);ctx.lineTo(x,363);ctx.stroke();
    ctx.fillStyle="#42546b";ctx.fillText(formatMs(t,dec),Math.max(leftMargin,x-12),axisY);
  }
  ctx.save();ctx.beginPath();ctx.rect(leftMargin,42,plotWidth(),327);ctx.clip();
  drawRanges();
  const selected=currentPair(), shown=el("links").checked, allowCandidates=el("candidates").checked;
  const matched=[];
  if(shown) {
    for(let i=0;i<data.pairs.length;i++) {
      const [hs,ns,q]=data.pairs[i];
      if(!activeMatch(i)||(q===2&&!allowCandidates))continue;
      if(![hs,ns].every((ids,s)=>ids.some(id=>position(s,id)<=state.hi&&position(s,id,1)>=state.lo)))continue;
      matched.push(i);
    }
  }
  const stride=Math.max(1,Math.ceil(matched.length/260));
  let linked=0;
  for(let i=0;i<matched.length;i+=stride) {
    const [hs,ns,q]=data.pairs[matched[i]];
    linkGroup(hs,ns,q,matched[i]===selected);
    linked++;
  }
  let visible=0;
  for(let side=0;side<2;side++) {
    const items=available(side);
    visible+=items.length;
    const grids=new Set();
    for(const i of items) {
      const e=sides[side].events[i];
      const x=xAt(e[0]-state.offset[side]), y=rowY(side,e), end=xAt(e[1]-state.offset[side]);
      if(end-x<1 && items.length>1600) {
        const k=Math.floor(x)+"/"+y;
        if(grids.has(k))continue;
        grids.add(k);
      }
      const left=Math.max(leftMargin,x), stop=Math.min(width()-rightMargin,end);
      const px=Math.max(1,stop-left);
      ctx.fillStyle=e[6]?"#d7e2ed":COLORS[e[3]];
      ctx.fillRect(left,y,px,11);
      drawEventLabel(eventDisplay(side,i),e[1]-e[0],left,y,px,e[6]);
    }
  }
  if(state.selected) {
    const [s,i]=state.selected;
    const highlight=selected<0?[[s,i]]:
      data.pairs[selected].slice(0,2).flatMap((ids,side)=>ids.map(id=>[side,id]));
    if(shown&&selected>=0) {
      const [hs,ns,q]=data.pairs[selected];
      linkGroup(hs,ns,q,true);
    }
    for(const [side,index] of highlight) {
      const e=sides[side].events[index];
      const x=xAt(position(side,index)), y=rowY(side,e);
      const end=xAt(position(side,index,1));
      ctx.strokeStyle="#0b2141";ctx.lineWidth=1.5;ctx.strokeRect(x-1,y-2,Math.max(4,end-x+2),9);
    }
  }
  ctx.restore();
  const [a,b]=overall();
  const range=Math.max(1,b-a-span());
  el("position").value=String(Math.max(0,Math.min(1000,Math.round((state.lo-a)/range*1000))));
  el("viewStatus").textContent=
    formatMs(state.lo)+" 至 "+formatMs(state.hi)+" ms · "+visible.toLocaleString("zh-CN")+
    " 个可见事件 · "+linked+" / "+matched.length+" 组连线";

}
function schedule() { if(!state.tick)state.tick=requestAnimationFrame(draw); }
function node(parent, tag, value, cls="") {
  const e=document.createElement(tag);e.textContent=value;if(cls)e.className=cls;parent.appendChild(e);return e;
}
function groups(side, ids, parent) {
  const d=sides[side], box=node(parent,"div","","side");
  node(box,"b",d.name+" · "+data.origins[side]);
  for(const id of ids) {
    const e=d.events[id];const m=d.collectives[id];
    node(box,"div",(d.labels[id]?d.labels[id]+" · ":"")+eventDisplay(side,id),"kernel").title=names(side,id);
    node(box,"span","原始 "+formatMs(e[0],6)+"–"+formatMs(e[1],6)+" ms · "+((e[1]-e[0])/1000).toFixed(3)+" μs");
    node(box,"span","对齐后 "+formatMs(position(side,id),6)+" ms"+(e[4]?" · stream "+e[4]:"")+(e[5]?" · 运行时 ID "+e[5]:""));
    if(m)node(box,"span",m[1]+" · "+m[2]+" · "+m[3]+" rank · "+m[4]+" 元素 · Seq "+m[5]+" · 组 "+m[0]);
    const shape=shapeCaption(side,id);if(shape)node(box,"span",shape,"kernel-shape");
  }
  if(ids.length>1) {
    const {ns,kernel,gap,overlap}=combinationMetrics(side,ids);
    node(box,"span","核耗时合计 "+formDur(kernel)+" · 核间间隔 "+formDur(gap)+
      (overlap>0?" · 核时间重叠 "+formDur(overlap):"")+" · 首尾跨度 "+formDur(ns));
  }
}
function inspect() {
  const box=el("selection");box.replaceChildren();
  if(!state.selected) return;
  const [s,i]=state.selected,id=currentPair();
  if(id<0) {
    node(box,"div",sides[s].events[i][6]?"从所有已记录设备事件的并集空隙推导。":"这个事件暂无跨平台匹配。","small");
    groups(s,[i],box);
  } else {
    const [hs,ns,q,label]=data.pairs[id];
    node(box,"strong",label);
    node(box,"div",RULES[q],"small");
    const inner=node(box,"div","","details");
    groups(0,hs,inner);groups(1,ns,inner);
    const ratio=durationRatio(combinationMetrics(0,hs).ns,combinationMetrics(1,ns).ns);
    node(box,"p","Ratio · "+SCOPES[0]+" / "+SCOPES[1]+" "+ratio,"small");
    const [kind,reason]=compareGroupShapes(hs,ns);node(box,"p",COMPARES[kind][0]+" · "+reason,"small");
  }
  el("pairAlign").disabled=id<0;
}
function selectEvent(s,i) {state.selected=[s,i];inspect();schedule();}
function focus() {
  if(!state.selected)return;
  const pair=currentPair();
  const [s,i]=state.selected;
  const ranges=pair<0?[[position(s,i),position(s,i,1)]]:
    data.pairs[pair].slice(0,2).flatMap((ids,side)=>ids.map(id=>[position(side,id),position(side,id,1)]));
  const a=Math.min(...ranges.map(v=>v[0])),b=Math.max(...ranges.map(v=>v[1]));
  const margin=Math.max((b-a)*.22,0.07*MS);
  bound(a-margin,b+margin);schedule();
}
function search() {
  const q=el("search").value.trim().toLowerCase();
  state.searchMatches=[];state.searchPage=0;
  if(q) for(let side=0;side<2;side++) {
    const d=sides[side], nameSet=new Set();
    d.names.forEach((name,i)=>{
      if(name.toLowerCase().includes(q)||displayNames[side][i].toLowerCase().includes(q))nameSet.add(i);
    });
    d.events.forEach((e,i)=>{
      if(!nameSet.has(e[2])&&!String(e[5]).includes(q)&&!String(d.labels[i]??"").toLowerCase().includes(q))return;
      state.searchMatches.push([side,i]);
    });
  }
  renderSearch();
}
function renderSearch() {
  const results=el("matchResults");results.replaceChildren();
  const matches=state.searchMatches, size=60;
  const total=matches.length, first=state.searchPage*size, last=Math.min(first+size,total);
  for(const [side,id] of matches.slice(first,last)) {
    const d=sides[side], e=d.events[id];
    const label=d.labels[id]?d.labels[id]+" · ":"";
    const button=node(results,"button",d.name+" · "+formatMs(e[0],6)+" ms · "+label+eventDisplay(side,id),"result");
    button.type="button";button.title=d.names[e[2]];
    button.onclick=()=>{selectEvent(side,id);focus();};
  }
  results.scrollTop=0;
  el("searchPrev").disabled=first===0;
  el("searchNext").disabled=last===total;
  el("searchCount").textContent=total?((first+1)+"–"+last+" / "+total+" 条"):
    el("search").value.trim()?"无匹配事件":"";
}
function hit(x,y) {
  const side=y<193?0:1;
  const track=Math.floor((y-sideTop[side])/trackSpace);
  if(track<0||track>3||x<leftMargin||x>width()-rightMargin)return null;
  const eps=span()/plotWidth()*4, xns=timeAt(x);
  let found=null,best=Infinity;
  for(const i of available(side,xns-eps,xns+eps)) { 
    const e=sides[side].events[i];
    if(e[3]!==track)continue;
    const a=xAt(position(side,i)),b=xAt(position(side,i,1));
    const score=Math.max(a-x,0,x-b)*2+Math.abs(rowY(side,e)+2.5-y);
    if(score<best){best=score;found=[side,i];}
  }
  return found;
}
canvas.addEventListener("pointerdown",e=>{
  if(e.button!==0)return;
  const frame=canvas.getBoundingClientRect(),x=e.clientX-frame.left,y=e.clientY-frame.top;
  const side=sideTop.findIndex(top=>y>=top&&y<top+125);
  canvas.setPointerCapture(e.pointerId);
  if((state.brush||e.shiftKey)&&side>=0&&x>=leftMargin&&x<=width()-rightMargin) {
    const start=Math.round(timeAt(x)+state.offset[side]);
    state.drag={kind:"range",side,x:e.clientX,start,preview:null,dragged:false};
    return;
  }
  state.drag={kind:"pan",x:e.clientX,lo:state.lo,hi:state.hi,dragged:false};
});
canvas.addEventListener("pointermove",e=>{
  if(!state.drag){hover(e);return;}
  const d=state.drag,dx=e.clientX-d.x;
  if(d.kind==="range") {
    const r=canvas.getBoundingClientRect();
    const x=Math.max(leftMargin,Math.min(width()-rightMargin,e.clientX-r.left));
    const time=Math.round(timeAt(x)+state.offset[d.side]);
    d.preview=[Math.max(0,Math.min(time,d.start)),Math.max(time,d.start)];
    d.dragged=d.dragged||Math.abs(dx)>3;
    schedule();
  } else if(d.dragged||Math.abs(dx)>3) {
    d.dragged=true;canvas.classList.add("drag");
    const delta=dx/plotWidth()*(d.hi-d.lo);
    bound(d.lo-delta,d.hi-delta);schedule();
  }
});
canvas.addEventListener("pointerup",e=>{
  const d=state.drag;state.drag=null;canvas.classList.remove("drag");
  if(d?.kind==="range"&&d.dragged&&d.preview&&d.preview[1]>d.preview[0]) {
    const ranges=manualWindows();ranges[d.side]=d.preview;
    customRangeNote("手动圈选 · 时间框为两侧原始坐标。");
    setRanges(ranges);return;
  }
  if(d?.dragged)return;
  const rect=canvas.getBoundingClientRect();
  const event=hit(e.clientX-rect.left,e.clientY-rect.top);
  if(event)selectEvent(...event);
});
canvas.addEventListener("pointercancel",()=>{state.drag=null;canvas.classList.remove("drag");schedule();});
canvas.addEventListener("wheel",e=>{
  if(e.ctrlKey)return;
  e.preventDefault();
  const x=Math.max(leftMargin,Math.min(width()-rightMargin,e.clientX-canvas.getBoundingClientRect().left));
  zoom(Math.exp(Math.min(1.2,Math.max(-1.2,e.deltaY*.002))),timeAt(x));
},{passive:false});
canvas.addEventListener("keydown",e=>{
  const pan=e.key==="ArrowLeft"?-.18:e.key==="ArrowRight"?.18:0;
  if(pan){e.preventDefault();const x=pan*span();bound(state.lo+x,state.hi+x);schedule();}
  if(e.key==="+"||e.key==="=")zoom(.65);
  if(e.key==="-")zoom(1.5);
});
el("sample").onclick=sample;
el("full").onclick=full;
el("align").onchange=()=>{changeAlignment();inspect();};
el("zoomIn").onclick=()=>zoom(.61);
el("zoomOut").onclick=()=>zoom(1.65);
el("links").onchange=schedule;
el("candidates").onchange=()=>{refreshRangeSummary();renderCatalog();schedule();};
el("search").oninput=search;
el("searchPrev").onclick=()=>{state.searchPage--;renderSearch();};
el("searchNext").onclick=()=>{state.searchPage++;renderSearch();};
el("position").oninput=()=>{
 const [a,b]=overall(),size=span();
 const lo=a+Number(el("position").value)/1000*Math.max(0,b-a-size);
 bound(lo,lo+size);schedule();
};
el("pairFocus").onclick=focus;
el("pairAlign").onclick=()=>{
 const id=currentPair();if(id<0)return;
 state.selectedAlign=data.pairs[id].slice(0,2).map((ids,side)=>sides[side].events[ids[0]][0]);
 const choice=el("align").querySelector('option[value="selected"]');choice.disabled=false;
 el("align").value="selected";changeAlignment(false);inspect();focus();
};
const basePairs=data.pairs.slice();
const phaseById=new Map(data.phases.map(p=>[p.id,p]));
const phaseChildren=new Map();
for(const phase of data.phases) {
  if(!phaseChildren.has(phase.parent))phaseChildren.set(phase.parent,[]);
  phaseChildren.get(phase.parent).push(phase);
}
const rulesStorageKey="dt32-h20-rank0-name-rules-v1"+(data.profile.id==="baseline"?"":"-"+data.profile.id);
const RULE_MODES={exact:"精确名称",glob:"通配符",regex:"正则"};
const familyNames=[sides[0].names.map(name=>gpuFamily(name)??name),npuDisplayNames(sides[1])];
const displayNames=[buildAliases(sides[0].names,familyNames[0]),familyNames[1]];
const familyIndices=familyNames.map(names=>{
  const first=new Map();
  return names.map((name,i)=>{
    if(!first.has(name))first.set(name,i);
    return first.get(name);
  });
});
const familyLabels=familyNames.map((names,s)=>new Map(names.map((name,i)=>[name,displayNames[s][i]])));
const ruleChoices=sides.map((d,side)=>{
  const l=el(side===0?"hNames":"nNames");
  [...new Set(displayNames[side])].filter(n=>n!=="event wait").sort().forEach(n=>{
    const o=document.createElement("option");o.value=n;l.appendChild(o);
  });
  return new Map(d.names.flatMap((raw,i)=>{
    const family=familyNames[side][i];
    return [[raw,family],[displayNames[side][i],family],[family,family]];
  }));
});
let userRules=loadRules();
let ruleStatus=[];
let regexRemainders=[];
let aggregateGroups=[];
let editingRule=null;
const TIMELINE_CLASSES={
  main:["主流计算算子",true],
  parallel:["计算并行未掩盖",true],
  comm:["未掩盖通信",true],
  copyHost:["Memcpy 并行（Host-bound）",true],
  copySolo:["Memcpy 独行",true],
  computeCovered:["并行计算已掩盖",false],
  commCovered:["通信已掩盖",false],
  copyOther:["Memcpy 其他并行",false],
  free:["设备 Free time",null],
  gap:["组合核间间隔",null],
  other:["其他设备操作",null],
};
const timelineEvidence=data.timelineImpact;
const communicationBandwidth=data.communicationBandwidth;
const timelineMasks=timelineEvidence?sides.map(makeTimelineMasks):null;
const tritonNames=timelineEvidence?.tritonNames?.map(names=>new Set(names));
const IMPLEMENTATION_LABELS={triton:"Triton",other:"其他"};
const timeInputs=SCOPES.map((_,side)=>[el("start"+side),el("end"+side)]);
const phaseSelect=el("align");
const treeButtons=new Map(), treeSections=new Map(), phaseChecks=new Map(), checked=new Set();
let currentPhase=null;
populatePhaseControls();

function phaseOption(parent,phase,depth=0) {
  const children=phaseChildren.get(phase.id)??[];
  const indent=depth?"　".repeat(depth-1)+"↳ ":"";
  const option=node(parent,"option",indent+phase.title+(children.length?"（父阶段）":""));
  option.value="phase:"+phase.id;
  for(const child of children)phaseOption(parent,child,depth+1);
}
function populatePhaseControls() {
  if(!phaseById.has(defaultPhase))defaultPhase="whole";
  el("sample").textContent=phaseById.get(defaultPhase).title;
  const before=phaseSelect.firstChild, root=phaseById.get("whole");
  const rootOption=document.createElement("option");
  rootOption.value="phase:whole";rootOption.textContent=root.title;
  phaseSelect.insertBefore(rootOption,before);
  for(const phase of phaseChildren.get(root.id)??[]) {
    const siblings=phaseChildren.get(phase.id);
    if(!siblings) {
      const option=document.createElement("option");
      option.value="phase:"+phase.id;option.textContent=phase.title;
      phaseSelect.insertBefore(option,before);
      continue;
    }
    const group=document.createElement("optgroup");group.label=phase.title;
    phaseOption(group,phase);
    phaseSelect.insertBefore(group,before);
  }
  renderPhaseTree(node(el("phaseTree"),"ol",""),root);
}
function renderPhaseTree(list,phase) {
  const item=node(list,"li","");
  const children=phaseChildren.get(phase.id);
  const time=phase.ranges.map(([a,b],s)=>SCOPES[s]+" "+phaseDuration(b-a)).join(" · ");
  const content=children?node(item,"details",""):item;
  const title=node(content,children?"summary":"div","","phase-node");
  addPhaseCheck(title,phase);
  if(children) {
    treeSections.set(phase.id,content);
    node(title,"strong",phase.title);
    node(title,"span",time,"phase-duration");
    addPhaseButton(content,phase,phase.id==="whole"?"对齐整步":"对齐父阶段");
    const next=node(content,"ol","");
    children.forEach(child=>renderPhaseTree(next,child));
    if(phase.id==="whole"||phase.id==="microbatch0"||phase.id==="later"||phase.id==="warm_forward")content.open=true;
  } else {
    addPhaseButton(title,phase,phase.title);
    node(title,"span",time,"phase-duration");
  }
}
function addPhaseCheck(parent,phase) {
  const check=node(parent,"input","","phase-check");
  check.type="checkbox";
  check.setAttribute("aria-label","勾选 "+phase.title);
  check.onclick=event=>event.stopPropagation();
  check.onchange=()=>{
    if(check.checked)checked.add(phase.id);else checked.delete(phase.id);
    updateChecked();
  };
  phaseChecks.set(phase.id,check);
}
function updateChecked() {
  el("applyChecked").disabled=checked.size===0;
  el("clearChecked").disabled=checked.size===0;
  el("checkedCount").textContent=checked.size?"已勾选 "+checked.size+" 个阶段":"";
}
function mergeWindows(windows) {
  const merged=[];
  for(const [a,b] of windows.slice().sort((x,y)=>x[0]-y[0])) {
    const last=merged.at(-1);
    if(last&&a<=last[1])last[1]=Math.max(last[1],b);
    else merged.push([a,b]);
  }
  return merged;
}
function applyChecked() {
  applyPhases(checked);
}
function applyPhases(ids) {
  const phases=data.phases.filter(phase=>ids.has(phase.id));
  if(phases.length<2) {
    if(phases.length)applyPhase(phases[0].id);
    return;
  }
  const windows=SCOPES.map((_,s)=>mergeWindows(phases.map(p=>p.ranges[s])));
  const hull=windows.map(w=>[w[0][0],w.at(-1)[1]]);
  phaseSelect.value="";
  markPhase(null);
  state.offset=hull.map(r=>r[0]);
  el("phaseNote").textContent="已对齐 "+phases.length+" 个阶段 · "+phases.map(p=>p.title).join("、");
  setRanges(hull,true,windows);
  updateProfileLink(phases.map(p=>p.id));
}
function addPhaseButton(parent,phase,caption) {
  const button=node(parent,"button",caption,"phase-action");
  button.type="button";button.setAttribute("aria-pressed","false");
  button.onclick=()=>applyPhase(phase.id);
  treeButtons.set(phase.id,button);
}
function phaseDuration(ns) {
  return ns>=1e9?(ns/1e9).toFixed(6)+" s":formDur(ns);
}
function markPhase(id) {
  treeButtons.get(currentPhase)?.setAttribute("aria-pressed","false");
  treeButtons.get(id)?.setAttribute("aria-pressed","true");
  currentPhase=id;
  for(let parent=phaseById.get(id)?.parent;parent;parent=phaseById.get(parent)?.parent)
    treeSections.get(parent).open=true;
}
function updateProfileLink(ids) {
  const selection=ids.length?"#phases="+ids.join(","):"";
  const link=el("otherProfile");
  if(link&&data.otherProfile)link.href=data.otherProfile.file+selection;
}
function restoreProfilePhases() {
  const match=(globalThis.location?.hash??"").match(/^#phases=([a-z0-9_,]+)$/);
  const ids=new Set((match?.[1]??"").split(",").filter(id=>phaseById.has(id)));
  if(!ids.size){full();return;}
  if(ids.size>1) {
    for(const id of ids) {
      checked.add(id);
      phaseChecks.get(id).checked=true;
    }
    updateChecked();
  }
  applyPhases(ids);
}
function customRangeNote(note) {
  updateProfileLink([]);
  phaseSelect.value="";
  markPhase(null);
  el("phaseNote").textContent=note;
}
function phasePath(phase) {
  const names=[phase.title];
  for(let parent=phaseById.get(phase.parent);parent;parent=phaseById.get(parent.parent))
    names.unshift(parent.title);
  return names.join(" › ");
}

function buildIdleAndOrder(d,side) {
  const ids=[];
  const real=d.events.length;
  const idleName=d.names.length;
  d.names.push("event wait");
  const [start,stop]=data.traceRanges[side];
  let covered=start;
  for(let i=0;i<real;i++) {
    const e=d.events[i];
    if(e[0]>covered) {
      ids.push(d.events.length);
      d.events.push([covered,e[0],idleName,0,"","",true]);
    }
    ids.push(i);
    covered=Math.max(covered,e[1]);
  }
  if(covered<stop) {
    ids.push(d.events.length);
    d.events.push([covered,stop,idleName,0,"","",true]);
  }
  return ids;
}
function windowsFor(side) {
  if(state.selectionWindows)return state.selectionWindows[side];
  const range=state.ranges[side];
  return range?[range]:[];
}
function manualWindows() {
  return state.selectionWindows?[null,null]:state.ranges.slice();
}
function setRanges(ranges, resetView=false, selectionWindows=null, focusName="") {
  state.ranges=ranges.map(item=>item?item.slice():null);
  state.selectionWindows=selectionWindows;
  state.focusName=focusName;
  if(resetView) {
    const windows=state.ranges.map((r,s)=>r?r.map(t=>t-state.offset[s]):null).filter(Boolean);
    if(windows.length) {
      const a=Math.min(...windows.map(w=>w[0])),b=Math.max(...windows.map(w=>w[1]));
      const margin=Math.max(2000,(b-a)*.09);
      bound(a-margin,b+margin);
    }
  }
  refreshRangeSummary();
  schedule();
}
function applyPhase(id) {
  const phase=phaseById.get(id);
  if(!phase)return;
  phaseSelect.value="phase:"+id;
  markPhase(id);
  state.offset=phase.ranges.map(r=>r[0]);
  el("phaseNote").textContent=phasePath(phase)+" · "+phase.note;
  setRanges(phase.ranges,true);
  updateProfileLink([id]);
  if(phase.anchor!==undefined)selectPair(phase.anchor);
  else inspect();
}
function rulePattern(mode,value) {
  if(mode==="regex")return new RegExp(value);
  const source=value.split(/([*?])/).map(part=>{
    if(part==="*")return ".*";
    if(part==="?")return ".";
    return part.replace(/[\\^$.*+?()[\]{}|]/g,"\\$&");
  }).join("");
  return new RegExp("^"+source+"$");
}
function normalizeRuleMember(side,member) {
  if(typeof member==="string") {
    const family=ruleChoices[side].get(member)??member.replace(/ #\d+$/,"");
    if(family!=="event wait"&&familyLabels[side].has(family))return family;
    return;
  }
  if(!member||!["glob","regex"].includes(member.mode)||typeof member.value!=="string")return;
  const value=member.value.trim();
  if(!value)return;
  rulePattern(member.mode,value);
  return {mode:member.mode,value};
}
function isPattern(member) {
  return typeof member!=="string";
}
function ruleMemberLabel(side,member) {
  return isPattern(member)?RULE_MODES[member.mode]+" "+member.value:familyLabels[side].get(member);
}
function loadRules() {
  let raw=data.initialRules??[];
  const presets=raw.filter(rule=>rule.presetId);
  try{
    const stored=localStorage.getItem(rulesStorageKey);
    if(stored!==null) {
      const saved=JSON.parse(stored);
      const imported=new Set(saved?.importedPresets??[]);
      const local=Array.isArray(saved)?[...saved,...raw.filter(rule=>rule.aggregate&&!rule.presetId&&
        !saved.some(old=>old?.aggregate&&JSON.stringify(old.h)===JSON.stringify(rule.h)))]:saved?.rules;
      if(Array.isArray(local)) {
        local.forEach(rule=>imported.add(rule?.presetId));
        const revisions=new Map(presets.filter(rule=>rule.previousDefault).map(rule=>[rule.presetId,rule]));
        const restored=local.map(savedRule=>{
          const updated=revisions.get(savedRule?.presetId), previous=updated?.previousDefault;
          if(!previous||!savedRule.aggregate||JSON.stringify(previous.window)!==JSON.stringify(savedRule.window)||
             JSON.stringify(previous.streams)!==JSON.stringify(savedRule.streams))return savedRule;
          const unchanged=["h","n"].every((key,side)=>Array.isArray(savedRule[key])&&
            JSON.stringify(savedRule[key].map(m=>normalizeRuleMember(side,m)))===
            JSON.stringify(previous[key].map(m=>normalizeRuleMember(side,m))));
          return unchanged?updated:savedRule;
        });
        raw=[...restored,...presets.filter(rule=>!imported.has(rule.presetId))];
      }
    }
  }catch{}
  if(!Array.isArray(raw))return [];
  return raw.flatMap(rule=>{
    if(!rule)return [];
    let h,n;
    try {
      [h,n]=[rule.h,rule.n].map((value,side)=>
        (Array.isArray(value)?value:[value]).map(member=>normalizeRuleMember(side,member)));
    } catch {return [];}
    const window=rule.window??null;
    if([h,n].some(sequence=>!sequence.length||sequence.some(member=>!member)))return [];
    if(window!==null&&(!Array.isArray(window)||window.length!==2||!window.every(side=>
      validSpan(side)||(Array.isArray(side)&&side.length>0&&side.every(validSpan)))))return [];
    const preset=presets.some(item=>item.presetId===rule.presetId)?{presetId:rule.presetId}:{};
    if(!rule.aggregate)return [{h,n,window,...preset}];
    if(!window||[h,n].some(sequence=>sequence.some(isPattern)))return [];
    const streams=[h,n].map((sequence,side)=>sequence.map((_,i)=>
      String(rule.streams?.[side]?.[i]??"").split(",").map(value=>value.trim()).filter(Boolean).join(",")));
    return [{h,n,window,aggregate:true,streams,...preset}];
  });
}
function validSpan(r) {
  return Array.isArray(r)&&r.length===2&&r.every(Number.isSafeInteger)&&r[0]<r[1];
}
function ruleWindows(rule) {
  return rule.window?.map(side=>validSpan(side)?[side]:mergeWindows(side))??null;
}
function savedRules() {
  const importedPresets=(data.initialRules??[]).flatMap(rule=>rule.presetId?[rule.presetId]:[]);
  try {localStorage.setItem(rulesStorageKey,JSON.stringify({rules:userRules,importedPresets}));return true;}catch{return false;}
}
function activeMatch(id) {
  const [hs,ns]=data.pairs[id];
  return [hs,ns].every((ids,side)=>ids.every(event=>pairMaps[side][event]===id));
}
function bindMatch(id) {
  const [hs,ns]=data.pairs[id];
  [hs,ns].forEach((ids,side)=>ids.forEach(event=>{pairMaps[side][event]=id;}));
}
function clearMatch(id) {
  if(id<0)return;
  const [hs,ns]=data.pairs[id];
  [hs,ns].forEach((ids,side)=>{
    for(const event of ids)if(pairMaps[side][event]===id)pairMaps[side][event]=-1;
  });
}
function compileRuleSequence(side,sequence) {
  return sequence.map(member=>{
    const pattern=isPattern(member)?rulePattern(member.mode,member.value):null;
    const outcomes=new Set();
    sides[side].names.forEach((raw,id)=>{
      const family=familyNames[side][id];
      if(family==="event wait")return;
      if(pattern?[raw,family,displayNames[side][id]].some(name=>pattern.test(name)):family===member)outcomes.add(id);
    });
    return outcomes;
  });
}
function ruleEvents(side,window,wanted,complete=false) {
  const offset=state.offset[side], events=sides[side].events, [a,b]=window;
  return available(side,a-offset,b-offset).filter(id=>{
    const e=events[id];
    return !e[6]&&wanted.has(e[2])&&
      (complete?e[0]>=a&&e[1]<=b:e[1]>a&&e[0]<b);
  });
}
function ruleChains(side,sequence,window,subset) {
  const ids=ruleEvents(side,window,new Set(sequence.flatMap(matches=>[...matches])),sequence.length>1)
    .filter(id=>!subset||subset.has(id));
  if(sequence.length===1)return ids.map(id=>[id]);
  const partial=new Map(), groups=[], events=sides[side].events;
  for(const id of ids) {
    const event=events[id], stream=event[4];
    if(stream===""||stream==null)continue;
    const chain=partial.get(stream);
    if(chain&&sequence[chain.length].has(event[2])) {
      chain.push(id);
      if(chain.length===sequence.length){groups.push(chain);partial.delete(stream);}
    } else if(sequence[0].has(event[2])) {
      partial.set(stream,[id]);
    } else {
      partial.delete(stream);
    }
  }
  return groups.sort((a,b)=>events[a[0]][0]-events[b[0]][0]||a[0]-b[0]);
}
function chainsByWindow(side,sequence,windows,preset) {
  const matchers=compileRuleSequence(side,sequence);
  const seen=new Set();
  const subset=preset?new Set(preset.ids[side]):null;
  return windows.map(window=>ruleChains(side,matchers,window,subset).filter(chain=>{
    if(seen.has(chain[0]))return false;
    seen.add(chain[0]);
    return true;
  }));
}
function singleSideRegex(rule) {
  const hasRegex=sequence=>sequence.some(member=>isPattern(member)&&member.mode==="regex");
  const exact=sequence=>sequence.every(member=>!isPattern(member));
  return (hasRegex(rule.h)&&exact(rule.n))||(hasRegex(rule.n)&&exact(rule.h));
}
function ruleStatKey(rule) {
  return "\0规则:"+JSON.stringify([rule.h,rule.n]);
}
function aggregateMembers(rule,side,windows,reserved) {
  const sequence=[rule.h,rule.n][side];
  const preset=data.ruleSubsets?.[rule.presetId];
  const subset=preset?new Set(preset.ids[side]):null;
  return compileRuleSequence(side,sequence).map((wanted,i)=>{
    const stream=rule.streams[side][i], streams=new Set(stream.split(","));
    const ids=[...new Set(windows.flatMap(window=>ruleEvents(side,window,wanted,true)))]
      .filter(id=>(!subset||subset.has(id))&&
        (!stream||streams.has(String(sides[side].events[id][4])))&&!reserved.has(id));
    ids.forEach(id=>reserved.add(id));
    const label=ruleMemberLabel(side,sequence[i])+(stream?" · stream "+stream:"");
    return {ids,label};
  });
}
function rebuildRules() {
  data.pairs=basePairs.slice();
  pairMaps.forEach(m=>m.fill(-1));
  data.pairs.forEach((_,id)=>bindMatch(id));
  const ranked=userRules.map((rule,index)=>({
    rule,index,patterns:[rule.h,rule.n].some(sequence=>sequence.some(isPattern))
  })).sort((a,b)=>Number(Boolean(b.rule.window))-Number(Boolean(a.rule.window))||
    Number(a.patterns)-Number(b.patterns)||b.index-a.index);
  ruleStatus=new Array(userRules.length);
  regexRemainders=[];
  aggregateGroups=[];
  const claimed=[new Set(),new Set()];
  for(const {rule,index,patterns} of ranked) {
    const windows=ruleWindows(rule)??data.traceRanges.map(window=>[window]);
    if(rule.aggregate) {
      const parts=windows.map((spans,side)=>aggregateMembers(rule,side,spans,
        new Set([...claimed[side],...manualPairIds(side)])));
      const ids=parts.map(items=>items.flatMap(part=>part.ids));
      if(ids.every(events=>events.length)) {
        ids.forEach((events,side)=>events.forEach(event=>{
          clearMatch(pairMaps[side][event]);
          claimed[side].add(event);
        }));
        aggregateGroups.push({key:"\0范围汇总:"+index,parts,ids,windows,preset:data.ruleSubsets?.[rule.presetId]});
      }
      ruleStatus[index]=[ids[0].length,ids[1].length,0,Number(ids.every(events=>events.length)),[0,0]];
      continue;
    }
    const preset=data.ruleSubsets?.[rule.presetId];
    const candidates=[rule.h,rule.n].map((sequence,side)=>chainsByWindow(side,sequence,windows[side],preset));
    const [gpu,dt]=candidates.map((groups,side)=>groups.map(chains=>
      chains.filter(ids=>ids.every(event=>!claimed[side].has(event)&&pairMaps[side][event]<basePairs.length))));
    const totals=candidates.map(groups=>groups.flat().length);
    const groups=[gpu.flat(),dt.flat()];
    const occupied=totals.map((count,side)=>count-groups[side].length);
    const firstPair=data.pairs.length;
    const combined=rule.h.length>1||rule.n.length>1;
    const segments=gpu.length===dt.length?gpu.map((chains,i)=>[chains,dt[i]]):[groups];
    const label=patterns?"手动模式匹配":combined?"手动组合匹配":"手动匹配";
    const remainders=singleSideRegex(rule)?[[],[]]:null;
    for(const [left,right] of segments) {
      const count=Math.min(left.length,right.length);
      for(let k=0;k<count;k++) {
        const hs=left[k], ns=right[k];
        [hs,ns].forEach((ids,side)=>ids.forEach(event=>clearMatch(pairMaps[side][event])));
        const id=data.pairs.length;
        data.pairs.push([hs,ns,3,label,index]);
        bindMatch(id);
      }
      if(remainders) {
        for(const ids of left.slice(count))remainders[0].push(ids);
        for(const ids of right.slice(count))remainders[1].push(ids);
      }
    }
    if(remainders)regexRemainders.push({rule,remainders});
    ruleStatus[index]=[...totals,firstPair,data.pairs.length-firstPair,occupied];
  }
  renderRuleList();
  refreshRangeSummary();
  renderCatalog(true);
  inspect();
  schedule();
}
function* manualPairIds(side) {
  for(let id=basePairs.length;id<data.pairs.length;id++) {
    if(activeMatch(id))yield* data.pairs[id][side];
  }
}
function applyRuleWindow(rule, focusName="") {
  const windows=ruleWindows(rule);
  if(!windows)return;
  const ranges=windows.map(spans=>[spans[0][0],spans.at(-1)[1]]);
  state.offset=ranges.map(range=>range[0]);
  const preset=data.ruleSubsets?.[rule.presetId];
  customRangeNote(preset?preset.title+" · "+preset.evidence:"规则保存的双侧圈选 · 时间框为两侧原始坐标。");
  setRanges(ranges,true,windows.some(spans=>spans.length>1)?windows:null,focusName);
}
function showPreset(rule) {
  if(!rule)return;
  resetStatsFilters();
  applyRuleWindow(rule,data.ruleSubsets[rule.presetId].title);
  el("statNameJoin").scrollIntoView({block:"nearest"});
}
function renderRuleList() {
  const box=el("ruleList");box.replaceChildren();
  document.querySelectorAll("[data-rule-preset]").forEach(button=>{
    button.disabled=!userRules.some(rule=>rule.presetId===button.dataset.rulePreset);
  });
  userRules.forEach((rule,i)=>{
    const row=node(box,"div","","rule-row");
    const summary=node(row,"div","","rule-text");
    const preset=data.ruleSubsets?.[rule.presetId];
    if(preset)node(summary,"b",preset.title);
    node(summary,"b",[rule.h,rule.n].map((sequence,side)=>
      sequence.map((member,j)=>ruleMemberLabel(side,member)+
        (rule.streams?.[side]?.[j]?" · stream "+rule.streams[side][j]:"")).join(" + ")).join(" ↔ "));
    const [h,n,,size,occupied]=ruleStatus[i];
    const counts=[rule.h,rule.n].map((sequence,side)=>
      SCOPES[side]+" "+[h,n][side]+(!rule.aggregate&&sequence.length>1?" 组完整序列":" 次"));
    node(summary,"span",(rule.window?"保存的双侧圈选":"整步")+" · "+counts.join(" / ")+" · "+
      (rule.aggregate?(size?"按范围汇总":"缺少单侧事件"):size+" 组有效匹配"),"small");
    const unmatched=[h,n].map((count,side)=>count-occupied[side]-size);
    const remaining="剩余无对应调用 · "+SCOPES[0]+" "+unmatched[0]+" / "+SCOPES[1]+" "+unmatched[1];
    const reserved="被优先规则占用 · "+SCOPES[0]+" "+occupied[0]+" / "+SCOPES[1]+" "+occupied[1];
    if(singleSideRegex(rule))node(summary,"span",remaining+(occupied.some(Boolean)?" · "+reserved:""),"small");
    else if(!rule.aggregate) {
      if(occupied.some(Boolean))node(summary,"span",reserved,"small");
      if(unmatched.some(Boolean))node(summary,"span",remaining,"small");
    }
    const actions=node(row,"div","","actions");
    if(rule.window) {
      const scope=node(actions,"button","应用圈选");
      scope.type="button";scope.onclick=()=>preset?showPreset(rule):applyRuleWindow(rule);
    }
    const edit=node(actions,"button","编辑");
    edit.type="button";edit.onclick=()=>startRuleEdit(i);
    const remove=node(actions,"button","删除");
    remove.type="button";
    remove.onclick=()=>{
      if(editingRule===i)resetRuleEditor();
      else if(editingRule!==null&&editingRule>i)editingRule--;
      userRules.splice(i,1);savedRules();rebuildRules();
    };
  });
}
function startRuleEdit(index) {
  const rule=userRules[index];
  editingRule=index;
  el("ruleScope").value=rule.window?"saved":"whole";
  el("ruleScope").querySelector('[value="saved"]').hidden=false;
  el("ruleMethod").value=rule.aggregate?"aggregate":"sequence";
  [rule.h,rule.n].forEach((sequence,side)=>{
    el("ruleKernels"+side).replaceChildren();
    sequence.forEach((member,i)=>{
      const field=appendRuleInput(side,i>0);
      const mode=isPattern(member)?member.mode:"exact";
      ruleInputMode(field).value=mode;
      field.value=isPattern(member)?member.value:ruleMemberLabel(side,member);
      field.parentElement.querySelector(".rule-streams").value=rule.streams?.[side]?.[i]??"";
      updateRuleInput(side,field);
    });
  });
  el("saveRule").textContent="保存修改";
  el("cancelRuleEdit").hidden=false;
  const preset=data.ruleSubsets?.[rule.presetId];
  el("ruleFeedback").textContent="编辑规则 · 选择当前双侧圈选可替换原来的范围。"+
    (preset?" 保留两侧算子名和配对方式时，继续使用采集里已核对的调用子集。":"");
  el("ruleForm").scrollIntoView({block:"nearest"});
  ruleInputs(0)[0].focus({preventScroll:true});
}
function resetRuleEditor() {
  editingRule=null;
  el("ruleMethod").value="sequence";
  el("ruleScope").value="range";
  el("ruleScope").querySelector('[value="saved"]').hidden=true;
  el("saveRule").textContent="添加规则";
  el("cancelRuleEdit").hidden=true;
  el("ruleFeedback").textContent="";
  SCOPES.forEach((_,side)=>{
    el("ruleKernels"+side).replaceChildren();
    appendRuleInput(side,false);
  });
}
function addRule(event) {
  event.preventDefault();
  const selections=[[],[]];
  const streams=[[],[]], aggregate=el("ruleMethod").value==="aggregate";
  for(let side=0;side<SCOPES.length;side++) {
    const fields=ruleInputs(side);
    for(const [i,field] of fields.entries()) {
      const mode=ruleInputMode(field).value,value=field.value.trim();
      if(aggregate&&mode!=="exact") {
        el("ruleFeedback").textContent="范围汇总的每个成员须使用精确名称。";
        field.focus();return;
      }
      let member;
      try{member=normalizeRuleMember(side,mode==="exact"?value:{mode,value});}
      catch{
        el("ruleFeedback").textContent=SCOPES[side]+" 第 "+(i+1)+" 项正则表达式无效。";
        field.focus();return;
      }
      if(!member) {
        el("ruleFeedback").textContent=SCOPES[side]+" 第 "+(i+1)+" 项请输入有效的算子名称或匹配模式。";
        field.focus();return;
      }
      selections[side].push(member);
      streams[side].push(field.parentElement.querySelector(".rule-streams").value.split(",")
        .map(part=>part.trim()).filter(Boolean).join(","));
    }
  }
  const [h,n]=selections;
  const scope=el("ruleScope").value, limited=scope==="range";
  if(limited&&state.ranges.some(r=>!r)){
    el("ruleFeedback").textContent="请先在 "+SCOPES[0]+" 和 "+SCOPES[1]+" 各圈定一个范围。";return;
  }
  const window=limited?SCOPES.map((_,s)=>windowsFor(s).map(r=>r.slice())):
    scope==="saved"?userRules[editingRule]?.window??null:null;
  if(aggregate&&!window) {
    el("ruleFeedback").textContent="请为范围汇总选择双侧圈选。";return;
  }
  const row=aggregate?{h,n,window,aggregate,streams}:{h,n,window};
  if(editingRule!==null) {
    const original=userRules[editingRule];
    if(Boolean(original.aggregate)===aggregate&&window&&original.presetId&&
       JSON.stringify([h,n])===JSON.stringify([original.h,original.n]))
      row.presetId=original.presetId;
    userRules[editingRule]=row;
    resetRuleEditor();
  } else {
    const duplicate=userRules.findIndex(r=>JSON.stringify([r.h,r.n,r.streams])===JSON.stringify([h,n,row.streams])&&
      JSON.stringify(ruleWindows(r))===JSON.stringify(ruleWindows(row)));
    if(duplicate>=0)userRules.splice(duplicate,1);
    userRules.push(row);
  }
  const persistent=savedRules();
  rebuildRules();
  el("ruleFeedback").textContent=persistent?"已保存到此浏览器。":"已生效。此浏览器当前无法保存本地规则。";
}
function traceCategory(e) {
  return e[6]?"event wait":TRACKS[e[3]];
}
function statKey(side, id) {
  const d=sides[side], e=d.events[id], comm=d.collectives[id];
  const name=familyNames[side][e[2]];
  if(comm) {
    const group=comm[0];
    const purpose=data.collectiveLabels?.[group]?.[comm[1]]??data.collectiveLabels?.[group]?.label??
      (data.collectiveGroupLabels?.[group.slice(0,8)]??group.slice(0,8));
    return name+" · "+purpose;
  }
  if(side===0&&d.labels[id])return name+" · "+d.labels[id];
  return name;
}
function statLabel(side,id) {
  const family=familyNames[side][sides[side].events[id][2]];
  return eventDisplay(side,id)+statKey(side,id).slice(family.length);
}
function windowDurations(side,windows) {
  const times=new Map(), offset=state.offset[side];
  const events=sides[side].events;
  for(const [a,b] of windows) {
    for(const id of available(side,a-offset,b-offset)) {
      const e=events[id];
      const ns=Math.min(b,e[1])-Math.max(a,e[0]);
      if(ns>0)times.set(id,(times.get(id)??0)+ns);
    }
  }
  return times;
}
function clippedDuration(start,end,windows) {
  return windows.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(end,b)-Math.max(start,a)),0);
}
function intersectWindows(left,right) {
  return mergeWindows(left.flatMap(([a,b])=>right.map(([x,y])=>[Math.max(a,x),Math.min(b,y)])
    .filter(([start,end])=>start<end)));
}
function spanIndex(spans) {
  const windows=mergeWindows(spans);
  return {windows,ends:windows.map(([,end])=>end)};
}
function isMemcpy(device,event) {
  const name=device.names[event[2]];
  return event[3]===3&&(name==="MEMCPY_ASYNC"||name.startsWith("Memcpy "));
}
function makeTimelineMasks(device,side) {
  const main=[],compute=[],noncopy=[];
  for(const event of device.events) {
    if(event[6])continue;
    const span=event.slice(0,2);
    if(event[3]===0) {
      compute.push(span);
      if(event[4]===timelineEvidence.streams[side])main.push(span);
    }
    if(!isMemcpy(device,event))noncopy.push(span);
  }
  return {main:spanIndex(main),compute:spanIndex(compute),noncopy:spanIndex(noncopy),cache:[]};
}
function splitCoverage(start,end,index,on,off,output) {
  const {windows,ends}=index;
  for(let i=lower(ends,start);i<windows.length&&windows[i][0]<end;i++) {
    const [a,b]=windows[i];
    if(b<=start)continue;
    if(start<a)output.push([off,start,a]);
    output.push([on,Math.max(start,a),Math.min(b,end)]);
    start=Math.max(start,b);
    if(start>=end)return;
  }
  if(start<end)output.push([off,start,end]);
}
function timelineParts(side,id) {
  const device=sides[side], masks=timelineMasks[side], event=device.events[id];
  if(masks.cache[id])return masks.cache[id];
  const [start,end,,track,stream]=event, pieces=[];
  if(event[6])pieces.push(["free",start,end]);
  else if(track===0) {
    if(stream===timelineEvidence.streams[side])pieces.push(["main",start,end]);
    else splitCoverage(start,end,masks.main,"computeCovered","parallel",pieces);
  } else if(track===1||track===2) {
    splitCoverage(start,end,masks.compute,"commCovered","comm",pieces);
  } else if(isMemcpy(device,event)) {
    // When a copy span meets both criteria, the host evidence takes priority.
    const hostParts=timelineEvidence.copyHost[side][id]??[];
    let cursor=start;
    for(const [a,b] of hostParts) {
      if(cursor<a)splitCoverage(cursor,a,masks.noncopy,"copyOther","copySolo",pieces);
      pieces.push(["copyHost",a,b]);
      cursor=b;
    }
    if(cursor<end)splitCoverage(cursor,end,masks.noncopy,"copyOther","copySolo",pieces);
  } else pieces.push(["other",start,end]);
  return masks.cache[id]=pieces;
}
function kernelImplementation(side,id) {
  const event=sides[side].events[id];
  if(!tritonNames||event[6])return "none";
  return tritonNames[side].has(event[2])?"triton":"other";
}
function addTimelineCall(row,side,ids,windows,mode="event",memberLabel=null) {
  if(!timelineMasks)return;
  const slices=new Map();
  function append(kind,implementation,a,b,communicationId=null) {
    for(const [lo,hi] of windows) {
      const start=Math.max(a,lo),end=Math.min(b,hi);
      if(start>=end)continue;
      if(!slices.has(kind))slices.set(kind,new Map());
      const group=slices.get(kind);
      if(!group.has(implementation))group.set(implementation,{spans:[],communication:new Set()});
      const slice=group.get(implementation);
      slice.spans.push([start,end]);
      if(communicationId!==null)slice.communication.add(communicationId);
    }
  }
  for(const id of ids) {
    const implementation=kernelImplementation(side,id);
    const isComm=communicationBandwidth&&[1,2].includes(sides[side].events[id][3]);
    for(const [kind,a,b] of timelineParts(side,id))append(kind,implementation,a,b,isComm?id:null);
  }
  if(mode==="span"&&ids.length>1) {
    const device=sides[side];
    const ordered=mergeWindows(ids.map(id=>device.events[id].slice(0,2)));
    for(let i=1;i<ordered.length;i++)append("gap","none",ordered[i-1][1],ordered[i][0]);
  }
  row.timeline??=new Map();
  for(const [kind,implementations] of slices) {
    if(!row.timeline.has(kind))row.timeline.set(kind,new Map());
    const group=row.timeline.get(kind);
    for(const [implementation,{spans,communication}] of implementations) {
      if(!group.has(implementation))group.set(implementation,{calls:0,ns:0,spans:[],members:new Map()});
      const slice=group.get(implementation);
      if(communication.size) {
        slice.communication??=new Set();
        for(const id of communication)slice.communication.add(id);
      }
      const normalized=mode==="span"&&spans.length>1?mergeWindows(spans):spans;
      const sum=normalized.reduce((total,[a,b])=>total+b-a,0);
      slice.calls++;
      slice.ns+=sum;
      for(const span of normalized)slice.spans.push(span);
      if(memberLabel) {
        const member=slice.members.get(memberLabel)??{label:memberLabel,calls:0,ns:0};
        member.calls++;
        member.ns+=sum;
        slice.members.set(memberLabel,member);
      }
    }
  }
}
function combinationMetrics(side,ids,windows) {
  const ranges=ids.map(id=>sides[side].events[id].slice(0,2));
  const union=mergeWindows(ranges);
  const start=union[0][0],end=union.at(-1)[1];
  const selection=windows??[[start,end]];
  const parts=ranges.map(([a,b])=>clippedDuration(a,b,selection));
  const kernel=parts.reduce((sum,part)=>sum+part,0);
  const ns=clippedDuration(start,end,selection);
  const covered=union.reduce((sum,[a,b])=>sum+clippedDuration(a,b,selection),0);
  return {ns,parts,kernel,gap:ns-covered,overlap:kernel-covered};
}
function inScopeCombinations(windows,showCandidates) {
  const groups=[];
  for(let pair=0;pair<data.pairs.length;pair++) {
    const [hs,ns,q,,ruleIndex]=data.pairs[pair];
    const rule=ruleIndex==null?null:userRules[ruleIndex];
    if((!rule&&hs.length===1&&ns.length===1)||(q===2&&!showCandidates)||!activeMatch(pair))continue;
    const ids=[hs,ns];
    const metrics=ids.map((events,side)=>combinationMetrics(side,events,windows[side]));
    if(metrics.some(value=>value.ns>0))groups.push({
      ids,metrics,rule,key:rule?ruleStatKey(rule):
        "\0组合:"+JSON.stringify(ids.map((events,side)=>events.map(id=>statKey(side,id))))
    });
  }
  return groups;
}
function summarize(side, windows, combinations) {
  const byName=new Map(), byId=new Map();
  const durations=windowDurations(side,windows);
  let eventCount=0;
  for(const id of durations.keys())if(!sides[side].events[id][6])eventCount++;
  function makeRow(key,label,track) {
    if(!byName.has(key))byName.set(key,{key,label,track,calls:0,ns:0,shapes:new Map(),rawNames:new Set()});
    return byName.get(key);
  }
  function addEvidence(row,id,part="",includeRaw=false) {
    const raw=names(side,id);
    if(includeRaw||eventDisplay(side,id)!==raw)row.rawNames.add(raw);
    const shape=shapeCaption(side,id);
    if(shape) {
      const label=part+shape;
      row.shapes.set(label,(row.shapes.get(label)??0)+1);
    }
    byId.set(id,row.key);
  }
  for(const group of aggregateGroups) {
    const selection=intersectWindows(windows,group.windows[side]);
    const parts=[], spans=[];
    const members=group.parts[side].map(({ids,label})=>{
      const items=[];
      for(const id of ids) {
        const range=sides[side].events[id].slice(0,2);
        const ns=clippedDuration(...range,selection);
        if(ns>0){items.push([id,ns]);spans.push(range);}
      }
      return {label,items};
    });
    if(!spans.length)continue;
    const row=makeRow(group.key,members.map(part=>part.label).join(" + "),"范围汇总");
    for(const {label,items} of members) {
      parts.push({label,calls:items.length,ns:items.reduce((sum,[,ns])=>sum+ns,0)});
      for(const [id] of items) {
        addEvidence(row,id,label+" · ",true);
        addTimelineCall(row,side,[id],selection,"event",label);
        durations.delete(id);
      }
    }
    row.aggregateParts=parts;
    row.aggregateTitle=group.preset?.title;
    row.aggregateEvidence=group.preset?.evidence;
    row.calls=parts.reduce((sum,part)=>sum+part.calls,0);
    row.ns=mergeWindows(spans).reduce((sum,range)=>sum+clippedDuration(...range,selection),0);
  }
  function addGroup(ids,metrics,key,rule,residual=false) {
    if(metrics.ns===0)return;
    const sequence=rule?[rule.h,rule.n][side]:null;
    const labels=ids.map((id,i)=>sequence?ruleMemberLabel(side,sequence[i]):statLabel(side,id));
    const row=makeRow(key,labels.join(" + 核间间隔 + "),traceCategory(sides[side].events[ids[0]]));
    if(rule?.presetId)row.aggregateTitle=data.ruleSubsets[rule.presetId].title;
    row.ns+=metrics.ns;row.calls++;row.combination=true;
    addTimelineCall(row,side,ids,windows,"span");
    row.ruleMatched=Boolean(rule)&&!residual;
    row.ruleResidual=residual;
    if(rule&&singleSideRegex(rule))row.regexRule=rule;
    row.showRawMembers=residual||Boolean(sequence?.some(isPattern));
    const combined=ids.length>1;
    if(combined) {
      row.gap=(row.gap??0)+metrics.gap;row.kernel=(row.kernel??0)+metrics.kernel;
      row.overlap=(row.overlap??0)+metrics.overlap;
      row.parts??=labels.map(label=>({label,ns:0,calls:0}));
    }
    ids.forEach((id,i)=>{
      const interval=metrics.parts[i];
      if(interval>0) {
        if(combined) {
          row.parts[i].ns+=interval;row.parts[i].calls++;
        }
        addEvidence(row,id,combined?eventDisplay(side,id)+" · ":"",row.showRawMembers);
      }
      byId.set(id,key);
      durations.delete(id);
    });
  }
  for(const {ids,metrics,key,rule} of combinations)addGroup(ids[side],metrics[side],key,rule);
  if(windows.length) {
    const assigned=new Set(), showCandidates=el("candidates").checked;
    for(const {rule,remainders} of regexRemainders) {
      const key=ruleStatKey(rule)+"\0未配对";
      for(const ids of remainders[side]) {
        if(ids.some(id=>{
          if(assigned.has(id))return true;
          const pair=pairMaps[side][id];
          return pair>=0&&activeMatch(pair)&&(showCandidates||data.pairs[pair][2]!==2);
        }))continue;
        const metrics=combinationMetrics(side,ids,windows);
        if(metrics.ns===0)continue;
        addGroup(ids,metrics,key,rule,true);
        ids.forEach(id=>assigned.add(id));
      }
    }
  }
  for(const [id,interval] of durations) {
    const key=statKey(side,id);
    const row=makeRow(key,statLabel(side,id),traceCategory(sides[side].events[id]));
    row.ns+=interval;row.calls++;
    addEvidence(row,id);
    addTimelineCall(row,side,[id],windows);
  }
  return {byName,byId,eventCount};
}
function groupRows(tables) {
  const parent=new Map();
  const usenames=tables.map((v,s)=>[...v.byName.values()].map(r=>{
    const id=s+"\0"+r.key;parent.set(id,id);return [id,s,r];
  }));
  function head(id) {
    let root=id;
    while(parent.get(root)!==root)root=parent.get(root);
    while(parent.get(id)!==id){const i=parent.get(id);parent.set(id,root);id=i;}
    return root;
  }
  function join(a,b) {
    if(!parent.has(a)||!parent.has(b))return;
    const root=head(a);parent.set(head(b),root);
  }
  const checks=[];
  for(let id=0;id<data.pairs.length;id++) {
    if(!activeMatch(id))continue;
    const [hs,ns,q]=data.pairs[id];
    if(q===2&&!el("candidates").checked)continue;
    const keys=[hs,ns].map((events,side)=>tables[side].byId.get(events[0]));
    if(keys.some(key=>key===undefined))continue;
    checks.push([keys[0],hs,ns]);
    join("0\0"+keys[0],"1\0"+keys[1]);
  }
  for(const [key,row] of tables[0].byName) {
    if(key==="event wait"){join("0\0"+key,"1\0"+key);continue;}
    if(tables[1].byName.has(key))join("0\0"+key,"1\0"+key);
  }
  const map=new Map();
  for(const [id,side,row] of usenames.flat()) {
    const root=head(id);
    if(!map.has(root))map.set(root,[[],[]]);
    map.get(root)[side].push(row);
  }
  const byRoot=new Map();
  for(const [key,hs,ns] of checks) {
    const root=head("0\0"+key);
    if(!byRoot.has(root))byRoot.set(root,new Map());
    addCheck(byRoot.get(root),compareGroupShapes(hs,ns));
  }
  const sum=(a,k)=>a.reduce((v,r)=>v+r[k],0);
  const rows=[...map].map(([key,lists])=>{
    const first=lists[0][0]??lists[1][0];
    return {lists,time:lists.map(a=>sum(a,"ns")),calls:lists.map(a=>sum(a,"calls")),
      shape:byRoot.get(key),regexRule:first.regexRule,residual:Boolean(first.ruleResidual)};
  });
  return orderComparisonRows(rows);
}
function emptyRegexRow(rule,residual) {
  const lists=[rule.h,rule.n].map((sequence,side)=>[{
    key:ruleStatKey(rule),label:sequence.map(member=>ruleMemberLabel(side,member)).join(" + "),
    rawNames:new Set(),shapes:new Map(),ruleMatched:!residual,ruleResidual:residual,combination:true
  }]);
  return {lists,time:[0,0],calls:[0,0],regexRule:rule,residual};
}
function orderComparisonRows(rows) {
  const regexGroups=new Map(), groups=[];
  for(const row of rows) {
    if(!row.regexRule){groups.push([row]);continue;}
    const key=ruleStatKey(row.regexRule);
    row.regexKey=key;
    if(!regexGroups.has(key))regexGroups.set(key,[null,null]);
    regexGroups.get(key)[row.residual?1:0]=row;
  }
  for(const [key,pair] of regexGroups) {
    const rule=(pair[0]??pair[1]).regexRule;
    groups.push(pair.map((row,i)=>row??{...emptyRegexRow(rule,i===1),regexKey:key}));
  }
  const largest=group=>Math.max(...group.flatMap(row=>row.time));
  return groups.sort((a,b)=>largest(b)-largest(a)).flat();
}
function splitTimelineRows(rows) {
  if(!timelineMasks)return rows;
  const coveredNs=spans=>mergeWindows(spans).reduce((total,[a,b])=>total+b-a,0);
  return rows.flatMap(row=>{
    const available=new Set(row.lists.flatMap(items=>items.flatMap(item=>[...item.timeline?.keys()??[]])));
    if(!available.size)return [{...row,timelineKind:null,impact:[null,null],implementations:[null,null]}];
    return Object.keys(TIMELINE_CLASSES).filter(kind=>available.has(kind)).flatMap(kind=>{
      const sideTypes=row.lists.map(items=>new Set(items.flatMap(item=>[...item.timeline?.get(kind)?.keys()??[]])));
      const mixed=sideTypes.some(types=>types.size>1);
      // A confirmed cross-platform pair can have a different implementation on each side.
      const pairings=mixed?["triton","other","none"].filter(type=>sideTypes.some(types=>types.has(type)))
        .map(type=>sideTypes.map(types=>types.has(type)?type:null)):
        [sideTypes.map(types=>types.values().next().value??null)];
      return pairings.map(implementations=>{
        const impacts=[[],[]];
        const communication=[new Set(),new Set()];
        const lists=row.lists.map((items,side)=>items.flatMap(item=>{
          const slice=item.timeline?.get(kind)?.get(implementations[side]);
          if(!slice) {
            if(row.regexKey&&!item.calls)return [item];
            return [];
          }
          for(const span of slice.spans)impacts[side].push(span);
          for(const id of slice.communication??[])communication[side].add(id);
          if(available.size===1&&!mixed)return [item];
          const ns=item.aggregateParts?coveredNs(slice.spans):slice.ns;
          return [{...item,label:slice.members.size?[...slice.members.keys()].join(" + "):item.label,
            ns,calls:slice.calls,timelineOrigin:item,timelineMembers:[...slice.members.values()],
            aggregateParts:null,parts:null}];
        }));
        const impact=impacts.map(spans=>!spans.length||TIMELINE_CLASSES[kind][1]===null?null:
          TIMELINE_CLASSES[kind][1]?coveredNs(spans):0);
        return {...row,lists,impact,timelineKind:kind,implementations,
          bandwidth:communicationBandwidth?communication.map(summarizeBandwidth):null,
          time:lists.map(items=>items.reduce((sum,item)=>sum+(item.ns??0),0)),
          calls:lists.map(items=>items.reduce((sum,item)=>sum+(item.calls??0),0))};
      });
    });
  });
}
const BANDWIDTH_BASIS={collective:"集合等效","ub-tensor":"UB 数据","ub-control":"UB 控制包"};
function summarizeBandwidth(ids,side) {
  const groups=new Map();
  let known=0;
  for(const id of ids) {
    const sample=communicationBandwidth[side][id];
    if(!sample)continue;
    const [bytes,basis,busy=0]=sample;
    const event=sides[side].events[id];
    if(!groups.has(basis))groups.set(basis,{basis,bytes:0,ns:0,busy:0,count:0});
    const group=groups.get(basis);
    group.bytes+=bytes;group.ns+=event[1]-event[0];group.busy+=busy;group.count++;
    known++;
  }
  return {eligible:ids.size,known,groups:[...groups.values()]};
}
function formatTraffic(bytes) {
  if(bytes>=1e9)return (bytes/1e9).toFixed(3)+" GB";
  if(bytes>=1e6)return (bytes/1e6).toFixed(3)+" MB";
  if(bytes>=1e3)return (bytes/1e3).toFixed(3)+" kB";
  return bytes+" B";
}
function formatRate(bytes,ns) {
  return (bytes/ns).toLocaleString("en-US",{maximumFractionDigits:bytes/ns<0.01?6:2})+" GB/s";
}
function bandwidthCell(tr,row) {
  const cell=node(tr,"td","","timeline-bandwidth");
  if(!row.bandwidth?.some(entry=>entry.eligible)) {
    cell.textContent="—";
    return;
  }
  row.bandwidth.forEach((entry,side)=>{
    const line=node(cell,"div",SCOPES[side]+" ");
    if(!entry.known) {
      node(line,"span",entry.eligible?"缺字节数据":"—","small");
      return;
    }
    for(const {basis,bytes,ns,busy,count} of entry.groups) {
      const text=formatTraffic(bytes)+" / "+formatRate(bytes,ns);
      node(line,"span",text).title=BANDWIDTH_BASIS[basis]+" · "+count+" 次完整调用 · "+formDur(ns);
      if(busy)node(line,"div","其中传输 "+formatRate(bytes,busy),"smallStat").title=BANDWIDTH_BASIS[basis]+" · "+formDur(busy);
    }
    if(entry.known<entry.eligible)node(line,"div",entry.known+" / "+entry.eligible+" 个核有字节","smallStat");
  });
}
function statsCell(tr,rows) {
  const c=node(tr,"td","","stat-names");
  if(!rows.length){c.textContent="—";return;}
  for(const row of rows) {
    const line=node(c,"div",row.label,"stat-name");
    const originals=[...row.rawNames];
    line.title=originals.length?originals.slice(0,6).join("\n")+(originals.length>6?"\n… "+originals.length+" 个原始名称":""):row.key;
    if(rows.length>1)node(c,"span",row.calls.toLocaleString("zh-CN")+" 次 · "+formDur(row.ns),"smallStat");
    if(row.ruleResidual)node(c,"div","本规则未配对的调用","smallStat");
    if(row.aggregateTitle)node(c,"div",row.aggregateTitle,"smallStat");
    if(row.timelineOrigin) {
      const base=row.timelineOrigin;
      const details=node(c,"details","","shape-variants");
      node(details,"summary","查看原匹配统计");
      node(details,"div",base.calls.toLocaleString("zh-CN")+" 次 · "+formDur(base.ns));
      for(const part of base.aggregateParts??base.parts??[])
        node(details,"div",part.label+" · "+part.calls.toLocaleString("zh-CN")+" 次 · "+formDur(part.ns));
      if(base.parts)node(details,"div","原组合核间间隔 "+formDur(base.gap));
      for(const part of row.timelineMembers)
        node(details,"div","本类 · "+part.label+" · "+part.calls.toLocaleString("zh-CN")+" 次 · "+formDur(part.ns));
    } else if(row.aggregateParts) {
      node(c,"div","范围汇总 · 按成员执行区间并集计时","smallStat");
      const details=node(c,"details","","shape-variants");
      node(details,"summary","查看各核次数与累计耗时");
      for(const part of row.aggregateParts)node(details,"div",part.label+" · "+
        part.calls.toLocaleString("zh-CN")+" 次 · "+formDur(part.ns));
    } else if(row.parts) {
      node(c,"div",row.calls.toLocaleString("zh-CN")+" 组 · 首尾跨度 "+formDur(row.ns)+
        "（核 "+formDur(row.kernel)+" + 间隔 "+formDur(row.gap)+
        (row.overlap>0?" − 重叠 "+formDur(row.overlap):"")+"）","smallStat");
      const details=node(c,"details","","shape-variants");
      node(details,"summary","查看各核耗时");
      for(const part of row.parts)node(details,"div",part.label+" · "+part.calls.toLocaleString("zh-CN")+" 次 · "+formDur(part.ns));
    } else if(row.combination&&!row.ruleResidual) {
      node(c,"div",row.ruleMatched?"本规则已配对的调用":"已参与组合匹配的调用","smallStat");
    }
    if(row.showRawMembers&&originals.length) {
      const members=node(c,"details","","shape-variants");
      node(members,"summary","查看 "+originals.length+" 种"+(row.ruleResidual?"未配对":"已配对")+"算子名称");
      for(const raw of originals.sort())node(members,"div",raw);
    }
    addShapeVariants(c,row);
  }
}
function refreshRangeSummary() {
  const details=el("selectedWindows"), multi=Boolean(state.selectionWindows);
  details.hidden=!multi;details.replaceChildren();
  for(let s=0;s<2;s++) {
    const r=state.ranges[s], windows=windowsFor(s);
    timeInputs[s].forEach((e,i)=>{
      e.value=r?formatMs(r[i],6):"";e.disabled=multi;
    });
    const union=windows.reduce((sum,[a,b])=>sum+b-a,0);
    el("rangeSize"+s).textContent=r?formatMs(union,6)+" ms"+(multi?" · "+windows.length+" 段":""):"未圈选";
    if(multi) {
      const view=node(details,"details","");
      node(view,"summary",SCOPES[s]+" · "+windows.length+" 段原始坐标");
      for(const [a,b] of windows)node(view,"div",formatMs(a,6)+"–"+formatMs(b,6)+" ms");
    }
  }
  const windows=SCOPES.map((_,s)=>windowsFor(s));
  const combinations=inScopeCombinations(windows,el("candidates").checked);
  const tables=windows.map((selection,s)=>summarize(s,selection,combinations));
  state.summary=groupRows(tables);
  state.timelineSummary=splitTimelineRows(state.summary);
  el("scopeEventTotals").textContent=windows.some(selection=>selection.length)?
    tables.map(({eventCount},s)=>SCOPES[s]+" "+eventCount.toLocaleString("zh-CN")).join(" · ")+
    " 条圈内设备事件（含通信与搬运）":"";
  state.page=0;
  renderStats();
  if(el("catalogScope").value==="range")renderCatalog(true);
  eqRefresh();
}
// ---- 圈选统计与事件查询 ----
const EQ_SCOPES=Array.isArray(data.eventQuery?.scopes)&&data.eventQuery.scopes.length?
  data.eventQuery.scopes.map(scope=>({label:scope.label,tracks:scope.tracks})):[{label:"全部设备记录",tracks:[0,1,2,3]}];
const eq={mode:"summary",page:1,rows:[],timer:0};
const pct=(value,digits=1)=>value.toLocaleString("en-US",{minimumFractionDigits:digits,maximumFractionDigits:digits});
const ms=ns=>pct(ns/MS,3);
function mk(tag,text,cls="") {
  const element=document.createElement(tag);
  if(text!=null)element.textContent=text;
  if(cls)element.className=cls;
  return element;
}
function eqWindows(side) {
  const windows=windowsFor(side).slice();
  return windows.length?mergeWindows(windows):[data.traceRanges[side].slice()];
}
function eqSignature(side,id) {
  const event=sides[side].events[id], collective=sides[side].collectives[id];
  if((event[3]===1||event[3]===2)&&collective)
    return collective[3]+" ranks · "+collective[2]+" · "+pct(collective[4],0)+" 元素";
  const shape=shapeFor(side,id);
  if(!shape)return "";
  const input=shape[1]?fmtDims(shape[1]):"", output=shape[2]?fmtDims(shape[2]):"";
  return input||output?"输入 "+(input||"—")+" → 输出 "+(output||"—"):"";
}
function eqMatches(side,id,query) {
  if(!query)return true;
  const event=sides[side].events[id];
  return [sides[side].names[event[2]],eqSignature(side,id),String(event[4]),String(event[5])]
    .some(text=>text.toLowerCase().includes(query));
}
function eqCounts(side,windows,tracks,query) {
  const rows=new Map(), device=sides[side];
  for(let id=0;id<rawCounts[side];id++) {
    const event=device.events[id];
    if(!tracks.includes(event[3]))continue;
    const ns=clippedDuration(event[0],event[1],windows);
    if(ns<=0||!eqMatches(side,id,query))continue;
    const key=event[2]+":"+event[3];
    let row=rows.get(key);
    if(!row) {row={name:device.names[event[2]],track:event[3],n:0,ns:0,shaped:0,shapes:new Set()};rows.set(key,row);}
    row.n++;row.ns+=ns;
    const signature=eqSignature(side,id);
    if(signature) {row.shaped++;row.shapes.add(signature);}
  }
  return rows;
}
function eqShapeCell(a,b) {
  const cell=mk("td",null,"eq-shape");
  if(!a?.shapes.size||!b?.shapes.size) {
    cell.textContent="—";
    cell.title=!a||!b?"只有一侧有调用":"其中一侧缺少 Shape 或载荷记录";
    return cell;
  }
  const left=[...a.shapes].filter(x=>!b.shapes.has(x)), right=[...b.shapes].filter(x=>!a.shapes.has(x));
  const common=a.shapes.size-left.length, total=a.shapes.size+right.length;
  cell.title="共同签名 "+common+" / 并集 "+total+"；有记录的 "+SCOPES[0]+" 调用 "+a.shaped+" / "+a.n+
    "，"+SCOPES[1]+" "+b.shaped+" / "+b.n;
  if(!left.length&&!right.length) {cell.textContent="100%";return cell;}
  const details=mk("details",null,"eq-shape");
  details.append(mk("summary",pct(common/total*100)+"% · 有差异"));
  for(const [label,list] of [["仅 "+SCOPES[0],left],["仅 "+SCOPES[1],right]]) {
    if(!list.length)continue;
    details.append(mk("p",label+" · "+list.length+" 种"));
    const items=mk("ul");list.forEach(item=>items.append(mk("li",item)));details.append(items);
  }
  cell.append(details);
  return cell;
}
function eqRefresh() {
  eq.page=1;
  const windows=SCOPES.map((_,side)=>eqWindows(side));
  const query=el("eqSearch").value.trim().toLowerCase();
  const tracks=EQ_SCOPES[+el("eqScope").value].tracks;
  const events=eq.mode==="events";
  el("eqSideLabel").hidden=!events;
  el("eqSort").parentElement.hidden=events;
  const all=el("eqLimit").querySelector('option[value="0"]');
  all.disabled=events;all.hidden=events;
  if(events&&el("eqLimit").value==="0")el("eqLimit").value="50";
  el("eqSelection").textContent="统计范围："+windows.map((w,side)=>{
    const total=w.reduce((sum,[a,b])=>sum+b-a,0), picked=windowsFor(side).length;
    return SCOPES[side]+" "+(picked?picked+" 段圈选":"整步")+" · "+pct(total/1e9,3)+" s";
  }).join("；");
  if(events) {
    const side=+el("eqSide").value, device=sides[side];
    eq.rows=[];
    for(let id=0;id<rawCounts[side];id++) {
      const event=device.events[id];
      if(tracks.includes(event[3])&&clippedDuration(event[0],event[1],windows[side])>0&&eqMatches(side,id,query))
        eq.rows.push(id);
    }
    el("eqDefinition").textContent="逐条事件按设备开始时间排序，耗时为事件自身的时长。点击算子可在时间线上定位该事件。";
  } else {
    const [left,right]=SCOPES.map((_,side)=>eqCounts(side,windows[side],tracks,query));
    eq.rows=[...new Set([...left.keys(),...right.keys()])].map(key=>{
      const a=left.get(key), b=right.get(key);
      return {a,b,name:(a??b).name,track:(a??b).track,delta:(a?.ns??0)-(b?.ns??0)};
    });
    const sort=el("eqSort").value;
    const value=sort==="left"?row=>row.a?.ns??0:sort==="right"?row=>row.b?.ns??0:
      sort==="count"?row=>row.a?.n??0:row=>row.delta;
    eq.rows.sort((x,y)=>value(y)-value(x)||x.name.localeCompare(y.name));
    el("eqDefinition").textContent="耗时为各事件与圈选区间交集的累计值，未圈选的一侧按整步计。按算子名、泳道归并。耗时比采用整组累计。Shape / 载荷相同率为两侧共有签名数除以签名并集数：计算事件使用已记录的输入与输出 Shape，通信事件使用 rank 数、数据类型和元素数。点击差异可展开。";
  }
  eqRender();
}
function eqRender() {
  const events=eq.mode==="events";
  const limit=Number(el("eqLimit").value)||Math.max(1,eq.rows.length);
  const pages=Math.max(1,Math.ceil(eq.rows.length/limit));
  eq.page=Math.max(1,Math.min(pages,eq.page));
  el("eqPage").max=pages;el("eqPage").value=eq.page;
  el("eqPrev").disabled=eq.page<=1;el("eqNext").disabled=eq.page>=pages;
  el("eqPaging").textContent="共 "+eq.rows.length.toLocaleString("en-US")+" 行 · "+eq.page+" / "+pages+" 页";
  const heads=events?["原始算子","泳道","开始 ms","耗时 ms","流","ID","输入 → 输出"]:
    ["算子 / 泳道",SCOPES[0]+" 次数",SCOPES[0]+" ms",SCOPES[1]+" 次数",SCOPES[1]+" ms",
     SCOPES[0]+" − "+SCOPES[1]+" ms",SCOPES[0]+" / "+SCOPES[1],"Shape / 载荷相同率"];
  const head=mk("tr");heads.forEach(text=>head.append(mk("th",text)));el("eqHead").replaceChildren(head);
  const fragment=document.createDocumentFragment();
  for(const item of eq.rows.slice((eq.page-1)*limit,eq.page*limit)) {
    const tr=mk("tr");
    if(events) {
      const side=+el("eqSide").value, event=sides[side].events[item];
      const cell=mk("td"), button=mk("button",sides[side].names[event[2]],"kernel-choice");
      button.type="button";
      button.onclick=()=>{selectEvent(side,item);focus();};
      cell.append(button);
      tr.append(cell,mk("td",TRACKS[event[3]]),mk("td",ms(event[0]),"num"),mk("td",ms(event[1]-event[0]),"num"),
        mk("td",event[4]||"—","num"),mk("td",event[5]||"—","num"),mk("td",eqSignature(side,item)||"—"));
    } else {
      const {a,b,name,track,delta}=item;
      const num=(value,format)=>value==null?"—":format(value);
      tr.append(mk("td",name+" · "+TRACKS[track]),mk("td",num(a?.n,v=>v.toLocaleString("en-US")),"num"),
        mk("td",num(a?.ns,ms),"num"),mk("td",num(b?.n,v=>v.toLocaleString("en-US")),"num"),
        mk("td",num(b?.ns,ms),"num"),mk("td",(delta>0?"+":"")+ms(delta),"num"),
        mk("td",a?.ns&&b?.ns?pct(a.ns/b.ns*100)+"%":"—","num"),eqShapeCell(a,b));
    }
    fragment.append(tr);
  }
  el("eqBody").replaceChildren(fragment);
}
EQ_SCOPES.forEach((scope,index)=>{
  const option=mk("option",scope.label);option.value=index;el("eqScope").append(option);
});
el("eqScope").parentElement.hidden=EQ_SCOPES.length<2;
[0,1].forEach(side=>{el("eqSide").options[side].textContent=SCOPES[side];});
[["delta",SCOPES[0]+" − "+SCOPES[1]+" 耗时"],["left",SCOPES[0]+" 耗时"],["right",SCOPES[1]+" 耗时"],["count",SCOPES[0]+" 次数"]]
  .forEach(([value,label])=>{const option=mk("option",label);option.value=value;el("eqSort").append(option);});
function eqMode(events) {
  eq.mode=events?"events":"summary";
  el("eqSummary").setAttribute("aria-pressed",String(!events));
  el("eqEvents").setAttribute("aria-pressed",String(events));
  eqRefresh();
}
el("eqSummary").onclick=()=>eqMode(false);
el("eqEvents").onclick=()=>eqMode(true);
for(const id of ["eqScope","eqSide","eqSort"])el(id).onchange=()=>eqRefresh();
el("eqSearch").oninput=()=>{clearTimeout(eq.timer);eq.timer=setTimeout(eqRefresh,180);};
el("eqLimit").onchange=()=>{eq.page=1;eqRender();};
el("eqPage").onchange=()=>{eq.page=Number(el("eqPage").value)||1;eqRender();};
el("eqPrev").onclick=()=>{eq.page--;eqRender();};
el("eqNext").onclick=()=>{eq.page++;eqRender();};
function formDur(ns) {
  return Math.abs(ns)>=MS?(ns/MS).toFixed(4)+" ms":(ns/1000).toFixed(3)+" μs";
}
function durationRatio(h,dt) {
  return h>0&&dt>0?(h/dt*100).toFixed(2)+"%":"—";
}
function rowsPerPage(id,total) {
  const choice=el(id).value;
  return choice==="all"?Math.max(1,total):Number(choice);
}
let statsHeaderSort=null;
const statsHeaderFilters=new Map(), statsColumnButtons=new Map();
let openStatsColumn=null, statsHeaderMenu=null;

function statNames(row,side,raw=false) {
  return [...new Set(row.lists[side].flatMap(item=>[
    item.label,item.aggregateTitle,...(item.aggregateParts??[]).map(part=>part.label),
    ...(item.timelineMembers??[]).map(part=>part.label),...raw?item.rawNames:[]
  ]).filter(Boolean))];
}
function statTime(row,side) {
  return row.calls[side]?row.time[side]/MS:null;
}
function statHasPair(row) {
  return !row.residual&&row.calls.every(Boolean);
}
function statLargest(values) {
  const known=values.filter(Number.isFinite);
  return known.length?Math.max(...known):null;
}
function statsColumns() {
  const kernels=side=>({values:row=>statNames(row,side),search:row=>statNames(row,side,true)});
  const numeric=(read,unit="")=>({read,unit});
  const columns=[
    kernels(0),numeric(row=>row.calls[0]||null),numeric(row=>statTime(row,0),"ms"),
    kernels(1),numeric(row=>row.calls[1]||null),numeric(row=>statTime(row,1),"ms"),
    numeric(row=>statHasPair(row)?(row.time[1]-row.time[0])/MS:null,"ms"),
    numeric(row=>statHasPair(row)&&row.time[1]>0?row.time[0]/row.time[1]*100:null,"%"),
    {values:row=>[...(row.shape?.keys()??[])].map(key=>COMPARES[key][0])},
  ];
  if(timelineMasks) {
    columns.push({values:row=>[TIMELINE_CLASSES[row.timelineKind]?.[0]]},
      numeric(row=>statLargest((row.impact??[]).map(ns=>ns===null?null:ns/MS)),"ms · 两侧较大值"));
  }
  if(tritonNames)columns.push({values:row=>row.implementations.map(impl=>IMPLEMENTATION_LABELS[impl])});
  if(communicationBandwidth)columns.push(numeric(row=>statLargest((row.bandwidth??[]).flatMap(side=>
    side.groups.map(group=>group.bytes/group.ns))),"GB/s · 两侧最大完整调用有效带宽"));
  return columns;
}
function headerValues(column,row) {
  const values=column.values(row).filter(Boolean);
  return values.length?values:[""];
}
function compareStatValues(a,b,direction) {
  if(a===null||b===null)return Number(a===null)-Number(b===null);
  return direction*(typeof a==="number"?a-b:a.localeCompare(b,"zh-CN",{numeric:true}));
}
function applyStatsHeaders(rows) {
  let result=rows;
  const unionNames=el("statNameJoin").value==="union";
  const nameTests=[];
  for(const [column,rule] of statsHeaderFilters) {
    const matches=row=>{
      if(column.read) {
        const value=column.read(row);
        return value!==null&&value>=rule.min&&value<=rule.max;
      }
      const values=headerValues(column,row);
      return (!rule.chosen||values.some(v=>rule.chosen.has(v)))&&
        (!rule.regex||(column.search?.(row)??values).some(v=>rule.regex.test(v)));
    };
    if(unionNames&&column.search)nameTests.push(matches);
    else result=result.filter(matches);
  }
  if(nameTests.length)result=result.filter(row=>nameTests.some(matches=>matches(row)));
  if(!statsHeaderSort)return result;
  const {column,direction}=statsHeaderSort;
  const read=column.read??(row=>headerValues(column,row)[0]||null);
  return result.map(row=>({row,key:read(row)})).sort((a,b)=>compareStatValues(a.key,b.key,direction)).map(item=>item.row);
}
function closeStatsHeader(restoreFocus=false) {
  if(!openStatsColumn)return;
  const button=statsColumnButtons.get(openStatsColumn).button;
  button.setAttribute("aria-expanded","false");
  openStatsColumn=null;
  statsHeaderMenu.hidden=true;
  if(restoreFocus)button.focus();
}
function updateStatsHeader() {
  for(const [column,{th,button,icon}] of statsColumnButtons) {
    const sort=statsHeaderSort?.column===column?statsHeaderSort.direction:0;
    const filtered=statsHeaderFilters.has(column);
    if(sort)th.setAttribute("aria-sort",sort>0?"ascending":"descending");
    else th.removeAttribute("aria-sort");
    button.classList.toggle("filtered",filtered);
    icon.textContent=(sort>0?"↑":sort<0?"↓":"")+(filtered?"●":"▾");
  }
}
function openStatsHeader(column) {
  if(openStatsColumn===column){closeStatsHeader(true);return;}
  closeStatsHeader();
  const {th,button}=statsColumnButtons.get(column);
  openStatsColumn=column;
  button.setAttribute("aria-expanded","true");
  const menu=statsHeaderMenu, rule=statsHeaderFilters.get(column);
  menu.replaceChildren();
  menu.setAttribute("aria-label",column.label+"筛选");
  node(menu,"strong",column.label);
  const order=node(menu,"div","","stat-header-actions");
  for(const [label,direction] of [["升序",1],["降序",-1],["取消排序",0]]) {
    const action=node(order,"button",label);
    action.type="button";
    action.disabled=direction===0&&statsHeaderSort?.column!==column;
    action.onclick=()=>{
      statsHeaderSort=direction?{column,direction}:null;
      closeStatsHeader(true);refreshStatsFilters();
    };
  }
  let readFilter;
  if(column.read) {
    if(column.unit)node(menu,"p",column.unit);
    const fields=node(menu,"div","","stat-limit-labels");
    const limits=["最小值","最大值"].map((label,index)=>{
      const input=node(node(fields,"label",label),"input","");
      input.type="number";input.step="any";
      const value=index?rule?.max:rule?.min;
      if(Number.isFinite(value))input.value=String(value);
      return input;
    });
    readFilter=()=>{
      if(limits.some(input=>input.validity.badInput))throw Error("请输入有效数字。");
      const min=limits[0].value===""?-Infinity:limits[0].valueAsNumber;
      const max=limits[1].value===""?Infinity:limits[1].valueAsNumber;
      if(min>max)throw Error("最小值不能大于最大值。");
      return min===-Infinity&&max===Infinity?null:{min,max};
    };
  } else {
    let regexInput;
    if(column.search) {
      regexInput=node(node(menu,"label","名称正则（不区分大小写）"),"input","");
      regexInput.type="text";regexInput.placeholder="例如 ^nccl.*SendRecv";regexInput.value=rule?.pattern??"";
    }
    const exactSearch=node(node(menu,"label",column.search?"查找精确名称":"查找可选值"),"input","");
    exactSearch.type="search";exactSearch.placeholder="搜索勾选列表";
    const currentValues=statsScopeRows().flatMap(row=>headerValues(column,row));
    const values=[...new Set([...currentValues,...(rule?.chosen??[])])].sort((a,b)=>a.localeCompare(b,"zh-CN",{numeric:true}));
    const chosen=new Set(rule?.chosen??values);
    const allLabel=node(menu,"label","","stat-header-checkall");
    const all=node(allLabel,"input","");all.type="checkbox";
    node(allLabel,"span","全选当前列表");
    const checks=node(menu,"div","","stat-header-checks");
    let visible=[];
    function updateAll() {
      const count=visible.filter(v=>chosen.has(v)).length;
      all.checked=visible.length>0&&count===visible.length;
      all.indeterminate=count>0&&count<visible.length;
      all.disabled=!visible.length;
    }
    function drawChoices() {
      const query=exactSearch.value.toLowerCase().trim();
      visible=values.filter(value=>(value||"空白").toLowerCase().includes(query));
      const fragment=document.createDocumentFragment();
      for(const value of visible) {
        const label=node(fragment,"label","");
        const check=node(label,"input","");check.type="checkbox";check.value=value;check.checked=chosen.has(value);
        const caption=node(label,"span",value||"（空白）");caption.title=caption.textContent;
        check.onchange=()=>{if(check.checked)chosen.add(value);else chosen.delete(value);updateAll();};
      }
      if(!visible.length)node(fragment,"p","没有符合条件的可选值。");
      checks.replaceChildren(fragment);updateAll();
    }
    exactSearch.oninput=drawChoices;
    all.onchange=()=>{
      for(const value of visible)if(all.checked)chosen.add(value);else chosen.delete(value);
      drawChoices();
    };
    drawChoices();
    readFilter=()=>{
      const pattern=regexInput?.value.trim()??"";
      const regex=pattern?new RegExp(pattern,"i"):null;
      const candidates=exactSearch.value.trim()?visible:values;
      const selected=new Set(candidates.filter(value=>chosen.has(value)));
      const exact=selected.size<values.length?selected:null;
      return regex||exact?{pattern,regex,chosen:exact}:null;
    };
  }
  const error=node(menu,"p","");error.id="statHeaderError";error.setAttribute("role","alert");
  const actions=node(menu,"div","","stat-header-actions");
  const apply=node(actions,"button","应用筛选");apply.type="button";
  apply.onclick=()=>{
    try {
      const next=readFilter();
      if(next)statsHeaderFilters.set(column,next);else statsHeaderFilters.delete(column);
    } catch(cause) {
      error.textContent=cause instanceof SyntaxError?"正则表达式无效。请检查括号、转义和量词。":cause.message;
      return;
    }
    closeStatsHeader(true);refreshStatsFilters();
  };
  const clear=node(actions,"button","清除本列筛选");clear.type="button";clear.disabled=!rule;
  clear.onclick=()=>{
    statsHeaderFilters.delete(column);closeStatsHeader(true);refreshStatsFilters();
  };
  const cancel=node(actions,"button","关闭");cancel.type="button";cancel.onclick=()=>closeStatsHeader(true);
  menu.hidden=false;
  const anchor=th.getBoundingClientRect();
  const left=Math.max(8,Math.min(anchor.left,window.innerWidth-menu.offsetWidth-8));
  const top=Math.max(8,Math.min(anchor.bottom+4,window.innerHeight-menu.offsetHeight-8));
  menu.style.left=left+"px";menu.style.top=top+"px";
  menu.querySelector("input")?.focus({preventScroll:true});
}
function applyStaticLabels() {
  if(data.title)document.title=data.title;
  document.querySelectorAll("[data-side]").forEach(label=>{label.textContent=SCOPES[+label.dataset.side];});
  for(const side of [0,1])for(const id of ["start"+side,"end"+side])
    el(id).setAttribute("aria-label",SCOPES[side]+" 原始"+(id.startsWith("start")?"起点":"终点")+"毫秒");
  el("catalogSearch").placeholder="搜索 "+SCOPES[0]+" 或 "+SCOPES[1]+" 算子";
  canvas.setAttribute("aria-label",SCOPES[0]+" 与 "+SCOPES[1]+" 设备事件共用时间轴。滚轮缩放，拖动平移，Shift 加拖动圈选。");
  const origins=data.origins??[];
  el("sourceNote").textContent=data.sourceNote??"";
  el("sourceNote").hidden=!data.sourceNote;
  el("originNote").textContent=SCOPES[0]+" 原始事件时间相对于 "+(origins[0]??"采集起点")+"，"+
    SCOPES[1]+" 相对于 "+(origins[1]??"采集起点")+"。";
  const streams=timelineEvidence?.streams;
  el("mainStreamNote").textContent=streams?
    "计算主流为 "+SCOPES[0]+" stream "+streams[0]+"、"+SCOPES[1]+" stream "+streams[1]+"。":"";
  const optional=[[timelineEvidence,["thTimelineClass","thTimelineImpact"]],
    [tritonNames,["thImplementation"]],[communicationBandwidth,["thBandwidth"]]];
  for(const [present,ids] of optional)if(!present)for(const id of ids)el(id).hidden=true;
}
function initStatsHeaders() {
  const cols=[...el("statsBody").closest("table").tHead.rows[0].cells];
  statsHeaderMenu=node(document.body,"div","","stat-header-menu");
  statsHeaderMenu.id="statHeaderMenu";statsHeaderMenu.hidden=true;statsHeaderMenu.setAttribute("role","dialog");
  statsColumns().forEach((column,i)=>{
    const th=cols[i],label=th.textContent;
    column.label=label;
    th.textContent="";th.scope="col";
    const button=node(th,"button",label,"stat-column-button");button.type="button";
    button.setAttribute("aria-label",label+"的排序与筛选");button.setAttribute("aria-haspopup","dialog");
    button.setAttribute("aria-controls","statHeaderMenu");button.setAttribute("aria-expanded","false");
    const icon=node(button,"span","▾","stat-column-icon");icon.setAttribute("aria-hidden","true");
    statsColumnButtons.set(column,{th,button,icon});
    button.onclick=()=>openStatsHeader(column);
  });
  document.addEventListener("pointerdown",event=>{
    if(openStatsColumn&&!statsHeaderMenu.contains(event.target)&&!event.target.closest(".stat-column-button"))closeStatsHeader();
  });
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&openStatsColumn)closeStatsHeader(true);
    if(event.key==="Enter"&&openStatsColumn&&statsHeaderMenu.contains(event.target)&&event.target.type!=="checkbox"&&
      event.target.tagName==="INPUT"){event.preventDefault();statsHeaderMenu.querySelector(".stat-header-actions:last-child button").click();}
  });
  document.addEventListener("scroll",event=>{
    if(openStatsColumn&&!statsHeaderMenu.contains(event.target))closeStatsHeader();
  },true);
  window.addEventListener("resize",()=>closeStatsHeader());
}
function resetStatsFilters() {
  el("statNameJoin").value="intersection";
  statsHeaderFilters.clear();
  statsHeaderSort=null;
  closeStatsHeader();
}
function statsScopeRows() {
  const rows=state.timelineSummary;
  const query=state.focusName?.toLowerCase();
  if(!query)return rows;
  const matches=new Set(rows.filter(row=>row.lists.some(group=>group.some(value=>
    [value.key,value.label,value.aggregateTitle??"",...value.rawNames].some(label=>label.toLowerCase().includes(query))))));
  const regexKeys=new Set([...matches].map(row=>row.regexKey).filter(Boolean));
  return rows.filter(row=>matches.has(row)||regexKeys.has(row.regexKey));
}
function renderStats() {
  const b=el("statsBody");b.replaceChildren();
  const scopedRows=statsScopeRows(), rows=applyStatsHeaders(scopedRows);
  const pageSize=rowsPerPage("statPageSize",rows.length),pages=[];
  for(let start=0;start<rows.length;) {
    let end=Math.min(start+pageSize,rows.length);
    while(rows[end]?.regexKey&&rows[end].regexKey===rows[end-1].regexKey)end++;
    pages.push(rows.slice(start,end));
    start=end;
  }
  state.page=Math.max(0,Math.min(state.page,pages.length-1));
  const fragment=document.createDocumentFragment();
  for(const row of pages[state.page]??[]) {
    const tr=node(fragment,"tr","",row.residual?"rule-unpaired":"");
    statsCell(tr,row.lists[0]);
    for(const side of [0,1]) {
      if(side===1)statsCell(tr,row.lists[side]);
      node(tr,"td",row.calls[side]||row.regexKey?row.calls[side].toLocaleString("zh-CN"):"—");
      node(tr,"td",row.calls[side]?formDur(row.time[side]):"—");
    }
    node(tr,"td",!row.residual&&row.calls.every(Boolean)?(row.time[1]>=row.time[0]?"+":"")+formDur(row.time[1]-row.time[0]):"—");
    node(tr,"td",row.residual?"—":durationRatio(...row.time),"ratio");
    const shapeCell=node(tr,"td","");
    const aggregate=row.lists.flat().find(item=>item.aggregateParts||item.timelineOrigin?.aggregateParts);
    checkBadges(shapeCell,row.shape,!row.residual&&row.calls.every(Boolean)?
      (aggregate?(aggregate.aggregateEvidence??"按范围核对 · 批次粒度不同"):"无逐调用连线"):"—");
    if(timelineMasks) {
      node(tr,"td",TIMELINE_CLASSES[row.timelineKind]?.[0]??"—","timeline-class");
      const impact=node(tr,"td","","timeline-impact");
      row.impact.forEach((ns,side)=>node(impact,"div",SCOPES[side]+" "+(ns===null?"—":ns?formDur(ns):"0 ms")));
    }
    if(tritonNames) {
      const cell=node(tr,"td","","timeline-implementation");
      row.implementations.forEach((impl,side)=>{
        const line=node(cell,"div",SCOPES[side]+" ");
        node(line,"span",IMPLEMENTATION_LABELS[impl]??"—",impl==="triton"?"implementation-triton":"");
      });
    }
    if(communicationBandwidth)bandwidthCell(tr,row);
  }
  b.appendChild(fragment);
  const total=scopedRows.length;
  const pageInfo=pages.length>1?" · 第 "+(state.page+1)+" / "+pages.length+" 页":"";
  el("statsInfo").textContent=total?(statsHeaderFilters.size?"筛选 "+rows.length+" / "+total:total)+" 行"+pageInfo:
    state.ranges.some(Boolean)?"所选范围内没有事件。":"在任一侧拖动圈选，或选择模型流程。";
  updateStatsHeader();
  el("statPrev").disabled=state.page===0;
  el("statNext").disabled=state.page+1>=pages.length;
}
function useEnteredRange(side) {
  const fields=timeInputs[side];
  if(fields.some(field=>field.value.trim()===""))return;
  const [a,b]=fields.map(field=>Math.round(Number(field.value)*MS));
  if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<=a)return;
  const ranges=manualWindows();ranges[side]=[a,b];
  customRangeNote("手动圈选 · 时间框为两侧原始坐标。");
  setRanges(ranges,true);
}
function drawRanges() {
  for(let s=0;s<2;s++) {
    const d=state.drag;
    const regions=d?.kind==="range"&&d.side===s&&d.preview?[d.preview]:windowsFor(s);
    for(const [a,b] of regions) {
      const left=xAt(a-state.offset[s]),right=xAt(b-state.offset[s]),top=sideTop[s];
      ctx.fillStyle=s===0?"rgba(54,91,194,.12)":"rgba(4,123,113,.12)";
      ctx.fillRect(left,top,Math.max(1,right-left),125);
      ctx.strokeStyle=s===0?"#315cca":"#087d76";
      ctx.setLineDash([4,3]);ctx.lineWidth=1.25;ctx.strokeRect(left,top,Math.max(1,right-left),125);ctx.setLineDash([]);
    }
  }
}
function drawEventLabel(name, d, x, y, px, wait) {
  if(px<61)return;
  ctx.font="10px system-ui, sans-serif";
  const duration=formDur(d);
  const room=px-ctx.measureText(duration).width-15;
  if(room<12)return;
  let label=name;
  if(ctx.measureText(label).width>room) {
    let l=0,r=label.length;
    while(l<r){const m=Math.ceil((l+r)/2);
      if(ctx.measureText(label.slice(0,m)+"…").width<=room)l=m;else r=m-1;
    }
    label=label.slice(0,l)+"…";
  }
  ctx.fillStyle=wait?"#344964":"#ffffff";
  ctx.fillText(label,x+3,y+5.5);
  ctx.fillText(duration,x+px-ctx.measureText(duration).width-4,y+5.5);
}
function hover(ev) {
  const tooltip=el("eventHover");
  if(state.drag?.dragged||state.drag?.kind==="range"){tooltip.hidden=true;return;}
  const box=canvas.getBoundingClientRect(), x=ev.clientX-box.left,y=ev.clientY-box.top;
  const item=hit(x,y);
  if(!item){tooltip.hidden=true;return;}
  const [s,i]=item, e=sides[s].events[i];
  tooltip.hidden=false;
  tooltip.textContent=sides[s].name+" · "+eventDisplay(s,i)+" · "+formDur(e[1]-e[0])+
    " · "+formatMs(e[0],6)+" ms"+(e[6]?" · 设备事件之间的空隙":"");
  tooltip.style.left=Math.min(width()-12,x+12)+"px";
  tooltip.style.top=Math.max(0,y-13)+"px";
  tooltip.style.transform=x>width()*.65?"translate(-100%, -100%)":"translate(0,-100%)";
}

function gpuFamily(name) {
  const fa=name.match(/flash::(FlashAttn\w+|prepare_varlen_num_blocks_kernel)/);
  if(fa)return fa[1];
  if(name.includes("deep_ep::")) {
    const ep=name.match(/::((?:dispatch|combine)_\w+)/);
    if(ep)return "DeepEP "+ep[1];
  }
  if(name.includes("quackgemm"))return "Quack GEMM "+(name.match(/Gemm\w+Sm90/)?.[0]??"");
  if(name.includes("quackcross_entropy"))return name.includes("Backward")?"Quack CrossEntropyBackward":"Quack CrossEntropy";
  return null;
}
function kernelBase(name) {
  if(name.length<=75)return name;
  const prefix=name.replaceAll("(anonymous namespace)::","").split(/[<(]/,1)[0].trim();
  const base=prefix.split("::").at(-1)?.replace(/^(?:void|static) /,"")??name;
  return base.length>64?base.slice(0,61)+"…":base;
}
function buildAliases(names,families) {
  const bases=new Map(families.map((family,i)=>[family,family===names[i]?kernelBase(names[i]):family]));
  const totals=new Map(), seen=new Map(), labels=new Map();
  for(const base of bases.values())totals.set(base,(totals.get(base)??0)+1);
  for(const [family,base] of bases) {
    const index=(seen.get(base)??0)+1;seen.set(base,index);
    labels.set(family,totals.get(base)===1?base:base+" #"+index);
  }
  return families.map(family=>labels.get(family));
}
function npuDisplayNames(device) {
  const communication=new Set(device.events.filter(event=>event[3]===1).map(event=>event[2]));
  return device.names.map((name,id)=>{
    if(communication.has(id)&&name.startsWith("hcom_"))return name.replace(/_+\d+(?:_\d+)*$/,"");
    if(name.includes("kernel_FlashAttnGradKernel___call___"))return "FlashAttnGrad";
    return name;
  });
}
function eventDisplay(side,id) {
  return displayNames[side][sides[side].events[id][2]];
}
function shapeFor(side,id) {
  const d=sides[side];return d.shapeDefs[d.shapeIds[id]];
}
function fmtDims(dims) {
  return dims?dims.map(x=>x?"["+x.join("×")+"]":"—").join(" / "):"未记录";
}
function collectiveDims(side,id) {
  const m=sides[side].collectives[id];
  if(!m)return null;
  const [,op,dtype,ranks,n]=m;
  if(!Number.isInteger(ranks)||ranks<1||!Number.isInteger(n)||n<0)return null;
  if(op==="AllGather")return [op,ranks,n,n*ranks,dtype];
  if(op==="ReduceScatter")return [op,ranks,n*ranks,n,dtype];
  if(op==="AllReduce"||op==="Broadcast")return [op,ranks,n,n,dtype];
  if(op==="AllToAll"&&data.collectiveLabels?.[m[0]]?.AllToAll==="AP8 AllToAll")return [op,ranks,n,n,dtype];
  return null;
}
function commCaption(m) {
  const [,ranks,inputs,outputs,dtype]=m;
  return inputs.toLocaleString("en-US")+" → "+outputs.toLocaleString("en-US")+" 元素 · "+ranks+" ranks · "+dtype;
}
function shapeCaption(side,id) {
  const e=sides[side].events[id], comm=collectiveDims(side,id), shape=shapeFor(side,id);
  if(e[6])return "";
  if(comm) {
    const gpuInput=side===0&&shape?.[1]?.[0];
    return "通信规模 "+commCaption(comm)+(gpuInput?" · "+SCOPES[0]+" 宿主输入 ["+gpuInput.join("×")+"]":"");
  }
  if(!shape)return "Shape 未记录";
  const [source,inputs,outputs,owner]=shape;
  return (source==="host"?"关联宿主输入 · "+owner:"设备输入")+"  "+fmtDims(inputs)+
         (outputs?" · 设备输出  "+fmtDims(outputs):"");
}
const COMPARES={
  same:["输入维度一致","shape-ok"],
  partial:["可比部分一致","shape-ok"],
  different:["可比维度不同","shape-diff"],
  unknown:["资料不足","shape-unknown"],
};
function compareCall(g,ns,allowSingle=true) {
  const h=shapeFor(0,g);
  const gpuComm=collectiveDims(0,g);
  if(allowSingle&&gpuComm&&ns.length===1) {
    const npuComm=collectiveDims(1,ns[0]);
    if(npuComm&&gpuComm[0]===npuComm[0]) {
      const same=gpuComm[1]===npuComm[1]&&gpuComm[2]===npuComm[2]&&gpuComm[3]===npuComm[3];
      return [same?"partial":"different","通信元素数与组大小 · "+SCOPES[0]+" "+commCaption(gpuComm)+"；"+SCOPES[1]+" "+commCaption(npuComm)];
    }
  }
  if(h?.[0]==="host") {
    for(const n of ns) {
      const d=shapeFor(1,n), target=names(1,n), origin=names(0,g);
      if(!d||d[0]!=="device")continue;
      let left,right,label;
      if(h[3]==="_FusedDispatch"&&origin.includes("::dispatch_impl<")&&target==="MoeEpDispatch") {
        left=h[1]?.slice(0,3);right=d[1]?.slice(1,4);label="Dispatch 的激活、路由索引和权重";
      } else if(h[3]==="_DeepEPCombine"&&origin.includes("::combine_impl<")&&target==="MoeEpCombine") {
        left=h[1]?.slice(0,1);right=d[1]?.slice(1,2);label="Combine 专家输出输入张量";
      }
      const count=target==="MoeEpDispatch"?3:1;
      if(left?.length===count&&right?.length===count&&left.every(Boolean)&&right.every(Boolean))
        return [JSON.stringify(left)===JSON.stringify(right)?"partial":"different",
          label+" · "+SCOPES[0]+" "+fmtDims(left)+"；"+SCOPES[1]+" "+fmtDims(right)];
    }
  }
  if(allowSingle&&h?.[0]==="device"&&ns.length===1) {
    const d=shapeFor(1,ns[0]), a=h[1], b=d?.[1];
    if(d?.[0]==="device"&&a?.length&&b?.length&&a.every(Boolean)&&b.every(Boolean))
      return [JSON.stringify(a)===JSON.stringify(b)?"same":"different","按设备输入维度和顺序核对"];
  }
  const hasNpu=ns.some(id=>shapeFor(1,id));
  return ["unknown",h?.[0]==="host"&&hasNpu?
    (SCOPES[0]+" 为关联宿主算子输入，"+SCOPES[1]+" 为设备任务输入。现有记录无法确认同一张量。"):
    "缺少可对应的两侧输入维度。"];
}
function compareGroupShapes(hs,ns) {
  if(hs.length===1)return compareCall(hs[0],ns);
  const checks=hs.map(id=>compareCall(id,ns,false)).filter(([kind])=>kind!=="unknown");
  const check=checks.find(([kind])=>kind==="different")??checks[0];
  return check?[check[0],check[1]+"（仅比较已确认的成员张量）"]:
    ["unknown","组合两侧均可能有多核，可分别查看各成员 Shape。"];
}
function addCheck(totals,check) {
  const [key,example]=check;
  if(!totals.has(key))totals.set(key,{count:0,example});
  totals.get(key).count++;
}
function checkBadges(parent,totals,empty) {
  if(!totals?.size){node(parent,"span",empty,"small");return;}
  for(const [key,[label,css]] of Object.entries(COMPARES)) {
    const item=totals.get(key);
    if(item)node(parent,"span",label+" ×"+item.count,"shape-tag "+css).title=item.example;
  }
}
function addShapeVariants(parent,row) {
  if(!row.shapes.size)return;
  const box=node(parent,"details","","shape-variants");
  node(box,"summary",row.shapes.size===1?"查看 Shape":row.shapes.size+" 种 Shape 记录");
  box.addEventListener("toggle",()=>{
    if(!box.open||box.childElementCount>1)return;
    for(const [caption,calls] of [...row.shapes].sort((a,b)=>b[1]-a[1]))
      node(box,"div",caption+" · "+calls+" 次");
  });
}
function catalogData() {
  const limited=el("catalogScope").value==="range";
  const sets=sides.map((d,s)=>{
    const counts=new Map(), ids=new Set(), windows=limited?windowsFor(s):[];
    const candidates=windows.length?windowDurations(s,windows).keys():d.events.keys();
    for(const id of candidates) {
      const e=d.events[id];
      if(e[6])continue;
      const idx=familyIndices[s][e[2]];
      ids.add(id); counts.set(idx,(counts.get(idx)??0)+1);
    }
    return {counts,ids};
  });
  const paired=new Map(), covered=[new Map(),new Map()];
  for(const group of aggregateGroups) {
    const selected=group.ids.map((ids,side)=>ids.filter(id=>sets[side].ids.has(id)));
    if(selected.some(ids=>!ids.length))continue;
    const local=[new Map(),new Map()];
    selected.forEach((ids,side)=>ids.forEach(id=>{
      const idx=familyIndices[side][sides[side].events[id][2]];
      local[side].set(idx,(local[side].get(idx)??0)+1);
      covered[side].set(idx,(covered[side].get(idx)??0)+1);
    }));
    paired.set(group.key,{names:local.map(counts=>[...counts.keys()]),quality:3,
      qualities:new Set([3]),covered:local,shape:null,aggregate:true});
  }
  for(let id=0;id<data.pairs.length;id++) {
    if(!activeMatch(id))continue;
    const [hs,ns,q]=data.pairs[id];
    const selected=[hs,ns].map((ids,s)=>ids.filter(event=>sets[s].ids.has(event)));
    if(selected.some(ids=>!ids.length))continue;
    const members=selected.map((ids,s)=>ids.map(event=>familyIndices[s][sides[s].events[event][2]]));
    const key=JSON.stringify(members);
    if(!paired.has(key))paired.set(key,{
      names:members.map(ids=>[...new Set(ids)]),quality:q,qualities:new Set(),covered:[new Map(),new Map()],shape:new Map()
    });
    const row=paired.get(key);
    row.qualities.add(q);row.quality=row.qualities.has(3)?3:Math.min(...row.qualities);
    members.forEach((indices,s)=>{
      for(const idx of indices) {
        const local=row.covered[s];
        covered[s].set(idx,(covered[s].get(idx)??0)+1);
        local.set(idx,(local.get(idx)??0)+1);
      }
    });
    addCheck(row.shape,compareGroupShapes(hs,ns));
  }
  const rows=[...paired.values()].sort((a,b)=>(b.quality===3)-(a.quality===3)||
        a.quality-b.quality||displayNames[0][a.names[0][0]].localeCompare(displayNames[0][b.names[0][0]]));
  for(let side=0;side<2;side++) {
    for(const idx of [...sets[side].counts.keys()].sort((a,b)=>displayNames[side][a].localeCompare(displayNames[side][b]))) {
      const missing=sets[side].counts.get(idx)-(covered[side].get(idx)??0);
      if(missing<=0)continue;
      const sidesOfRow=[[],[]];sidesOfRow[side]=[idx];
      const local=[new Map(),new Map()];local[side].set(idx,missing);
      rows.push({names:sidesOfRow,quality:-1,covered:local,shape:null});
    }
  }
  return rows;
}
const CATALOG_STATUS=["已核对","通信组/序列","同序候选","手动匹配"];
function renderCatalog(reset=false) {
  if(reset) {
    state.catalog=catalogData();
    state.catalogPage=0;
  }
  const list=el("catalogBody"), query=el("catalogSearch").value.toLowerCase().trim(), kind=el("catalogKind").value;
  const rows=state.catalog.filter(row=>(kind!=="matched"||row.quality>=0)&&(kind!=="missing"||row.quality<0)&&
    (!query||row.names.some((ids,s)=>ids.some(i=>displayNames[s][i].toLowerCase().includes(query)||
      sides[s].names.some((name,j)=>familyIndices[s][j]===i&&name.toLowerCase().includes(query))))));
  const size=rowsPerPage("catalogPageSize",rows.length),pages=Math.max(1,Math.ceil(rows.length/size));
  state.catalogPage=Math.max(0,Math.min(state.catalogPage,pages-1));
  list.replaceChildren();
  const frag=document.createDocumentFragment();
  for(const row of rows.slice(state.catalogPage*size,(state.catalogPage+1)*size)) {
    const tr=node(frag,"tr","",row.quality<0?"match-missing":"");
    row.names.forEach((indices,s)=>{
      const cell=node(tr,"td","");
      if(!indices.length){cell.textContent="—";return;}
      for(const idx of indices) {
        const line=node(cell,"div","","catalog-kernel");
        const input=node(line,"button",displayNames[s][idx],"kernel-choice");
        input.type="button";input.title=sides[s].names[idx]+"\n点击填入规则";
        input.onclick=()=>setRuleInput(s,idx);
        node(line,"span",row.covered[s].get(idx)+" 次","small");
      }
      if(s===0||row.quality<0)node(cell,"span",row.quality<0?"未匹配":
        row.aggregate?"按范围汇总":
          [...row.qualities].sort().map(q=>CATALOG_STATUS[q]+(q===2&&!el("candidates").checked?"（未连线）":"")).join(" · "),
        "small catalog-status");
      if(s===0&&row.quality>=0)checkBadges(cell,row.shape,"");
    });
  }
  list.appendChild(frag);
  const missing=rows.filter(row=>row.quality<0).length;
  el("catalogInfo").textContent=rows.length+" 行 · 匹配 "+(rows.length-missing)+" · 未匹配 "+missing+
    (pages>1?" · 第 "+(state.catalogPage+1)+" / "+pages+" 页":"");
  el("catalogPrev").disabled=state.catalogPage===0;
  el("catalogNext").disabled=state.catalogPage+1>=pages;
}
function ruleInputs(side) {
  return [...el("ruleKernels"+side).querySelectorAll(".rule-name")];
}
function ruleInputMode(field) {
  return field.parentElement.querySelector("select");
}
function updateRuleInput(side,field) {
  const mode=ruleInputMode(field).value;
  if(mode==="exact")field.setAttribute("list",side===0?"hNames":"nNames");
  else field.removeAttribute("list");
  field.placeholder=mode==="exact"?"输入算子名或从清单选择":
    mode==="glob"?"例如 kernel_*":"例如 ^kernel_.*$";
  field.parentElement.querySelector(".rule-streams").hidden=el("ruleMethod").value!=="aggregate";
}
function appendRuleInput(side,removable=true) {
  const scope=SCOPES[side];
  const row=node(el("ruleKernels"+side),"div","","rule-member");
  const mode=node(row,"select","");
  mode.setAttribute("aria-label",scope+" 匹配方式");
  for(const [kind,label] of Object.entries(RULE_MODES))node(mode,"option",label).value=kind;
  const field=node(row,"input","","rule-name");
  field.type="text";field.required=true;field.autocomplete="off";
  field.setAttribute("aria-label",scope+" 算子名称或模式");
  const streams=node(row,"input","","rule-streams");
  streams.type="text";streams.placeholder="流号，逗号分隔";
  streams.setAttribute("aria-label",scope+" 流号，可选");
  mode.onchange=()=>updateRuleInput(side,field);
  updateRuleInput(side,field);
  if(removable) {
    const remove=node(row,"button","删除");
    remove.type="button";remove.setAttribute("aria-label","删除此 "+scope+" 核");
    remove.onclick=()=>{row.remove();el("addKernel"+side).focus();};
  }
  return field;
}
function setRuleInput(side,idx) {
  const label=displayNames[side][idx];
  const fields=ruleInputs(side);
  const field=fields.find(input=>!input.value.trim())??
    fields.find(input=>ruleInputMode(input).value==="exact"&&input.value===label)??appendRuleInput(side);
  ruleInputMode(field).value="exact";updateRuleInput(side,field);
  field.value=label;
  field.title=sides[side].names[idx];
  el("ruleFeedback").textContent="已填入 "+SCOPES[side]+" 算子。";
}

el("catalogSearch").oninput=()=>{state.catalogPage=0;renderCatalog();};
el("catalogKind").onchange=()=>{state.catalogPage=0;renderCatalog();};
el("catalogScope").onchange=()=>renderCatalog(true);
el("catalogPageSize").onchange=()=>{state.catalogPage=0;renderCatalog();};
el("catalogPrev").onclick=()=>{state.catalogPage--;renderCatalog();};
el("catalogNext").onclick=()=>{state.catalogPage++;renderCatalog();};
el("ruleForm").addEventListener("submit",addRule);
el("cancelRuleEdit").onclick=resetRuleEditor;
el("ruleMethod").onchange=()=>SCOPES.forEach((_,side)=>ruleInputs(side).forEach(field=>updateRuleInput(side,field)));
for(const shortcut of data.scopeShortcuts??[]){
  const kernel=String(shortcut.kernel??"");
  const button=node(el("scopeShortcuts"),"button",shortcut.label);
  button.type="button";
  button.onclick=()=>{
    const rule=userRules.find(r=>r.aggregate&&r.h.some(member=>member===kernel));
    if(!rule)return;
    resetStatsFilters();
    applyRuleWindow(rule,kernel);
    el("statNameJoin").scrollIntoView({block:"nearest"});
  };
}
document.querySelectorAll("[data-rule-preset]").forEach(button=>{
  button.onclick=()=>showPreset(userRules.find(rule=>rule.presetId===button.dataset.rulePreset));
});
SCOPES.forEach((_,side)=>{
  appendRuleInput(side,false);
  el("addKernel"+side).onclick=()=>appendRuleInput(side).focus();
});
el("useEvent").onclick=()=>{
  if(!state.selected)return;
  const [s,i]=state.selected;
  if(sides[s].events[i][6])return;
  setRuleInput(s,sides[s].events[i][2]);

};
applyStaticLabels();
initStatsHeaders();
function refreshStatsFilters() {
  state.page=0;
  renderStats();
}
el("statPageSize").onchange=refreshStatsFilters;
el("statNameJoin").onchange=refreshStatsFilters;
el("allOperators").onclick=()=>{
  resetStatsFilters();
  el("statPageSize").value="all";
  full();
};
el("statPrev").onclick=()=>{state.page=Math.max(0,state.page-1);renderStats();};
el("statNext").onclick=()=>{state.page++;renderStats();};
el("clearRanges").onclick=()=>{setRanges([null,null]);customRangeNote("");};
el("applyChecked").onclick=applyChecked;
el("clearChecked").onclick=()=>{
  for(const id of checked)phaseChecks.get(id).checked=false;
  checked.clear();updateChecked();
};
el("brushMode").onclick=()=>{
  state.brush=!state.brush;
  el("brushMode").setAttribute("aria-pressed",String(state.brush));
  canvas.classList.toggle("brush",state.brush);
};
timeInputs.forEach((pair,side)=>pair.forEach(e=>e.onchange=()=>useEnteredRange(side)));
canvas.addEventListener("pointerleave",()=>{el("eventHover").hidden=true;});
rebuildRules();
new ResizeObserver(schedule).observe(canvas);
restoreProfilePhases();
