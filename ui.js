export function mountDashboard(root, dashboardFetch, signal) {
"use strict";
const $ = id => root.querySelector("#"+id);
const loopback = ["127.0.0.1","localhost","[::1]"].includes(location.hostname);
if(location.hash.startsWith("#control="))history.replaceState(null,"",location.pathname+location.search);
const controlLabels={running:"调度已开启",pausing:"正在暂停",paused:"已暂停",resuming:"正在恢复",error:"操作未完成"};
let controlState=null,controlAction=null,controlMessage="",controlSeq=0,controlTimer;
function trainingSnapshotOnHold(){
  return controlState?.paused===true || ["pausing","resuming"].includes(controlState?.phase);
}
function paintControl(){
  const s=controlState;
  const canControl=s?.can_control===true;
  const transition=["pausing","resuming"].includes(s?.phase);
  $("control-pause").disabled=!canControl || Boolean(controlAction) || transition || s.phase==="paused";
  $("control-resume").disabled=!canControl || Boolean(controlAction) || transition || s.phase==="running";
  const label=controlAction?(controlAction==="pause"?"正在请求暂停…":"正在请求继续…"):controlLabels[s?.phase];
  $("control-status").textContent=label||"状态暂不可用";
  const detail=$("control-detail");
  const text=[controlMessage||s?.detail];
  if(trainingSnapshotOnHold())text.push("本机数据为暂停前最后一次采样。");
  detail.textContent=text.filter(Boolean).join(" ");
  detail.dataset.error=String(Boolean(controlMessage) || s?.phase==="error");
  detail.hidden=!detail.textContent;
}
function applyControl(info){
  if(!Object.hasOwn(controlLabels,info?.phase) || typeof info.paused!=="boolean" || typeof info.can_control!=="boolean")
    throw Error("控制状态暂不可用。");
  const previous=controlState;
  controlState=info;
  paintControl();
  if(state){displayFlow(state);paintWarnings(state);}
  clearTimeout(controlTimer);
  if(!signal.aborted && ["pausing","resuming"].includes(info.phase) && !document.hidden)controlTimer=setTimeout(()=>readControl(),1800);
  else if(previous && (previous.phase!==info.phase || previous.changed_at!==info.changed_at)){
    if(loading)refreshAfterLoad=true;
    else void refresh();
  }
}
async function readControl(keepMessage=false){
  if(controlAction)return;
  const seq=++controlSeq;
  try{
    const response=await dashboardFetch("/api/local-control",{cache:"no-store",mode:"same-origin",redirect:"error",signal:AbortSignal.timeout(18000)});
    if(!response.ok)throw Error();
    const info=await response.json();
    if(seq!==controlSeq)return;
    if(!keepMessage)controlMessage="";
    applyControl(info);
  }catch{
    if(seq!==controlSeq)return;
    controlState=null;
    controlMessage="无法读取本机控制状态，请点击“立即刷新”重试。";
    paintControl();
  }
}
async function changeControl(action){
  if(controlAction || !controlState?.can_control || $("control-"+action).disabled)return;
  ++controlSeq;
  clearTimeout(controlTimer);
  controlAction=action;
  if(state)displayFlow(state);
  controlMessage="";
  paintControl();
  try{
    const response=await dashboardFetch("/api/local-control",{method:"POST",cache:"no-store",mode:"same-origin",redirect:"error",
      headers:{"Content-Type":"application/json","X-AQMJ-Control":"1"},body:JSON.stringify({action}),signal:AbortSignal.timeout(30000)});
    const info=await response.json();
    if(!response.ok)throw Error(typeof info.error==="string"?info.error:"请求未成功，请刷新后重试。");
    controlAction=null;
    applyControl(info);
  }catch(error){
    controlAction=null;
    controlMessage=error.name==="TimeoutError"?"请求已超时，正在核对实际状态。":
      (error.name==="Error"?error.message:"连接中断，正在核对实际状态。");
    paintControl();
    await readControl(true);
  }
}
const num = v => typeof v === "number" && Number.isFinite(v);
const fmt = (v, digits=0) => num(v) ? v.toLocaleString("zh-CN", {minimumFractionDigits:digits, maximumFractionDigits:digits}) : "—";
const signed = (v, digits=2) => num(v) ? (v>0?"+":"")+fmt(v,digits) : "—";
const ci = (v,digits=2) => Array.isArray(v) && v.length===2 ? v.map(x=>fmt(x,digits)).join(" 至 ") : "—";
const phaseNames = {training:"更新权重",fitting:"更新权重",encoding:"编码样本",checking:"核对牌墙",collecting:"自对弈",rating:"实战评测",dev:"初评",confirm:"独立确认",waiting:"等待调度",finished:"已完成",complete:"数据已收齐",interrupted:"运行中断",receiving:"接收数据",importing:"导入数据",loading:"加载模型","self-exploration-data":"自对弈","self-exploration-fit":"更新权重","self-exploration-rating":"实战评测","joint-rating":"联合确认赛","joint-mortal-luckyj-rating":"联合确认赛"};
Object.assign(phaseNames, {"paired-actions":"备选动作同墙续打","parent-bootstrap":"起始父模型同墙选拔","parent-selection":"下一代父模型同墙选拔"});
const phaseName = v => phaseNames[v] || v || "等待记录";
const stamp = (v, day=false) => {
  const d=new Date(v || NaN);
  if (Number.isNaN(d.getTime())) return "暂无记录";
  const opts={hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false,timeZone:"Asia/Hong_Kong"};
  if(day) Object.assign(opts,{month:"2-digit",day:"2-digit"});
  return new Intl.DateTimeFormat("zh-CN",opts).format(d);
};
function el(tag,text,cls) { const n=document.createElement(tag); if(text!==undefined)n.textContent=text; if(cls)n.className=cls; return n; }
let state=null,page=0,loading=false,refreshAfterLoad=false;
const stepLabels={done:"已完成",active:"进行中",waiting:"等待中",pending:"待开始",skipped:"已跳过",paused:"已暂停",error:"待恢复",unknown:"待核实"};
function stageMode(data) {
  if(controlAction==="pause")return "pausing";
  if(controlAction==="resume")return "resuming";
  const reset=Date.parse(controlState?.changed_at),observed=Date.parse(data.control_changed_at),sample=Date.parse(data.scheduler_at);
  if(!num(observed) || (num(reset) && reset>=observed)){
    if(controlState?.phase==="pausing")return "pausing";
    if(controlState?.phase==="resuming")return "resuming";
    if(controlState?.paused)return "paused";
    if(controlState?.phase==="running" && num(reset) && (data.pipeline?.paused || !num(sample) || sample<reset))
      return Date.now()-reset<=180000?"resuming":"resume_overdue";
  }
  if(["paused","pausing","resuming","resume_overdue"].includes(data.scheduler_state))return data.scheduler_state;
  if(data.pipeline?.paused)return "paused";
  return "live";
}
function progressText(step) {
  if(!num(step.done))return num(step.total)&&step.total>0?"计划 "+fmt(step.total)+(step.unit?" "+step.unit:""):"";
  return fmt(step.done)+(num(step.total)&&step.total>0?" / "+fmt(step.total):"")+(step.unit?" "+step.unit:"");
}
function metric(box,label,value){
  const group=el("div");
  group.append(el("dt",label),el("dd",value));
  box.append(group);
}
function machineResources(sample,mode,fresh,gpu,generation,changed) {
  const box=$("machine-metrics"),time=$("machine-sample-time");
  box.replaceChildren();
  const last=Date.parse(gpu.window_at),age=Date.now()-last;
  const meanReady=fresh && num(generation) && gpu.window_generation===generation && num(gpu.mean_pct) &&
    num(age) && age>=-3000 && age<=95000 && num(gpu.window_span) && num(gpu.window_samples) &&
    (!num(changed)||last-gpu.window_span*1000>=changed);
  const note=$("machine-gpu-window"),notes=[];
  if(meanReady)notes.push("整卡 "+fmt(gpu.window_span)+" 秒均值 "+fmt(gpu.mean_pct,1)+"%（"+fmt(gpu.window_samples)+" 次采样）");
  if(num(gpu.target_pct))notes.push("GPU 目标 "+fmt(gpu.target_pct)+"%");
  note.textContent=notes.join(" · ");
  note.hidden=!notes.length;
  if(!fresh){
    time.textContent=mode==="paused"?"资源采样已暂停":mode==="pausing"?"正在暂停采样":mode==="resuming"?"等待恢复后的首次采样":mode==="resume_overdue"?"恢复后的资源采样已超时":
      sample?.state==="stale"?"采样已过期 · "+stamp(sample.sampled_at,true):"暂无当前资源采样";
    return;
  }
  time.textContent="整机采样 · "+stamp(sample.sampled_at);
  const card=sample.gpu_name||"GPU";
  metric(box,card.replace(/^NVIDIA (GeForce )?/,"")+" 整卡瞬时使用率",num(sample.gpu_utilization_pct)?fmt(sample.gpu_utilization_pct)+"%":"暂无读数");
  metric(box,"整卡显存",num(sample.gpu_memory_used_mib)&&num(sample.gpu_memory_total_mib)?
    fmt(sample.gpu_memory_used_mib/1024,1)+" / "+fmt(sample.gpu_memory_total_mib/1024,1)+" GiB":"暂无读数");
  metric(box,"整机 CPU 使用率",num(sample.machine_cpu_pct)?fmt(sample.machine_cpu_pct,1)+"%":"暂无读数");
}
function stepResourceText(row,sample,fresh) {
  if(row.state!=="active")return "";
  if(!fresh)return "等待当前步骤资源采样";
  const res=row.resource;
  if(!res)return sample.process_sample_available?"本次采样尚未匹配本步骤进程":"本次未取得进程采样";
  const parts=[];
  if(num(res.cpu_cores))parts.push("CPU 约 "+fmt(res.cpu_cores,2)+" 个逻辑核");
  if(num(res.gpu_processes))parts.push("GPU 计算进程 "+fmt(res.gpu_processes)+" 个");
  if(num(res.processes))parts.push("共 "+fmt(res.processes)+" 个进程"+(res.native_processes>0?"（含 "+fmt(res.native_processes)+" 个牌局裁判）":""));
  return parts.length?parts.join(" · "):"本次未取得进程读数";
}
function displayFlow(data) {
  const flow=data.pipeline||{},steps=Array.isArray(flow.steps)?flow.steps:[],mode=stageMode(data);
  const info=data.chow_risk,online=info?.active===true && info.mode==="online-v1";
  const stale=online && progressOverdue(info);
  const sample=flow.resource_sample||{},at=Date.parse(sample.sampled_at),changed=Date.parse(controlState?.changed_at);
  const age=Date.now()-at;
  const fresh=mode==="live" && sample.state==="fresh" && num(age) && age>=-3000 && age<=95000 && (!num(changed)||at>=changed);
  const active=new Set(flow.current_ids||[]),lead=$("flow-current"),list=$("step-list");
  const archived=plateauView(online && info,mode,stale);
  const study=upgradeView(online && info,mode,stale)||archived;
  const curr=study?[study]:steps.filter(step=>active.has(step.id));
  if(study)active.add(study.id);
  machineResources(sample,mode,fresh,data.gpu||{},flow.generation,changed);
  lead.replaceChildren();
  list.replaceChildren();
  const generation=study?"":flow.label?flow.label+" · ":num(flow.generation)?"S"+flow.generation+" · ":"";
  function effective(step){
    if(!active.has(step.id))return step.state;
    if(mode==="live")return stale && step.state==="active"?"unknown":step.state;
    return mode==="resume_overdue"?"unknown":mode==="resuming"?"resuming":mode==="pausing"?"pausing":"paused";
  }
  const labels={...stepLabels,pausing:"暂停中",resuming:"等待读数"};
  const completed=steps.filter(step=>step.state==="done").length;
  const skipped=steps.filter(step=>step.state==="skipped").length;
  $("online-flow").hidden=!online;
  $("step-list").hidden=online;
  $("steps-title").textContent="本代训练步骤";
  $("step-count").textContent=steps.length?"已完成 "+completed+" / "+steps.length+" 步"+(skipped?" · 跳过 "+skipped+" 步":""):"";
  $("flow-empty").hidden=online || steps.length>0;
  $("step-columns").hidden=online || !steps.length;
  if(!curr.length){
    const title=el("h2",generation+(!steps.length?"等待训练流程记录":completed+skipped===steps.length?"本代流程已结束":"等待读取当前步骤"));
    title.id="flow-title";lead.append(title);
  }
  curr.forEach((step,i)=>{
    const block=el("div",undefined,"current-step"),kind=effective(step);
    const head=el(i?"h3":"h2",generation+step.label);
    if(!i)head.id="flow-title";
    block.append(head);
    const meta=el("p",undefined,"current-meta");
    const phase=study?"专项进度":online?({online:"在线学习",evaluate:"独立评测"}[step.id]||"调度状态"):"第 "+(steps.indexOf(step)+1)+" / "+steps.length+" 步";
    meta.append(el("strong",labels[kind]||"待核实"),document.createTextNode(phase));
    const progress=progressText(step);
    if(progress)meta.append(document.createTextNode(" · "+progress));
    block.append(meta);
    if(num(step.done) && num(step.total) && step.total>0){
      const bar=el("progress");bar.max=step.total;bar.value=step.done;bar.setAttribute("aria-label",step.label+" · "+progress);block.append(bar);
    }
    const status=mode==="paused"?"训练已暂停，显示最近一次进度。":mode==="resuming"?"等待恢复后的调度记录。":mode==="resume_overdue"?"恢复后的首次调度采样已超时，显示最近一次进度。":mode==="pausing"?"正在停止本机训练进程。":step.detail;
    if(status)block.append(el("p",status,"current-detail"));
    if(stale && mode==="live")block.append(el("p","训练或评测进度超过三分钟未更新，显示上次核实的记录。","current-detail"));
    if(step.planned_resources)block.append(el("p","执行方式 · "+step.planned_resources,"step-plan"));
    if(mode==="live" && !data.chow_risk){
      const use=stepResourceText(step,sample,fresh);
      if(use)block.append(el("p","本步实测 · "+use,"step-use"));
    }
    lead.append(block);
  });
  if(online){onlineFlow(info,mode,stale);return;}
  selectedGeneration=null;
  steps.forEach((step,i)=>{
    const kind=effective(step),row=el("li");
    row.dataset.state=kind;
    if(active.has(step.id))row.setAttribute("aria-current","step");
    const name=el("div",undefined,"step-name");
    name.append(el("span",String(i+1).padStart(2,"0"),"step-number"),el("span",step.label));
    row.append(name,el("span",labels[kind]||"待核实","step-state"),
      el("span",progressText(step),"step-progress"),el("span",step.planned_resources||"","step-method"));
    list.append(row);
  });
}
function pairName(m,l){
  return num(m)&&num(l)?"Mortal S"+m+" + LuckyJ S"+l:"暂缺配对记录";
}
function jointOverview(j,playable){
  $("j-parent-label").textContent=j.locked?"本代冻结父模型":"计划使用的父模型";
  $("j-parents").textContent=j.parent_label||pairName(j.locked?j.mortal_parent:j.expected_mortal_parent,j.locked?j.luckyj_parent:j.expected_luckyj_parent);
  const targets=[j.fit_target,j.validation_target,j.test_target];
  const total=targets.every(num)?targets.reduce((a,b)=>a+b,0):null;
  if(j.same_dataset_verified) $("j-corpus").textContent="两项训练收据已核对";
  else if(j.corpus_ready) $("j-corpus").textContent="已封存，等待两项训练收据";
  else if(num(j.settled)) $("j-corpus").textContent="已收 "+fmt(j.settled)+(num(total)?" / "+fmt(total):"")+" 墙";
  else $("j-corpus").textContent="等待本代采集";
  $("j-splits").textContent=num(total)?"训练 "+fmt(j.fit_target)+" · 验证 "+fmt(j.validation_target)+" · 测试 "+fmt(j.test_target)+" 墙":"";
  $("j-playable").textContent=num(playable?.mortal_generation)&&num(playable?.luckyj_generation)?pairName(playable.mortal_generation,playable.luckyj_generation):"等待联合试玩验收";
}
function modelRecords(m,j){
  $("m-updates").textContent=num(j.mortal_steps)?fmt(j.mortal_steps)+" 步":m.generation===j.generation&&num(m.updates)?fmt(m.updates)+" 步":"—";
  $("l-roots").textContent=num(j.chow_opportunities)?fmt(j.chow_opportunities)+" 次":"—";
  $("l-updates").textContent=num(j.changed)?fmt(j.changed)+" 次":"—";
}
function luckyResults(l){
  const lanes=l.lanes||[],cur=lanes.at(-1)||{};
  const best=[...lanes].reverse().find(x=>x.public_fields?.confirm?.sealed)||cur;
  const base=best.generation===1?"同场 S0":"同场基础策略";
  $("l-result-context").textContent=(num(best.generation)?"S"+best.generation+" · ":"")+"每把净分差 · 相对"+base;
  const rows=$("l-results");rows.replaceChildren();
  function evidence(title,f){
    const row=el("div",undefined,"result-line");
    row.append(el("b",title),el("strong",f?.sealed?signed(f.paired_net):f?"进行中":"待开赛"),
      el("small",num(f?.walls)?fmt(f.walls)+" 墙"+(f.sealed?" · 已封存":""):"等待评测"),
      el("small",f?.sealed?"95% 区间 "+ci(f.net_ci95):"尚无封存成绩"));
    rows.append(row);
  }
  evidence("实时吃牌头 · 确认赛",best.public_fields?.confirm);
  const search=best.fields||{};
  evidence("完整搜索头 · "+(search.confirm?.sealed?"确认赛":"初评"),search.confirm?.sealed?search.confirm:search.dev);
  $("playable").textContent=l.playable?"实时吃牌提示已通过 Windows 实机验收，可在 LuckyJ 试玩入口使用。":"实时吃牌提示正在等待试玩验收。";
}
function jointRatings(ratings,formal,comparisons){
  const league=$("j-formal");
  league.replaceChildren();
  if(num(formal?.generation) && num(formal.elo)){
    league.append(el("strong","S"+formal.generation+" · "+fmt(formal.elo,2)+" Elo"));
    if(Array.isArray(formal.ci95) && formal.ci95.length===2 && formal.ci95.every(num)) league.append(el("span","95% 区间 "+ci(formal.ci95)));
    if(formal.target_reached===true) league.append(el("span","已达到正式联赛目标"));
  }else{
    league.textContent="暂无入榜";
  }
  const rows=[...ratings].filter(r=>num(r.generation)).sort((a,b)=>b.generation-a.generation);
  const byGeneration=new Map(comparisons.map(r=>[r.generation,r]));
  $("j-details").hidden=!rows.length;
  drawRows("j-rows",rows,[r=>"S"+r.generation,r=>{
    const pair=byGeneration.get(r.generation);
    return num(pair?.paired_mortal_new_elo)?signed(pair.new_elo-pair.paired_mortal_new_elo):"—";
  },r=>signed(r.delta_net),r=>ci([r.low,r.high]),r=>fmt(r.walls)],"暂无联合确认赛。");
}
function confirmationRatings(scores){
  const rows=[...(scores.generations||[])].sort((a,b)=>b.generation-a.generation);
  const strategy=r=>r.lineage==="g4-luckyj"?"G4 系 + LuckyJ":r.strategy==="joint"?"Mortal + LuckyJ":"纯 Mortal";
  const top=rows[0];
  const method=scores.method||{};
  const weighting=num(method.rank_weight)&&num(method.magnitude_weight)?
    "评分计入本家与各对手的胜负（"+fmt(100*method.rank_weight)+"%）和净分差幅度（"+fmt(100*method.magnitude_weight)+"%）。":"评分同时计入胜负和净分差幅度。";
  $("confirmation-method").textContent="每代对三家 G10 轮换四个座位，共 1,640 把。"+weighting;
  $("j-empty").hidden=Boolean(top);
  $("j-metrics").hidden=!top;
  $("confirmation-details").hidden=!top;
  $("j-rating-stage").textContent=top?"最近完成 S"+top.generation+" · "+strategy(top):"待复算";
  if(top){
    $("j-elo").textContent=fmt(top.new_elo,2);
    $("j-net").textContent=signed(top.net_per_hand);
    $("j-new-ci").textContent=top.new_ci95?"95% 区间 "+ci(top.new_ci95):"";
  }
  const waiting=(scores.pending||[]).map(r=>r.reason==="awaiting_seal"?"S"+r.generation+" 等待确认赛封存":
    "S"+r.generation+" 等待确认赛完成"+(r.completed_walls>0?"（"+fmt(r.completed_walls)+"/410 副）":""));
  for(const n of scores.invalid||[])waiting.push("S"+n+" 的结算记录正在核对");
  for(const n of scores.archived||[])waiting.push("S"+n+" 已归档，未参加确认赛");
  $("confirmation-pending").textContent=waiting.join(" · ");
  $("confirmation-pending").hidden=!waiting.length;
  drawRows("confirmation-rows",rows,[r=>"S"+r.generation,strategy,r=>fmt(r.new_elo,2),
    r=>ci(r.new_ci95),r=>signed(r.net_per_hand)],"尚无完整的确认赛成绩。");
}
const ns="http://www.w3.org/2000/svg";
function vec(tag,attrs,text) {const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(text!==undefined)n.textContent=text;return n;}
function chart(scores,m) {
  const rows=(scores.generations||[]).filter(r=>num(r.new_elo)).slice(-12),box=$("chart"); box.replaceChildren();
  const method=scores.method||{};
  $("baseline").textContent=num(method.margin_anchor_elo)?
    "G10 分差 Elo 校准分 "+fmt(method.margin_anchor_elo,2):"独立确认赛 · 对手为三家 G10";
  if(!rows.length){
    box.textContent="等待逐把结算复算。";
    $("chart-foot").textContent="";
    return;
  }
  plotElo(box,rows,"S","分差 Elo");
  $("chart-foot").textContent="S1 至 S6 为纯 Mortal，S7 起使用联合模型。"+(num(scores.branch_start)?"S"+scores.branch_start+" 起由 G4 和 LuckyJ 训练。":"")+(num(m.formal_elo)?"历史纯 Mortal 正式联赛 Elo "+fmt(m.formal_elo,2)+"。":"");
}
function plotElo(box,rows,prefix,metric){
  const vals=rows.map(r=>r.new_elo);
  const max=Math.ceil((Math.max(...vals)+1)/5)*5,min=Math.floor((Math.min(...vals)-1)/5)*5;
  const W=Math.max(250,Math.min(720,box.clientWidth||540)),H=155,L=45,R=24,T=20,B=28;
  const x=i=>rows.length===1?(W+L-R)/2:L+(rows[i].generation-rows[0].generation)*(W-L-R)/(rows.at(-1).generation-rows[0].generation);
  const y=n=>T+(max-n)*(H-T-B)/(max-min);
  const svg=vec("svg",{viewBox:"0 0 "+W+" "+H,"aria-hidden":"true"});
  for(let j=0;j<3;j++){
    const v=min+(max-min)*j/2, yy=y(v);
    svg.append(vec("line",{x1:L,x2:W-R,y1:yy,y2:yy,stroke:"#dbe3d9","stroke-dasharray":"3 4"}),vec("text",{x:L-7,y:yy+4,"text-anchor":"end",fill:"#54665e","font-size":11},fmt(v,Number.isInteger(v)?0:1)));
  }
  const line=rows.map((r,i)=>(i>0&&rows[i-1].generation+1===r.generation?"L":"M")+x(i)+" "+y(r.new_elo)).join(" ");
  svg.append(vec("path",{d:line,fill:"none",stroke:"#176646","stroke-width":2.3}));
  rows.forEach((r,i)=>{
    const c=vec("circle",{cx:x(i),cy:y(r.new_elo),r:3,fill:"#176646",stroke:"#fff","stroke-width":1});
    c.append(vec("title",{},prefix+r.generation+" · "+metric+" "+fmt(r.new_elo,2)));
    svg.append(c);
  });
  const spacing=rows.length>1?x(1)-x(0):W;
  const step=Math.max(1,Math.ceil(32/spacing));
  rows.forEach((r,i)=>{
    if(i===rows.length-1 || (i%step===0 && rows.length-1-i>=step))
      svg.append(vec("text",{x:x(i),y:H-6,"text-anchor":"middle",fill:"#485d51","font-size":12},prefix+r.generation));
  });
  box.append(svg);
}
function isPPO(info){
  return info?.mode==="online-v1" && info.algorithm==="mortal-ppo-v1";
}
function riskRows(info){
  const label=isPPO(info)?/^M[1-9]\d*$/:/^R[1-9]\d*$/;
  return (info?.history||[]).filter(r=>label.test(r.label))
    .map(r=>({...r,generation:Number(r.label.slice(1))})).sort((a,b)=>b.generation-a.generation);
}
function riskChart(info){
  const rows=riskRows(info).filter(r=>num(r.elo)).slice(0,12).reverse().map(r=>({...r,new_elo:r.elo}));
  const box=$("risk-chart");
  box.replaceChildren();
  box.hidden=!rows.length;
  if(rows.length)plotElo(box,rows,isPPO(info)?"M":"R","Elo");
}
function drawRows(id,rows,columns,empty) {
  const table=$(id);table.replaceChildren();
  if(!rows.length){const tr=el("tr"),cell=el("td",empty);cell.colSpan=columns.length;tr.append(cell);table.append(tr);return;}
  rows.forEach(r=>{const tr=el("tr");columns.forEach(fn=>tr.append(el("td",fn(r))));table.append(tr);});
}
function historyRows(){
  if(!state)return;
  const cutoff=Date.parse(state.as_of)-Number($("period").value)*3600000;
  const rows=(state.history||[]).filter(r=>Date.parse(r.time)>=cutoff).sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
  const size=8,pages=Math.max(1,Math.ceil(rows.length/size));page=Math.min(page,pages-1);
  drawRows("history-rows",rows.slice(page*size,(page+1)*size),[
    r=>stamp(r.time,true),r=>num(r.joint_generation)?"S"+r.joint_generation:"—",r=>fmt(r.joint_walls),
    r=>num(r.generation)?"S"+r.generation+" · "+phaseName(r.phase):"—",r=>fmt(r.settled_walls),r=>fmt(r.updates),
    r=>num(r.gpu_pct)?fmt(r.gpu_pct)+"%":"—",r=>fmt(r.cores),
    r=>!num(r.joint_generation)&&num(r.lucky_generation)?"S"+r.lucky_generation+" · "+fmt(r.fit_roots)+" 个":"—"
  ],"这个时段尚无采样记录。");
  $("page-info").textContent=rows.length+" 条记录 · 第 "+(page+1)+" / "+pages+" 页";$("prev").disabled=page===0;$("next").disabled=page>=pages-1;
}
// Each model plays four seats per wall. eval_games includes both models.
function specialRate(x,games){
  if(!num(x) || x<0 || x>1)return "—";
  const pct=fmt(100*x,x>0 && x<.001?4:2)+"%";
  const wins=x*games;
  return games>0 && Math.abs(wins-Math.round(wins))<1e-6?pct+"（"+fmt(Math.round(wins))+" 次）":pct;
}
function ppoRecords(d){
  const seats=$("ppo-seats"),stats=$("ppo-metrics"),t=d.training||{};
  seats.replaceChildren();
  stats.replaceChildren();
  for(let i=0;i<4;i++)metric(seats,"第 "+(i+1)+" 席",fmt(d.seat_decisions?.[i]));
  $("ppo-batch").textContent=(d.last_batch?"第 "+fmt(d.last_batch.index)+" 批":"最近一批")+" · PPO 训练指标";
  metric(stats,"近似 KL 散度",fmt(t.approx_kl,6));
  metric(stats,"策略熵",fmt(t.entropy,4));
  metric(stats,"概率比裁剪比例",num(t.clip_fraction)?fmt(t.clip_fraction*100,2)+"%":"—");
  metric(stats,"梯度范数",fmt(t.gradient_norm,4));
  metric(stats,"策略损失",fmt(t.policy_loss,5));
  metric(stats,"价值损失",fmt(t.value_loss,4));
  metric(stats,"吃牌与跟打联合损失",d.last_batch?.pairs===0?"无配对":fmt(t.joint_loss,5));
  metric(stats,"梯度裁剪步数",fmt(d.last_batch?.clipped));
}
function onlineRecords(info,ppo){
  const progress=(done,total,unit)=>num(done)||num(total)?fmt(done)+(num(total)&&total>0?" / "+fmt(total):"")+unit:"—";
  const value=(n,unit)=>num(n)?fmt(n)+unit:"—";
  $("online-walls").textContent=progress(info.updated_walls,info.fit_walls," 副");
  $("online-batch").textContent=progress(info.batch,info.batches,"");
  $("online-steps").textContent=value(info.steps," 步");
  $("online-total").textContent=num(info.total_steps)?(ppo?"沿当前模型继承链累计 ":"跨代累计 ")+fmt(info.total_steps)+" 步":"";
  $("decision-label").textContent=ppo?"四席决策总数":"学习席决策";
  $("chow-label").textContent=ppo?"四席吃牌总数":"学习席吃牌";
  $("exploration-label").textContent=ppo?"采样偏离首选":"探索改变选择";
  $("online-protocol").textContent=ppo?
    "M0 从 Mortal-582500 开源权重初始化。四席共用同一策略独立采样，每批全部决策用 PPO 训练三遍，下一批使用新权重。G10 仅参与独立评测。":
    "每批自对弈后更新权重，下一批使用新权重。独立评测另计牌墙。";
  $("ppo-records").hidden=!ppo;
  if(ppo)ppoRecords(info);
  $("online-decisions").textContent=value(info.decisions," 次");
  const own=info.phase_own??info.own_decisions;
  $("online-own").textContent=num(own)?"其中自选动作 "+fmt(own)+" 次":"";
  $("online-chows").textContent=value(info.chows," 次");
  $("online-pairs").textContent=value(info.chow_discards," 对");
  $("online-changed").textContent=value(info.exploration_changed," 次");
  $("online-parent").textContent=info.parent||"等待登记";
  $("online-best").textContent=info.best||"等待登记";
}
let selectedGeneration=null;
function selectGeneration(previous){
  const info=state?.chow_risk;
  if(info?.mode!=="online-v1")return;
  selectedGeneration=previous?info.previous_detail?.label:null;
  displayFlow(state);
}
function progressOverdue(info){
  if(inRetest(info)){
    const at=Date.parse(info.upgrade?.retest?.progress_at||info.upgrade?.updated_at);
    return num(at) && info.state==="active" && Date.now()-at>180000;
  }
  const special=info.plateau && info.plateau.stage!=="main";
  const at=Date.parse(special?info.plateau.updated_at:info.detail?.progress_at);
  return num(at) && info.state==="active" && Date.now()-at>180000;
}
function inRetest(info){
  const u=info?.upgrade;
  return info?.subphase==="retest169" || u?.status==="retest" ||
    (["paused","failed","waiting"].includes(u?.status) && u?.retest?.status!=="complete");
}
const settlementKeys={ordinary:"普通结算",forward3:"三口正包",forward4:"四口正包",reverse3:"三口反包",reverse4:"四口反包"};
function upgradeView(info,mode,stale){
  const u=info?.upgrade,j=u?.retest,r=j?.result,box=$("upgrade"),active=inRetest(info);
  box.hidden=!u && !info?.upgrade_unverified && !active;
  if(box.hidden)return null;
  const bad=!j || j.status==="unverified";
  const complete=j?.status==="complete" && Boolean(r);
  const training=info?.detail?.learning_v2;
  const next=u?"M"+u.start_generation:"新版";
  const step=$("upgrade-stage");
  $("upgrade-clock").textContent=bad?"待核实":complete?"复测结束 "+stamp(j.progress_at,true):
    "复测更新 "+stamp(j.progress_at||u.updated_at,true);
  $("retest-record").textContent=bad?"等待核实 M169 与 M138 的独立牌墙记录，暂不公布成绩。":
    "新墙 "+progressText(j)+" · "+fmt(100*j.done/j.total,1)+"% · 双方各轮坐四席，对三家 G10，共完成 "+fmt(j.done*8)+" 把。"+
    (complete?"按整副墙配对重采样，与原确认赛分开统计。":"每 16 副核验一次，全部完成后公布分差和 Elo。");
  $("retest-outcome").hidden=!complete;
  const scores=$("retest-scores");
  scores.replaceChildren();
  if(complete){
    metric(scores,"M169 · 每把净分 / Elo",signed(r.net,3)+" / "+fmt(r.elo,2));
    metric(scores,"M138 · 每把净分 / Elo",signed(r.baseline_net,3)+" / "+fmt(r.baseline_elo,2));
    metric(scores,"每把净分差 · 95% 区间",signed(r.delta,3)+"  "+ci(r.ci95,3));
    metric(scores,"M169 胡牌率",fmt(100*r.win_rate,2)+"%");
    metric(scores,"M169 吃牌率",fmt(100*r.chow_rate,2)+"%");
    metric(scores,"M169 被反包率",fmt(100*r.reverse_rate,2)+"%");
    $("retest-breakdown").textContent=(r.ci95[0]>0?"本次复测支持 M169 占优。":r.ci95[1]<0?"本次复测支持 M138 占优。":"两者的净分差尚未显著。")+
      "每把净分差分解为 "+Object.entries(settlementKeys).map(([k,n])=>n+" "+signed(r.components[k],3)).join("，")+"。";
  }
  step.dataset.issue=String(bad || u?.status==="failed");
  step.textContent=bad?"专项记录待核实。主线进度单独显示。":
    u.status==="failed"?"本轮任务中断，显示最近一次核实的记录。":
    !complete?"复测后接续 "+info.label+" 已保存的主线进度。"+next+" 起计划加入吃与不吃的反事实学习、总分分布预测和五项结算估值。":
    training?.latest?info.label+" 已有反事实和分项价值更新记录。实际训练量与误差见本代明细。":
    training?info.label+" 已登记新版训练，等待首批权重更新记录。":
    u.status==="bridge"?"复测已完成。"+info.label+" 沿用原训练方案，"+next+" 起启用反事实和分项价值学习。":
    "复测已完成。等待核实 "+next+" 起的新版训练记录。";
  if(!active)return null;
  const state=bad?"unknown":u.status==="failed"?"error":u.status==="paused"?"paused":
    stale?"unknown":j.status==="queued"?"waiting":info.state;
  const lead={id:"upgrade",label:"M169 对 M138 · 独立复测",state,
    detail:bad?"复测分块尚未核实。":complete?"复测已完成，等待主线接续。":
      "本代训练计数保留在 "+info.label+"，复测牌墙不计入自对弈。",
    planned_resources:"32,768 副新墙 · 轮换四席 · 对手为三家 G10"};
  if(!bad)Object.assign(lead,{done:j.done,total:j.total,unit:j.unit});
  return lead;
}
function learningView(d){
  const block=$("learning-v2"),v=d.learning_v2;
  block.hidden=!v;
  if(!v)return;
  const t=v.totals,m=v.latest,box=$("cf-totals");
  const hasPairs=Boolean(t.cf_pairs && t.cf_examples_seen && t.cf_grad_pairs);
  $("learning-v2-title").textContent=d.label+" · 反事实学习与结算估值";
  $("learning-v2-status").textContent=!m?"已登记，待首批记录":hasPairs?"已核实更新 "+fmt(d.batch)+" / "+fmt(d.batches)+" 批":"尚未核实反事实梯度";
  $("learning-v2-note").textContent="同一局面用相同暗牌比较吃法与不吃，按本家结算净分差训练。累计量只计入已经保存权重并通过核对的批次。";
  box.replaceChildren();
  $("value-v2").hidden=!m;
  if(!m)return;
  for(const [key,title] of Object.entries({cf_roots:"反事实局面",cf_high_roots:"其中三四口",cf_rollouts:"分支推演次数",
      cf_pairs:"动作对",cf_grad_pairs:"有非零梯度的动作对",cf_examples_seen:"动作对训练次数",value_rows:"估值样本",value_rows_seen:"估值训练次数"}))
    metric(box,title,fmt(t[key]));
  $("value-title").textContent="第 "+fmt(d.batch)+" 批 · 期望净分与学习损失";
  const total=$("value-metrics"),parts=$("component-metrics");
  total.replaceChildren();parts.replaceChildren();
  metric(total,"期望净分偏差",signed(m.value_bias,3)+" 分");
  metric(total,"总分均方误差",fmt(m.value_expectation_mse,3));
  metric(total,"反事实损失",d.last_batch?.cf_pairs?fmt(m.cf_loss,5):"本批无配对");
  metric(total,"分项交叉熵",fmt(m.component_loss,5));
  for(const [k,title] of Object.entries(settlementKeys))metric(parts,title,fmt(m.component_mse[k],3));
  const rows=[...d.batch_rows].reverse();
  $("v2-batches").textContent="逐批核对反事实与分项价值 · "+fmt(rows.length)+" 批";
  const cols=["index","cf_roots","cf_high_roots","cf_rollouts","cf_pairs","cf_grad_pairs","cf_examples_seen"];
  drawRows("v2-rows",rows,[...cols.map(k=>r=>fmt(r[k])),r=>r.cf_pairs?fmt(r.cf_loss,5):"—",r=>fmt(r.value_rows),
    r=>fmt(r.value_rows_seen),r=>signed(r.value_bias,3),r=>fmt(r.value_expectation_mse,3),r=>fmt(r.component_loss,5)],"等待首批记录。");
}
function jobName(job){
  const names={retest:"独立复测",promotion:"晋级确认赛",rollback:"退步复核"};
  return job.id==="chow"?"吃牌与跟打 · 分支对照":job.label+" 对 "+job.baseline+" · "+names[job.purpose];
}
function branchResults(box,job){
  const result=job?.result;
  box.replaceChildren();
  box.hidden=!result?.arms;
  if(box.hidden)return;
  const names={baseline:"原策略",claim_only:"只改吃牌",discard_only:"只改跟打",joint:"联合调整"};
  box.append(el("p","每个局面用 "+fmt(result.fit_worlds)+" 组暗牌选动作，再用 "+fmt(result.holdout_worlds)+" 组未参与选择的暗牌比较。共 "+fmt(result.rollouts)+" 次推演。以下均为留出组统计。","help"));
  const scroller=el("div",undefined,"table-scroll"),table=el("table"),header=el("thead"),titles=el("tr"),body=el("tbody");
  scroller.setAttribute("tabindex","0");
  scroller.setAttribute("aria-label","分支推演的留出组对照");
  const columns=["策略","每把净分","较原策略","95% 区间","改选局面","胡牌率","吃牌率","普通","正包三口","正包四口","反包三口","反包四口"];
  titles.append(...columns.map(title=>el("th",title)));
  header.append(titles);
  for(const [key,name] of Object.entries(names)){
    const a=result.arms[key],c=a.components,tr=el("tr");
    const cells=[name,signed(a.net,3),key==="baseline"?"—":signed(a.delta,3),key==="baseline"?"—":ci(a.ci95,3),fmt(a.changed),
      fmt(a.win_rate*100,2)+"%",fmt(a.chow_rate*100,2)+"%",...[c.ordinary,c.forward3,c.forward4,c.reverse3,c.reverse4].map(v=>signed(v,3))];
    tr.append(...cells.map(v=>el("td",v)));
    body.append(tr);
  }
  table.append(header,body);scroller.append(table);box.append(scroller);
}
function plateauView(info,mode,stale){
  const box=$("plateau"),p=info?.plateau;
  box.hidden=!p && !info?.plateau_unverified;
  const archive=$("study-archive");
  archive.hidden=box.hidden;
  if(box.hidden)return null;
  const keepOpen=!info?.upgrade || p?.stage!=="main";
  if(archive.dataset.focus!==String(keepOpen)){
    archive.open=keepOpen;
    archive.dataset.focus=String(keepOpen);
  }
  const list=$("plateau-jobs");
  list.replaceChildren();
  const jobs=p?.jobs||[],study=jobs.find(j=>j.id==="chow");
  branchResults($("plateau-branches"),study);
  $("plateau-clock").textContent=p?"专项更新 "+stamp(p.updated_at,true):"记录待核实";
  const research=p?.research_best && jobs.filter(j=>j.purpose==="retest"&&j.status==="complete").length===2?
    "研究对照首选 "+p.research_best+"，试玩模型保持不变。":"复测仅用于研究，吃牌实验另计局面。";
  $("plateau-note").textContent=p?"M112 与 M118 各用相同的 16,384 副新牌墙与 M63 对照。双方各轮坐四席，对手为三家 G10。"+research:"无法核实专项回执，暂不显示专项进度。";
  const state=mode!=="live"?mode:p?.stage==="paused"?"paused":p?.stage==="failed"?"error":stale?"unknown":info.state;
  const labels={...stepLabels,queued:"待开始",running:"进行中",complete:"已完成",failed:"中断",unverified:"待核实",pausing:"暂停中",resuming:"待恢复"};
  for(const job of jobs){
    const item=el("li"),bar=el("progress");
    const kind=job.status==="running" && state!=="active"?state:job.status;
    item.dataset.state=kind;
    bar.max=job.total||1;bar.value=job.done;
    bar.setAttribute("aria-label",jobName(job)+" · "+progressText(job));
    const amount=kind==="unverified"?"等待回执":job.total?progressText(job)+" · "+fmt(100*job.done/job.total,1)+"%":"等待登记规模";
    item.append(el("h4",jobName(job)),bar,el("span",amount,"study-count"),el("span",labels[kind]||"待核实","study-status"));
    const r=job.result;
    if(r && job.id!=="chow"){
      item.append(el("p","每把净分差 "+signed(r.delta,3)+" · 95% 区间 "+ci(r.ci95,3)+" · Elo "+fmt(r.elo,2),"study-score"));
      item.append(el("p",job.label+" 每把 "+signed(r.net,3)+" 分，"+job.baseline+" 每把 "+signed(r.baseline_net,3)+" 分、Elo "+fmt(r.baseline_elo,2)+"。候选胡牌 "+fmt(100*r.win_rate,2)+"%，吃牌 "+fmt(100*r.chow_rate,2)+"%，被反包 "+fmt(100*r.reverse_rate,2)+"%。"));
      if(r.ci975)item.append(el("p","两名候选校正后采用 97.5% 区间 "+ci(r.ci975,3)+" · "+(r.eligible?"值得跟进":"尚未证实提升")));
    } else if(job.id==="chow"){
      item.append(el("p","比较原策略、只改吃牌、只改吃后弃牌与联合调整，按三口、四口和反包分项核对净分。"));
    } else if(job.done){
      item.append(el("p","双方已完成 "+fmt(job.done*8)+" 把 · 每 16 副墙核对一次记录，全部完成后公布净分差、区间与 Elo。"));
    }
    list.append(item);
  }
  if(!p)return {id:"special",label:"专项进度待核实",state:"unknown"};
  if(p.stage==="main")return null;
  const retests=jobs.filter(j=>j.purpose==="retest");
  const missing=jobs.some(j=>j.status==="unverified");
  const confirm=jobs.find(j=>j.id==="confirm");
  const focused=p.stage==="retest"?retests:p.stage==="chow"?[study]:p.stage==="confirm"?[confirm]:jobs.filter(j=>j.status==="running"||j.status==="failed");
  const matches=focused.filter(Boolean);
  const pair=matches.length===2 && matches.every(j=>j.purpose==="retest");
  const focus=matches[0];
  const name=pair?"M112、M118 同墙复测":focus?jobName(focus):"专项任务";
  const header={id:"special",label:name,state:missing?"unknown":state,
    detail:missing?"分块回执暂未核实。":pair?"按两组均完成的牌墙计数，逐组进度见下方。":"",
    planned_resources:pair?"同墙换座，交替进行":focus?.id==="chow"?"相同暗牌对照，分组留出验证":"独立复核"};
  if(focus && !missing)Object.assign(header,{done:Math.min(...matches.map(j=>j.done)),total:focus.total,unit:focus.unit});
  return header;
}
function onlineFlow(info,mode,stale){
  const ppo=isPPO(info);
  const prev=info.previous_detail,hasPrev=prev?.decision_ready===true && prev.label!==info.label;
  const prior=hasPrev && selectedGeneration===prev.label;
  if(!prior)selectedGeneration=null;
  const current=info.detail?.label===info.label?info.detail:null;
  const d=prior?prev:current||info;
  const verified=Boolean(prior || current);
  const name=d.label||"本代";
  $("online-selection").textContent=name+(prior?" · 上一代记录":" · 当前训练记录");
  $("online-current").textContent="当前 "+info.label;
  $("online-current").setAttribute("aria-pressed",String(!prior));
  $("online-previous").hidden=!hasPrev;
  $("online-previous").textContent=hasPrev?"上一代 "+prev.label:"上一代";
  $("online-previous").setAttribute("aria-pressed",String(prior));
  onlineRecords(d,ppo);
  learningView(d);
  const v2=d.learning_v2;
  const extra=v2?3:0;
  $("steps-title").textContent=name+" · 完整训练流程";
  $("step-count").textContent=(8+extra)+" 项学习 · 7 项评测与选拔";
  $("evaluation-steps").setAttribute("start",String(9+extra));
  const quantity=(v,u)=>num(v)?fmt(v)+u:"—";
  const ratio=(n,t,u)=>num(t) && t>0?fmt(n)+" / "+fmt(t)+u:quantity(n,u);
  const percentage=x=>num(x)?fmt(100*x,2)+"%":"—";
  const batches=n=>ratio(n,d.batches," 批");
  const full=n=>num(d.batches) && d.batches>0 && n===d.batches;
  const activeState=mode==="live"?(stale?"unknown":info.state||"unknown"):mode==="resume_overdue"?"unknown":mode;
  const labels={...stepLabels,partial:"已记录",resuming:"待恢复",pausing:"暂停中"};
  const training=$("learning-steps"),arena=$("evaluation-steps");
  training.replaceChildren();arena.replaceChildren();
  const evalDone=d.eval_walls>0 && d.eval_walls===d.eval_target;
  const result=d.result_ready?d.result:null;
  const subphase=info.subphase;
  const updating=subphase==="update",collecting=subphase==="capture",branching=subphase==="counterfactual";
  const consistent=!num(info.batch) || d.batch===info.batch;
  const batchNow=verified && !prior && consistent && !d.fit_complete && num(d.batch) && d.batch<d.batches && (updating||collecting||branching);
  const inArena=!prior && (info.phase==="evaluate" || subphase==="evaluate");
  const inStudy=!prior && (inRetest(info) || info.plateau_unverified || (info.plateau && info.plateau.stage!=="main"));
  const focus=inStudy?0:batchNow?(branching?"branches":updating?6:2):inArena?(!d.eval_walls?9:!evalDone?11:!result?12:!d.decision_ready?14:15):0;
  const note=verified?"每批循环执行前 "+(8+extra)+" 项，同时写入的结果按已完成批次显示。":"等待本代批次记录。暂时只显示调度器汇总，不推算各项完成情况。";
  const evidence=d.progress_at?"最近进度 "+stamp(d.progress_at,true)+"。":"";
  const syncing=!prior && verified && !consistent && !inArena?"正在核对最新批次，以下以已验证记录为准。":"";
  $("online-note").textContent=prior?"已归档。顶部仍显示实时进度。":inStudy?"以下保留 "+name+" 主线已核实的进度。专项牌墙和局面单独统计。"+evidence:evidence+note+syncing;
  const batchStatus=batchNow && activeState==="active"?" · 第 "+fmt(d.batch+1)+" 批"+(updating?"更新中":branching?"推演中":"采牌中"):"";
  $("learning-count").textContent=batches(d.saved_batches??d.batch)+batchStatus;
  $("evaluation-count").textContent=ratio(d.eval_walls,d.eval_target," 副墙");
  function line(i,title,complete,amount,description,partial=false){
    const here=!prior && i===focus && !complete;
    const kind=!verified?"unknown":complete?"done":here?activeState:partial?"partial":"pending";
    const row=el("li"),titleBox=el("div",undefined,"step-name");
    row.dataset.state=kind;
    if(here && kind==="active")row.setAttribute("aria-current","step");
    const number=training.children.length+arena.children.length+1;
    titleBox.append(el("span",String(number).padStart(2,"0"),"step-number"),el("span",title));
    row.append(titleBox,el("span",labels[kind]||"待核实","step-state"),
      el("span",amount,"step-progress"),el("span",description,"step-info"));
    (typeof i==="string" || i<=8?training:arena).append(row);
  }
  const committed=d.saved_batches,steps=d.steps;
  line(1,"载入本批训练模型",full(d.captured_batches),batches(d.captured_batches),
       d.captured_batches>0?"首批从 "+d.parent+" 开始，后续批次接续新权重":d.actor_ready?"起始模型已登记，等待首批采牌确认":"等待登记训练计划",d.captured_batches>0);
  line(2,ppo?"四席同策略自对弈":"轮换学习席自对弈",full(d.captured_batches),ratio(d.captured_walls,d.fit_walls," 副"),
       (ppo?"四席独立采样":"一席探索，对手为三家冻结副本")+" · 已采 "+quantity(d.captured_batches," 批"),d.captured_batches>0);
  line(3,ppo?"提取四席决策":"提取学习席决策",full(committed),quantity(d.decisions," 次"),
       "弃牌 "+fmt(d.phase_discard)+" · 应牌 "+fmt(d.phase_claim)+" · 自选 "+fmt(d.phase_own),committed>0);
  line(4,ppo?"核对各席单把净分":"核对本家单把净分",full(d.ledger_batches),batches(d.ledger_batches),
       ppo?"每席用自己的实际净分减去局面价值，估计动作优势":"原始净分作奖励，含三口、四口和反包",d.ledger_batches>0);
  line(5,"配对吃牌与同回合弃牌",full(committed),quantity(d.chow_discards," 对"),
       "吃牌 "+quantity(d.chows," 次")+"，仅配对需要模型决策的弃牌",committed>0);
  if(v2){
    const t=v2.totals;
    line("branches","同局面比较吃与不吃",full(committed)&&t.cf_pairs>0,quantity(t.cf_roots," 个局面"),
         "三四口 "+quantity(t.cf_high_roots," 个")+" · 推演 "+quantity(t.cf_rollouts," 次"),committed>0);
    line("pairs","反事实动作对训练",full(committed)&&t.cf_grad_pairs>0,quantity(t.cf_examples_seen," 次"),
         "有非零梯度的动作对 "+ratio(t.cf_grad_pairs,t.cf_pairs," 对"),committed>0);
    line("values","总分分布与五项结算估值",full(committed)&&t.value_rows_seen>0,quantity(t.value_rows_seen," 次"),
         "估值样本 "+quantity(t.value_rows," 个")+" · 普通、三四口正包、三四口反包",committed>0);
  }
  line(6,ppo?"PPO 全网络联合更新":"全网络联合更新",full(committed),quantity(steps," 步"),
       (ppo?"每批训练三遍":"每批训练一遍")+" · 梯度裁剪 "+quantity(d.clipped," 步"),committed>0);
  line(7,"验证权重与梯度",full(d.verified_batches),batches(d.verified_batches),
       "吃牌与跟打均有梯度 "+ratio(d.both,d.chow_discards," 对"),d.verified_batches>0);
  line(8,"保存权重与优化器",d.fit_complete,batches(committed),
       d.fit_complete?"全代训练记录已封存":"逐批保存断点，核对下一批承接的权重",committed>0);
  const played=d.eval_walls>0;
  line(9,"加载候选模型",played,name,played?"已用本代新权重参赛":d.eval_registered?"已登记，等首组实战确认":"训练封存后登记参赛");
  line(10,"加载最佳模型",played,d.best||"待登记",played?"已用本代基准参赛":d.eval_registered?"已登记，等首组实战确认":"使用评测前的最佳模型");
  line(11,ppo && info.plateau?"同墙换座初评":"同墙换座实战",evalDone,ratio(d.eval_walls,d.eval_target," 副"),
       "双方各换四席，对三家 G10 · 共 "+quantity(d.eval_games," 把"),played);
  const special=ppo?" · 十三浪 "+specialRate(result?.thirteen_rate,d.eval_games/2)+" · 七星归位 "+specialRate(result?.seven_stars_rate,d.eval_games/2):"";
  line(12,"汇总实战成绩",Boolean(result),result?"Elo "+fmt(result.elo,2):"等待汇总",
       result?"每把 "+signed(result.net,3)+" 分 · 胡牌 "+percentage(result.win_rate)+" · 吃牌 "+percentage(result.chow_rate)+" · 被反包 "+percentage(result.reverse_rate)+special:
       ppo?"统计净分、Elo、胡牌率、吃牌率、被反包率及十三浪和七星归位占比":"统计净分、Elo、胡牌率、吃牌率和被反包率");
  line(13,"按墙配对重采样",Boolean(result),result?"10,000 次":"计划 10,000 次",
       result?"净分差 "+signed(result.delta,3)+" · 95% 区间 "+ci(result.ci95,3):"计算每把净分差的 95% 置信区间");
  const decision=d.decision||result;
  const rollback=ppo && d.decision_ready && decision?.rollback===true;
  const confirmed=decision?.confirmed===true;
  const rule=ppo && info.plateau?"先初评，再按条件独立确认。判定以最终决策记录为准。":"净分差置信区间下限大于零才晋级";
  line(14,"判定是否晋级",d.decision_ready,d.decision_ready && decision?(decision.promoted?"已晋级":rollback?"退回最佳":"未晋级"):"等待判定",
       d.decision_ready && result?"最佳模型 "+(decision.best||(decision.promoted?name:d.best))+(confirmed?" · 确认净分差 "+signed(decision.delta,3)+" · 95% 区间 "+ci(decision.ci95,3):" · 同场基准每把 "+signed(result.baseline_net,3)+" 分，Elo "+fmt(result.baseline_elo,2)):rule);
  const handoff=rollback?"净分差区间上限低于零，下代从最佳模型 "+d.best+" 继续":
    d.decision_ready?"下一代继承 "+(decision?.next_parent||name)+" 的权重及优化器":"退步须独立复核，下一代起点以调度器登记为准";
  line(15,"登记下一代训练",d.next_ready,d.next_ready?d.next_label:"等待登记",
       ppo?handoff:"下一代继承本代学习权重和优化器，最佳模型单独记录");
  onlineTables(d);
}
function onlineTables(d){
  const rows=Array.isArray(d.batch_rows)?d.batch_rows.slice().reverse():[];
  const modules=Array.isArray(d.modules)?d.modules:[];
  const names={brain:"共享主干",dqn:"动作价值 DQN",local:"本地特征",hand_shape_head:"牌型",own_head:"自选动作",next_rank:"名次辅助",
    context:"安庆局面特征",actor:"动作策略",critic:"局面价值",distribution:"总分分布与分项估值"};
  $("batch-summary").textContent="逐批训练记录 · "+fmt(rows.length)+" 批";
  $("module-summary").textContent="网络参数变化"+(d.last_batch?" · 第 "+fmt(d.last_batch.index)+" 批 · "+fmt(modules.length)+" 个模块":"");
  const columns=["index","walls","decisions","changed","chows","pairs","both","steps","clipped"];
  drawRows("batch-rows",rows,columns.map(key=>r=>fmt(r[key])),"等待首批训练完成。");
  drawRows("module-rows",modules,[m=>names[m.key]||"其他",m=>fmt(m.changed),m=>fmt(m.parameters),
    m=>m.parameters>0 && num(m.changed)?fmt(100*m.changed/m.parameters,2)+"%":"—"],"等待首批参数记录。");
}
function riskOverview(info){
  const on=info?.active===true;
  const online=on && info.mode==="online-v1";
  const ppo=online && isPPO(info),series=ppo?"M":"R";
  const archive=$("s-archive");
  if(archive.dataset.mode!==String(on)){
    archive.open=!on;
    archive.dataset.mode=String(on);
  }
  $("s-summary").hidden=!on;
  $("risk-latest").hidden=!on;
  $("risk-latest").dataset.link="查看 "+series+" 迭代 ↓";
  $("ratings-link").textContent=on?series+" 迭代":"实战评分";
  $("history-link").textContent=on?"S 采样":"采样记录";
  $("ratings-title").textContent=on?series+" 系列迭代":"实战评分";
  $("target").hidden=on;
  $("risk-info").hidden=!on;
  $("online-records").hidden=!online;
  $("risk-records").hidden=!on || online;
  $("risk-results").hidden=!on;
  $("joint-records").hidden=on;
  const special=info?.plateau && info.plateau.stage!=="main";
  $("title").textContent=on?(info.label||series+" 系列")+(special?" · 主线与专项验证":ppo?" · 四席 PPO 自对弈训练":online?" · 在线自对弈训练":" · 吃牌与反包训练"):"联合训练进展";
  if(ppo && inRetest(info))$("title").textContent="M 系列 · 独立复测";
  else if(ppo && info.detail?.learning_v2 && !special)$("title").textContent=info.label+" · PPO 与反事实学习";
  $("j-results-title").textContent=(on?"原流程历史 · ":"")+"410 副确认赛 · 分差 Elo";
  $("history-title").textContent=on?"S 系列历史采样":"采样记录";
  if(!on)return;
  if(!online) {
    $("risk-parent").textContent=info.parent||"等待登记";
    $("risk-walls").textContent=fmt(info.fit_walls)+" 副 · "+fmt(info.passes)+" 遍";
    $("risk-roots").textContent=fmt(info.roots)+" 个局面";
    $("risk-three").textContent=fmt(info.risk3)+" 个";
    $("risk-four").textContent=fmt(info.risk4)+" 个";
    $("risk-worlds").textContent="常规 "+fmt(info.regular_worlds)+" · 高风险 "+fmt(info.risk_worlds);
  }
  const rows=riskRows(info),pct=x=>num(x)?fmt(100*x,2)+"%":"—";
  const selection=v=>v.promoted===true?"晋级":v.promoted===false?
    ppo && v.rollback===true?"退回最佳":"未晋级":"待确认";
  const latest=rows[0];
  const against=ppo && latest?.baseline?"较 "+latest.baseline+" 每把净分 ":"每把净分变化 ";
  $("risk-latest").textContent=latest?"最近完成 "+latest.label+"　Elo "+fmt(latest.elo,2)+"　"+against+signed(latest.delta,3)+"　"+selection(latest)+(latest.confirmed?" · 已复核":""):"等待首代独立评测";
  $("risk-results-title").textContent=latest?"最近完成 "+latest.label+" · 同墙换座评测":"同墙换座评测";
  $("risk-scroll").hidden=!rows.length;
  $("risk-caption").textContent=rows.length?"每代用 4,096 副牌墙轮换四席，对手为三家 G10。图中显示最近 "+Math.min(rows.length,12)+" 代的胜负 Elo。净分变化是相对同场基准的每把净分差，95% 区间下限高于零才晋级。":"首场独立评测完成后显示每把净分、被反包率及选拔结果。";
  if(ppo && rows.length)$("risk-caption").textContent="图中显示最近 "+Math.min(rows.length,12)+" 代的胜负 Elo。主线初评 4,096 副，独立确认 16,384 副。每副轮坐四席，对三家 G10。完成确认的代次显示确认赛成绩，其余显示初评成绩。晋级和回退按最终决策记录，专项复测单独展示。";
  for(const id of ["m-win","m-thirteen","m-stars","m-baseline","m-parent"])$(id).hidden=!ppo;
  const columns=[v=>v.label,v=>fmt(v.elo,2),v=>selection(v)+(v.confirmed?" · 已复核":""),v=>signed(v.net,3),v=>signed(v.delta,3),
    v=>ci(v.ci95,3),v=>pct(v.reverse_rate),v=>pct(v.chow_rate)];
  const games=v=>(v.confirmed?16384:4096)*4;
  if(ppo)columns.push(v=>pct(v.win_rate),v=>specialRate(v.thirteen_rate,games(v)),v=>specialRate(v.seven_stars_rate,games(v)),
    v=>v.baseline||"—",v=>v.next_parent||"—");
  drawRows("risk-rows",rows,columns,"暂无记录");
}
function drawCharts(data){
  if(data.chow_risk?.active)riskChart(data.chow_risk);
  if($("s-archive").open)chart(data.confirmation_scores||{},data.mortal||{});
}
function paint(d){
  const m=d.mortal||{},l=d.lucky||{},r=d.ratings||[],j=d.joint||{};
  const scores=d.confirmation_scores||{},comparisons=scores.generations||[];
  displayFlow(d);riskOverview(d.chow_risk);jointOverview(j,d.playable_pair);modelRecords(m,j);luckyResults(l);
  confirmationRatings(scores);jointRatings(d.joint_ratings||[],d.joint_formal,comparisons);drawCharts(d);
  drawRows("score-rows",[...r].reverse(),[v=>"S"+v.generation,v=>signed(v.net),v=>signed(v.paired_net),v=>ci(v.paired_net_ci95),v=>fmt(v.walls)],"尚无独立确认赛。");
  historyRows();paintWarnings(d);
}
function paintWarnings(d){
  const l=d.lucky||{},mode=stageMode(d),held=["paused","pausing","resuming"].includes(mode);
  $("sample-cadence").textContent=mode==="resuming"?"等待恢复后的首次采样":held?"采样与存档已暂停":d.chow_risk?.mode==="online-v1"?"在线训练每 15 秒刷新":d.chow_risk?"训练进度每分钟刷新":"每分钟更新 · 每 10 分钟存档";
  $("clock").textContent=(held?"上次调度检查 ":"调度器最近检查 ")+stamp(d.scheduler_at,true)+"  ·  北京时间";
  const warnings=(d.errors||[]).filter(v=>!held || (!v.includes("三分钟没有写入状态")&&!v.includes("仍未收到调度器的新采样")));
  if(mode==="resume_overdue" && !warnings.some(v=>v.includes("仍未收到调度器的新采样")))warnings.push("恢复训练后超过三分钟仍未收到调度器的新采样。");
  if(!held && (!d.scheduler_at || Date.now()-Date.parse(d.scheduler_at)>6*60000) && !warnings.some(v=>v.includes("调度器")))warnings.push("本机调度记录未更新，页面保留最近一次结果。");
  if(!held && !d.joint?.local_cuda && (!l.sampled_at || Date.now()-Date.parse(l.sampled_at)>15*60000) && !warnings.some(v=>v.includes("π")))warnings.push("π 采样已延迟。");
  $("notice").textContent=[...new Set(warnings)].join(" \n");$("notice").hidden=!warnings.length;
}
async function refreshPublicLink() {
  const box = $("public-url");
  try {
    const response = await dashboardFetch("/api/public-access", {cache:"no-store", signal:AbortSignal.timeout(3000)});
    const info = await response.json();
    if (!response.ok || !info.url) throw Error();
    const link = el("a", info.url);
    link.href = info.url;
    box.replaceChildren(document.createTextNode("外网入口  "), link);
    $("copy-public-link").hidden=false;
  } catch {
    box.textContent = "外网入口尚未连接";
    $("copy-public-link").hidden=true;
    $("copy-status").textContent="";
  }
  $("public-access").hidden = false;
}
async function copyPublicLink(){
  const link=$("public-url").querySelector("a");
  if(!link)return;
  const message=$("copy-status");
  try{
    await navigator.clipboard.writeText(link.href);
    message.textContent="公网链接已复制。";
  }catch{
    message.textContent="可从上方的外网入口手动复制链接。";
  }
}
async function refresh(){
  void readControl();
  if(loading)return;loading=true;$("refresh").disabled=true;
  void refreshPublicLink();
  try{const response=await dashboardFetch("/api/status",{cache:"no-store",signal:AbortSignal.timeout(25000)});if(!response.ok)throw Error();const result=await response.json();state=result;paint(result);}
  catch{ $("notice").hidden=false;$("notice").textContent=state?"刷新失败，保留上次成功读取的数据，稍后自动重试。":"暂时无法读取训练记录，稍后自动重试。"; }
  finally{loading=false;$("refresh").disabled=false;if(refreshAfterLoad){refreshAfterLoad=false;void refresh();}}
}
$("refresh").addEventListener("click",refresh);
$("online-current").addEventListener("click",()=>selectGeneration(false));
$("online-previous").addEventListener("click",()=>selectGeneration(true));
$("control-pause").addEventListener("click",()=>changeControl("pause"));
$("control-resume").addEventListener("click",()=>changeControl("resume"));
$("copy-public-link").addEventListener("click",copyPublicLink);
$("period").addEventListener("change",()=>{page=0;historyRows();});
$("prev").addEventListener("click",()=>{if(page>0)page--;historyRows();});
$("next").addEventListener("click",()=>{page++;historyRows();});
let ticks=0;
refresh();const interval=setInterval(()=>{
  ticks=(ticks+1)%4;
  if(!document.hidden && !loading && (!state || !ticks || state.chow_risk?.mode==="online-v1"))refresh();
},15000);
$("s-archive").addEventListener("toggle",()=>{if(state && $("s-archive").open)drawCharts(state);});
window.addEventListener("resize",()=>{if(state)drawCharts(state);},{signal});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();},{signal});

signal.addEventListener("abort",()=>{clearInterval(interval);clearTimeout(controlTimer);state=null;},{once:true});
}
