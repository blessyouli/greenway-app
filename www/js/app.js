/* 臻慧徒步 PWA —— 记录 / 分享 / 线路库 */
(function(){
"use strict";

// ---------- 工具 ----------
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const R = 6371000;
function haversine(a,b){
  const toR=x=>x*Math.PI/180;
  const dLat=toR(b.lat-a.lat), dLng=toR(b.lng-a.lng);
  const s=Math.sin(dLat/2)**2 + Math.cos(toR(a.lat))*Math.cos(toR(b.lat))*Math.sin(dLng/2)**2;
  return 2*R*Math.asin(Math.min(1,Math.sqrt(s)));
}
const fmtDist = m => (m/1000).toFixed(2);
const fmtTime = sec => { const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=Math.floor(sec%60);
  return (h?String(h).padStart(2,'0')+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0'); };
const uid = () => 'r'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
function paceStr(distanceM, sec){ if(distanceM<50) return '--'; const spk=sec/(distanceM/1000); const m=Math.floor(spk/60), s=Math.round(spk%60); return m+"'"+String(s).padStart(2,'0')+'"'; }
function speak(text){ if(!('speechSynthesis' in window)) return; try{ const u=new SpeechSynthesisUtterance(text); u.lang='zh-CN'; u.rate=1; speechSynthesis.cancel(); speechSynthesis.speak(u); }catch(e){} }
function toast(msg){ const t=$('#toast'); t.textContent=msg; t.hidden=false; clearTimeout(t._t); t._t=setTimeout(()=>t.hidden=true,2200); }
// ---------- 原生(Capacitor)能力 ----------
function isNative(){ return !!window.Capacitor; }
function capPlugin(name){ try{ return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name]; }catch(e){ return null; } }
function blobToBase64(blob){ return new Promise((res,rej)=>{ const r=new FileReader(); r.onloadend=()=>{ const d=String(r.result||''); res(d.indexOf(',')>=0?d.split(',')[1]:d); }; r.onerror=rej; r.readAsDataURL(blob); }); }
// 保存或分享：原生用 Filesystem+Share，网页用下载链接
async function saveOrShare(blob, filename){
  filename = String(filename||'足迹').replace(/[\\/:*?"<>|]/g,'_');
  const FS=capPlugin('Filesystem'), SH=capPlugin('Share');
  if(FS && SH){
    let b64;
    try{ b64=await blobToBase64(blob); }catch(e){ toast('读取数据失败'); return false; }
    const D=FS.Directory||{};
    const dirs=[D.Documents||'DOCUMENTS', D.Data||'DATACACHE', D.Cache||'CACHE', D.Library||'LIBRARY'];
    let uri=null;
    for(const d of dirs){
      if(!d) continue;
      try{ const w=await FS.writeFile({ path:filename, data:b64, directory:d, recursive:true }); if(w&&w.uri){ uri=w.uri; break; } }
      catch(e){ /* 试下一个目录 */ }
    }
    if(uri){
      try{ await SH.share({ title:'臻慧徒步', url:uri, dialogTitle:'保存或分享' }); toast('已生成，可在弹窗里保存/分享'); }
      catch(e){ toast('已保存到手机（分享已取消）'); }
      return true;
    }
    toast('保存失败：手机目录不可写'); return false;
  }
  downloadBlob(blob, filename); return true;
}
function galleryPlugin(){ try{ return (window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.Gallery)||null; }catch(e){ return null; } }
async function saveToGallery(blob, filename, mime){
  filename=String(filename||'足迹').replace(/[\\/:*?"<>|]/g,'_');
  const G=galleryPlugin();
  if(G){
    try{ const b64=await blobToBase64(blob);
      const r=await G.save({ base64:b64, mime:(mime||blob.type||'application/octet-stream'), name:filename });
      if(r&&r.saved){ toast('已存到相册'); return true; }
      toast('存相册失败，改用分享'); return await saveOrShare(blob, filename);
    }catch(e){ toast('存相册失败：'+(e.message||e)); return false; }
  }
  downloadBlob(blob, filename); toast('已下载（浏览器无法直接存相册）'); return true;
}
// 自建确认框（Capacitor 禁用原生 confirm）
let _cfCb=null;
function askConfirm(msg, onYes, title){ $('#cfTitle').textContent=title||'请确认'; $('#cfMsg').textContent=msg; _cfCb=onYes; $('#modalConfirm').hidden=false; }
$('#btnCfYes').addEventListener('click',()=>{ $('#modalConfirm').hidden=true; if(_cfCb){ const f=_cfCb; _cfCb=null; f(); } });
$('#btnCfNo').addEventListener('click',()=>{ $('#modalConfirm').hidden=true; _cfCb=null; });
function downscaleDataUrl(dataUrl, maxSide, quality){
  return new Promise((res,rej)=>{ const img=new Image(); img.onload=()=>{ let w=img.width,h=img.height; const s=Math.min(1,maxSide/Math.max(w,h)); w=Math.round(w*s); h=Math.round(h*s);
    const cv=document.createElement('canvas'); cv.width=w; cv.height=h; cv.getContext('2d').drawImage(img,0,0,w,h); res(cv.toDataURL('image/jpeg',quality)); }; img.onerror=rej; img.src=dataUrl; });
}

// 运动类型：图标/名称/MET 粗略耗能系数
const TYPE = { hike:{icon:'🚶',label:'徒步',met:6.0}, bike:{icon:'🚴',label:'骑行',met:8.0}, run:{icon:'🏃',label:'跑步',met:9.8} };
const tIcon = t => (TYPE[t]||TYPE.hike).icon;
const tLabel = t => (TYPE[t]||TYPE.hike).label;
function calories(type, weightKg, hours){ return Math.round(((TYPE[type]||TYPE.hike).met)*weightKg*hours); }

// ---------- 存储 (IndexedDB) ----------
const DB={ name:'ecohealth', ver:2, routes:'routes', kv:'kv', steps:'steps' };
let _db;
function openDB(){ return new Promise((res,rej)=>{
  const req=indexedDB.open(DB.name,DB.ver);
  req.onupgradeneeded=e=>{ const d=e.target.result;
    if(!d.objectStoreNames.contains(DB.routes)) d.createObjectStore(DB.routes,{keyPath:'id'});
    if(!d.objectStoreNames.contains(DB.kv)) d.createObjectStore(DB.kv);
    if(!d.objectStoreNames.contains(DB.steps)) d.createObjectStore(DB.steps,{keyPath:'day'}); };
  req.onsuccess=()=>{_db=req.result;res(_db)}; req.onerror=()=>rej(req.error);
});}
function tx(store,mode){ return _db.transaction(store,mode).objectStore(store); }
function idbPut(store,val,key){ return new Promise((res,rej)=>{ const r= key?tx(store,'readwrite').put(val,key):tx(store,'readwrite').put(val); r.onsuccess=()=>res(); r.onerror=()=>rej(r.error); }); }
function idbGetAll(store){ return new Promise((res,rej)=>{ const r=tx(store,'readonly').getAll(); r.onsuccess=()=>res(r.result||[]); r.onerror=()=>rej(r.error); }); }
function idbGet(store,key){ return new Promise((res,rej)=>{ const r=tx(store,'readonly').get(key); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
function idbDel(store,key){ return new Promise((res,rej)=>{ const r=tx(store,'readwrite').delete(key); r.onsuccess=()=>res(); r.onerror=()=>rej(r.error); }); }

// ---------- 设置 ----------
let settings={ name:'', weight:60, sync:true, basemap:'street', voiceOn:false, voicePace:true, voiceKm:1, fitRemind:false, stride:0.68, stepGoal:8000, stepsSync:true };
async function loadSettings(){ const v=await idbGet(DB.kv,'settings'); if(v) settings=Object.assign(settings,v); }
async function saveSettings(){ await idbPut(DB.kv,settings,'settings'); }

// ---------- 服务器 ----------
const API = (window.Capacitor ? 'https://blessyou.net.cn/rights/greenway/api.php' : 'api.php');
// ---------- 账号会话 ----------
let me=null, token='';
function loadSession(){ try{ const s=JSON.parse(localStorage.getItem('eh_session')||'null'); if(s&&s.token){ token=s.token; me=s.user||null; } }catch(e){} }
function saveSession(){ try{ localStorage.setItem('eh_session', JSON.stringify({token,user:me})); }catch(e){} }
function clearSession(){ token=''; me=null; try{ localStorage.removeItem('eh_session'); }catch(e){} }
async function apiPost(action,data){ data=data||{}; try{ const r=await fetch(API+'?action='+action,{method:'POST',headers:{'Content-Type':'application/json','X-Token':token},body:JSON.stringify(data)}); return await r.json(); }catch(e){ return {ok:false,error:'网络错误，请检查网址/服务器'}; } }
async function apiMe(){ try{ const r=await fetch(API+'?action=me',{headers:{'X-Token':token}}); return await r.json(); }catch(e){ return {ok:false}; } }
async function serverList(){
  try{ const r=await fetch(API+'?action=list',{cache:'no-store',headers:{'X-Token':token}}); if(!r.ok) throw 0; return await r.json(); }
  catch(e){ return null; }
}
async function serverGet(id){ try{ const r=await fetch(API+'?action=get&id='+encodeURIComponent(id),{headers:{'X-Token':token}}); if(!r.ok)throw 0; return await r.json(); }catch(e){ return null; } }
async function serverSave(route){ try{ const r=await fetch(API+'?action=save',{method:'POST',headers:{'Content-Type':'application/json','X-Token':token},body:JSON.stringify(route)}); return await r.json(); }catch(e){ return {ok:false}; } }
async function serverDelete(id){ try{ const r=await fetch(API+'?action=delete&id='+encodeURIComponent(id),{method:'POST',headers:{'Content-Type':'application/json','X-Token':token},body:'{}'}); return await r.json(); }catch(e){ return {ok:false}; } }

// ---------- 地图 ----------
let map, liveLine, liveMarker;
const BASEMAPS={
  street:{url:'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',attr:'© OpenStreetMap',maxZoom:19},
  satellite:{url:'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',attr:'Tiles © Esri — World Imagery',maxZoom:19}
};
function setBasemap(m){ if(!m) return; if(m._base){ m.removeLayer(m._base); } const b=BASEMAPS[settings.basemap]||BASEMAPS.street; m._base=L.tileLayer(b.url,{attribution:b.attr,maxZoom:b.maxZoom,crossOrigin:true}).addTo(m); m._base.bringToBack(); }
function toggleBasemap(){ settings.basemap=(settings.basemap==='satellite')?'street':'satellite'; saveSettings().catch(()=>{}); [map,detailMap,navMap].forEach(m=>setBasemap(m)); updateLayerBtns(); toast(settings.basemap==='satellite'?'卫星地图':'标准地图'); }
function updateLayerBtns(){ const t=settings.basemap==='satellite'?'🗺 标准':'🛰 卫星'; ['layerRecord','layerDetail','layerNav'].forEach(id=>{const el=document.getElementById(id); if(el)el.textContent=t;}); }
function initMap(){
  map = L.map('map',{zoomControl:true}).setView([39.9,116.4],13);
  setBasemap(map);
  liveLine = L.polyline([],{color:'#c0392b',weight:4}).addTo(map);
}
function centerMap(lat,lng){ if(map) map.setView([lat,lng], Math.max(map.getZoom(),15)); }

// ---------- 记录引擎 ----------
let rec=null; // {type,mode,points,markers,startedAt,pausedAccum,pausedAt,distanceM,ascentM,descentM,lastAlt,lastPos,nextKm,watchId}
let recMode='route';
// ---------- 后台/恢复：持久化进行中记录 + 屏幕唤醒锁 ----------
let wakeLock=null;
async function requestWakeLock(){ try{ if('wakeLock' in navigator && navigator.wakeLock) wakeLock=await navigator.wakeLock.request('screen'); }catch(e){} }
function releaseWakeLock(){ try{ if(wakeLock) wakeLock.release(); }catch(e){} wakeLock=null; }
function saveRec(){ if(!rec) return;
  const mk=(photos)=>rec.markers.map(m=>photos?m:Object.assign({},m,{photo:null}));
  const build=(photos)=>JSON.stringify({ type:rec.type, mode:rec.mode, startedAt:rec.startedAt, pausedAccum:rec.pausedAccum, pausedAt:rec.pausedAt,
    distanceM:rec.distanceM, ascentM:rec.ascentM, descentM:rec.descentM, nextKm:rec.nextKm, nextVoice:rec.nextVoice,
    lastPos:rec.lastPos, lastAlt:rec.lastAlt, points:rec.points, markers:mk(photos) });
  try{ localStorage.setItem('eh_rec', build(true)); }
  catch(e){ try{ localStorage.setItem('eh_rec', build(false)); }catch(e2){} } }
function loadRec(){ try{ return JSON.parse(localStorage.getItem('eh_rec')||'null'); }catch(e){ return null; } }
function clearRec(){ try{ localStorage.removeItem('eh_rec'); }catch(e){} }
function resumeSession(s){
  rec={ type:s.type, mode:s.mode||'route', points:s.points||[], markers:s.markers||[], startedAt:s.startedAt||now(),
        pausedAccum:s.pausedAccum||0, pausedAt:s.pausedAt||0, distanceM:s.distanceM||0, ascentM:s.ascentM||0, descentM:s.descentM||0,
        lastAlt:(s.lastAlt==null?null:s.lastAlt), lastPos:s.lastPos||null, nextKm:s.nextKm||1000,
        nextVoice:s.nextVoice||(Math.max(0.1,(settings.voiceKm||1))*1000), watchId:null };
  recMode=rec.mode;
  $('#ctrlIdle').hidden=true; $('#ctrlActive').hidden=false;
  $$('.mode-btn').forEach(x=>x.classList.toggle('active',x.dataset.mode===recMode));
  if(liveLine && window.L){ try{ liveLine.setLatLngs((rec.points||[]).map(p=>[p[0],p[1]])); }catch(e){} }
  renderMarkersMini(); updateLiveUI(rec.lastAlt);
  $('#btnPause').textContent = rec.pausedAt ? '▶ 继续' : '⏸ 暂停';
  startGeo();
  tick(); requestWakeLock();
}
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'){ if(rec){ requestWakeLock(); if(rec.watchId==null) startGeo(); } }
  else { saveRec(); }
});
function now(){return Date.now();}
function elapsedSec(){ if(!rec) return 0; let t=(now()-rec.startedAt-rec.pausedAccum)/1000; if(rec.pausedAt) t=(rec.pausedAt-rec.startedAt-rec.pausedAccum)/1000; return Math.max(0,t); }

function startRecording(type){
  if(!navigator.geolocation){ toast('该浏览器不支持定位'); return; }
  rec={ type, mode:recMode, points:[], markers:[], startedAt:now(), pausedAccum:0, pausedAt:0,
        distanceM:0, ascentM:0, descentM:0, lastAlt:null, lastPos:null, nextKm:1000, nextVoice:Math.max(0.1,(settings.voiceKm||1))*1000, watchId:null, steps:0 };
  $('#ctrlIdle').hidden=true; $('#ctrlActive').hidden=false;
  $('#sDist').textContent='0.00'; $('#sPace').textContent='--'; $('#sTime').textContent='00:00'; $('#sAlt').textContent='--'; $('#sCal').textContent='0';
  if(liveLine){ try{ liveLine.setLatLngs([]); }catch(e){} } $('#markersMini').innerHTML='';
  startGeo();
  tick(); saveRec(); requestWakeLock();
  toast('开始'+tLabel(type)+' '+tIcon(type));
}
function onErr(e){ $('#gpsStatus').textContent='定位失败：'+(e.message||'请检查GPS/权限'); $('#gpsStatus').className='gps-status'; }
// 原生后台定位（Capacitor 壳内）
function nativeBG(){ try{ return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.BackgroundGeolocation; }catch(e){ return null; } }
function startGeo(){
  const geo = (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation) || null;
  const bg = nativeBG();
  // 后台插件（切到别的 App / 锁屏时继续记录）
  if(bg){
    window.backgroundGeolocationCallback=function(loc){ try{ const c=(loc&&loc.coords)?loc.coords:loc; if(c&&c.latitude!=null) handleCoords(c); }catch(e){} };
    try{ bg.register({ startGps:true, distanceFilter:5, notificationTitle:'臻慧徒步', notificationContent:'正在记录你的运动轨迹…' }).catch(()=>{}); }catch(e){}
  }
  // 前台：先申请权限，再用浏览器定位（与网页一致，最稳）
  const beginWatch=()=>{ if(rec && rec.watchId==null){ try{ rec.watchId=navigator.geolocation.watchPosition(onPos,onErr,{enableHighAccuracy:true,maximumAge:1000,timeout:15000}); }catch(e){} } };
  if(geo && geo.requestPermissions){ geo.requestPermissions().then(beginWatch).catch(beginWatch); }
  else { beginWatch(); }
}
function stopGeo(){ const bg=nativeBG(); if(bg){ try{ bg.unregister(); }catch(e){} } if(rec&&rec.watchId){ try{ navigator.geolocation.clearWatch(rec.watchId); }catch(e){} rec.watchId=null; } }
function onPos(p){ handleCoords(p.coords); }
function handleCoords(c){
  if(!rec) return;
  const pos={lat:c.latitude,lng:c.longitude};
  const alt = (c.altitude!=null && !isNaN(c.altitude))? c.altitude : null;
  p_acc = c.accuracy||0;
  // 距离/海拔增量
  if(rec.lastPos){
    const d=haversine(rec.lastPos,pos);
    if(d<150){ // 过滤异常跳点
      rec.distanceM+=d;
      rec.points.push([pos.lat,pos.lng,alt,now()]);
    }
    if(alt!=null && rec.lastAlt!=null){ const da=alt-rec.lastAlt; if(da>0)rec.ascentM+=da; else rec.descentM+=(-da); }
  } else { rec.points.push([pos.lat,pos.lng,alt,now()]); }
  rec.lastPos=pos; if(alt!=null) rec.lastAlt=alt;

  // 每 1 公里自动标志点
  while(rec.distanceM>=rec.nextKm){
    addMarker({auto:true});
    rec.nextKm+=1000;
  }
  // 语音提醒（每 N 公里）
  if(settings.voiceOn){
    while(rec.distanceM>=rec.nextVoice){
      const km=(rec.nextVoice/1000).toFixed(rec.nextVoice%1000?1:0);
      let msg='已行进'+km+'公里';
      if(settings.voicePace) msg+='，配速'+paceStr(rec.distanceM,elapsedSec())+'每公里';
      msg+='，用时'+fmtTime(elapsedSec());
      speak(msg);
      rec.nextVoice+=Math.max(0.1,(settings.voiceKm||1))*1000;
    }
  }
  updateLiveUI(alt);
  if(liveLine){ try{ liveLine.addLatLng([pos.lat,pos.lng]); }catch(e){} }
  if(rec.points.length<=2) centerMap(pos.lat,pos.lng);
  if(now()-(rec._ls||0)>5000){ rec._ls=now(); saveRec(); }
}
function updateLiveUI(alt){
  $('#sDist').textContent=fmtDist(rec.distanceM);
  $('#sPace').textContent = paceStr(rec.distanceM, elapsedSec());
  $('#sAlt').textContent = alt!=null? Math.round(alt) : '--';
  $('#sCal').textContent = calories(rec.type, settings.weight||60, elapsedSec()/3600);
  $('#gpsStatus').textContent='GPS 定位中 · 精度 '+Math.round(p_acc||0)+'m'; $('#gpsStatus').className='gps-status ok';
}
let p_acc=0;
function tick(){ if(!rec)return; $('#sTime').textContent=fmtTime(elapsedSec()); rec._t=setTimeout(tick,1000); }

function pauseToggle(){
  if(!rec) return;
  if(rec.pausedAt){ rec.pausedAccum+=(now()-rec.pausedAt)/1000; rec.pausedAt=0; $('#btnPause').textContent='⏸ 暂停'; }
  else { rec.pausedAt=now(); $('#btnPause').textContent='▶ 继续'; }
  saveRec();
}
function stopRecording(){
  if(!rec) return;
  stopGeo(); clearTimeout(rec._t);
  const route=buildRoute();
  rec=null; $('#ctrlIdle').hidden=false; $('#ctrlActive').hidden=true;
  clearRec(); releaseWakeLock();
  if(route.points.length<2 && route.markers.length===0){ toast('未采集到轨迹，已丢弃'); if(liveLine){try{liveLine.setLatLngs([]);}catch(e){}} return; }
  openSaveModal(route);
}
function buildRoute(){
  const hrs=elapsedSec()/3600, steps=rec.steps||0;
  const route={
    id:uid(), type:rec.type, mode:recMode, name:'', createdAt:rec.startedAt, updatedAt:now(),
    owner:(me&&me.nickname)||'', uid:(me&&me.uid)||'', weight:settings.weight||60,
    durationSec:Math.round(hrs*3600), distanceM:Math.round(rec.distanceM),
    ascentM:Math.round(rec.ascentM), descentM:Math.round(rec.descentM),
    calories:calories(rec.type,settings.weight||60,hrs),
    points:rec.points, markers:rec.markers, synced:false, steps:steps
  };
  // 步幅/步频：仅步行类（徒步/跑步），距离与步数都有效时计算
  if((rec.type==='hike'||rec.type==='run') && steps>10 && route.distanceM>50){
    route.strideCm=Math.round(route.distanceM/steps*100);      // 厘米/步
    route.cadenceSpm=Math.round(steps/(hrs*60||1));            // 步/分钟
  }
  return route;
}

// ---------- 标志点 ----------
function addMarker(opt){
  opt=opt||{};
  if(!rec||!rec.lastPos){ if(!opt.silent) toast('尚未取得定位'); return null; }
  const prev=rec.markers[rec.markers.length-1];
  const distFromPrev = prev? (rec.distanceM - prev.cumDistM) : rec.distanceM;
  const m={ id:uid(), lat:rec.lastPos.lat, lng:rec.lastPos.lng,
    alt:rec.lastAlt, ts:now(), distFromPrevM:Math.round(distFromPrev),
    cumDistM:Math.round(rec.distanceM), auto:!!opt.auto, photo:opt.photo||null, note:opt.note||'' };
  rec.markers.push(m);
  if(map && window.L){ try{ L.circleMarker([m.lat,m.lng],{radius:6,color:opt.auto?'#e67e22':'#c0392b',fillColor:opt.auto?'#e67e22':'#c0392b',fillOpacity:1}).addTo(map).bindTooltip((opt.auto?'1km ':'')+fmtDist(m.cumDistM)+'km'); }catch(e){} }
  renderMarkersMini();
  saveRec();
  return m;
}
function renderMarkersMini(){
  const box=$('#markersMini'); if(!rec){box.innerHTML='';return;}
  box.innerHTML=rec.markers.slice().reverse().map(m=>
    `<div class="mk-item">${m.photo?`<img src="${m.photo}"/>`:'<span style="width:44px;height:44px;border-radius:6px;background:#f0e6dd;display:flex;align-items:center;justify-content:center">📍</span>'}
     <div><b>${fmtDist(m.cumDistM)} km</b><div style="color:#8a8a8a;font-size:12px">${m.auto?'自动1km':'手动'} · 距上点 ${fmtDist(m.distFromPrevM)}km${m.alt!=null?' · '+Math.round(m.alt)+'m':''}</div></div>
     <span class="mk-tag ${m.auto?'mk-auto':''}">${new Date(m.ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</span></div>`
  ).join('');
}

// ---------- 拍照 ----------
$('#btnMark').addEventListener('click',()=>{ if(!rec||!rec.lastPos){ toast('尚未取得定位'); return; } $('#markName').value=''; $('#markInfo').textContent='当前位置：累计 '+fmtDist(rec.distanceM)+' km'+(rec.lastAlt!=null?' · 海拔 '+Math.round(rec.lastAlt)+' m':''); $('#modalMark').hidden=false; });
$('#btnMarkCancel').addEventListener('click',()=>{ $('#modalMark').hidden=true; });
$('#btnMarkOk').addEventListener('click',()=>{ const note=$('#markName').value.trim(); $('#modalMark').hidden=true; if(addMarker({note})) toast('已添加标志点'); });
$('#btnPhoto').addEventListener('click',async()=>{
  if(!rec||!rec.lastPos){ toast('尚未取得定位'); return; }
  const Cam=capPlugin('Camera');
  if(Cam){
    try{
      const res=await Cam.getPhoto({ quality:72, allowEditing:false, resultType:'dataUrl', source:'PROMPT' });
      const dataUrl=res.dataUrl||res.webPath;
      if(dataUrl){ const small=await downscaleDataUrl(dataUrl,1024,0.72); const m=addMarker({photo:small}); if(m) toast('已拍照标记'); }
    }catch(e){ /* 用户取消 */ }
  } else {
    $('#filePhoto').click();
  }
});
$('#filePhoto').addEventListener('change',async e=>{
  const f=e.target.files[0]; if(!f) return;
  try{ const dataUrl=await downscale(f,1024,0.72); const m=addMarker({photo:dataUrl}); if(m) toast('已拍照标记'); }
  catch(err){ toast('拍照处理失败'); }
  e.target.value='';
});
function downscale(file,maxSide,quality){
  return new Promise((res,rej)=>{
    const img=new Image(); const url=URL.createObjectURL(file);
    img.onload=()=>{ let {width:w,height:h}=img; const s=Math.min(1,maxSide/Math.max(w,h));
      w=Math.round(w*s); h=Math.round(h*s);
      const cv=document.createElement('canvas'); cv.width=w; cv.height=h;
      cv.getContext('2d').drawImage(img,0,0,w,h);
      URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg',quality)); };
    img.onerror=rej; img.src=url;
  });
}

// ---------- 保存弹层 ----------
let pendingRoute=null;
async function reverseGeocode(lat,lng){
  try{
    const url='https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat='+lat+'&lon='+lng+'&zoom=13&accept-language=zh-CN';
    const r=await fetch(url,{headers:{'Accept':'application/json'}}); if(!r.ok) return '';
    const j=await r.json(); const a=j.address||{};
    return a.city||a.town||a.village||a.county||a.district||a.suburb||a.state||'';
  }catch(e){ return ''; }
}
function openSaveModal(route){
  pendingRoute=route;
  const d=new Date(route.createdAt); const ds=d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate());
  const nameEl=$('#saveName'); nameEl.value=ds; nameEl._edited=false; nameEl.oninput=()=>{ nameEl._edited=true; };
  $('#saveSummary').innerHTML =
    `类型：${tIcon(route.type)} ${tLabel(route.type)} · ${route.mode==='fitness'?'💪 健身':'🧭 新路线'}<br>距离：${fmtDist(route.distanceM)} km · 时长：${fmtTime(route.durationSec)}<br>爬升：${route.ascentM} m · 耗能：约 ${route.calories} 千卡<br>标志点：${route.markers.length} 个`;
  $('#modalSave').hidden=false;
  const p=(route.points&&route.points[0])||null;
  if(p){ reverseGeocode(p[0],p[1]).then(place=>{ route.place=place; if(place && !nameEl._edited) nameEl.value=place+'-'+ds; }); }
}
$('#btnSaveCancel').addEventListener('click',()=>{ $('#modalSave').hidden=true; pendingRoute=null; liveLine.setLatLngs([]); });
$('#btnSaveOk').addEventListener('click',async()=>{
  if(!pendingRoute) return;
  pendingRoute.name=$('#saveName').value||'未命名线路';
  $('#modalSave').hidden=true;
  try{ await idbPut(DB.routes,pendingRoute); toast('已保存到本机'); }
  catch(e){ toast('本机存储受限，请用网站地址访问'); }
  if(settings.sync){ const r=await serverSave(pendingRoute); if(r&&r.ok){pendingRoute.synced=true; try{await idbPut(DB.routes,pendingRoute);}catch(e){} toast('已同步到网站');} }
  liveLine.setLatLngs([]);
  openShare(pendingRoute);
});

// ---------- 线路库 ----------
let libSource='local', libMode='';
$$('.chip[data-src]').forEach(c=>c.addEventListener('click',()=>{ $$('.chip[data-src]').forEach(x=>x.classList.remove('active')); c.classList.add('active'); libSource=c.dataset.src; loadLibrary(libSource); }));
$$('.chip.mode').forEach(c=>c.addEventListener('click',()=>{ $$('.chip.mode').forEach(x=>x.classList.remove('active')); c.classList.add('active'); libMode=c.dataset.mode; loadLibrary(libSource); }));
async function loadLibrary(src){
  const box=$('#libList'); box.innerHTML='<div class="empty">加载中…</div>';
  let list=[];
  if(src==='local'){ list=(await idbGetAll(DB.routes)).sort((a,b)=>b.createdAt-a.createdAt); }
  else { const s=await serverList(); if(s===null){ box.innerHTML='<div class="empty">无法连接网站线路库。<br>请确认已上传 api.php 且 data 目录可写。</div>'; return;} list=s; }
  if(libMode){ list=list.filter(r=>(r.mode||'route')===libMode); }
  if(!list.length){ box.innerHTML='<div class="empty">'+(src==='local'?'还没有记录，去「记录」页开始一次吧。':'网站上还没有你可见的线路。')+'</div>'; return; }
  box.innerHTML=list.map(r=>routeCard(r,src)).join('');
  $$('.route-card').forEach(el=>el.addEventListener('click',()=>openDetail(el.dataset.id,src)));
}
function routeCard(r,src){
  const thumb=(r.markers&&r.markers.find(m=>m.photo)||{}).photo;
  const typeBadge='<span class="badge '+(r.type==='bike'?'bike':r.type==='run'?'run':'')+'">'+tLabel(r.type)+'</span>';
  const modeBadge=r.mode==='fitness'?'<span class="badge fit">💪 健身</span>':'';
  const srcBadge=src==='server'?'<span class="badge server">网站</span>':'';
  return `<div class="route-card" data-id="${r.id}" data-src="${src}">
    ${thumb?`<img class="route-thumb" src="${thumb}"/>`:`<div class="route-thumb" style="display:flex;align-items:center;justify-content:center;font-size:24px">${tIcon(r.type)}</div>`}
    <div class="route-info"><h4>${escapeHtml(r.name||'未命名')}</h4>
      <div class="route-meta"><span>${fmtDist(r.distanceM||0)} km</span><span>${new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>${r.owner?'<span>'+escapeHtml(r.owner)+'</span>':''}</div>
      <div class="route-meta" style="margin-top:4px">${typeBadge}${modeBadge}${srcBadge}</div>
    </div></div>`;
}
function escapeHtml(s){ return String(s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

// ---------- 详情 ----------
let detailMap=null, currentDetail=null, currentDetailSrc='local';
async function openDetail(id,src){
  let route = src==='server'? await serverGet(id) : await idbGet(DB.routes,id);
  if(!route){ toast('加载失败'); return; }
  currentDetail=route; currentDetailSrc=src;
  switchView('detail');
  $('#detailTitle').textContent=tIcon(route.type)+' '+(route.name||'未命名线路');
  $('#detailStats').innerHTML=
    `<div class="stat"><span class="v">${fmtDist(route.distanceM)}</span><span class="l">公里</span></div>
     <div class="stat"><span class="v">${fmtTime(route.durationSec)}</span><span class="l">时长</span></div>
     <div class="stat"><span class="v">${route.ascentM||0}</span><span class="l">爬升m</span></div>
     <div class="stat"><span class="v">${route.calories||0}</span><span class="l">千卡</span></div>`;
  // 地图
  if(!detailMap){ detailMap=L.map('detailMap'); }
  setBasemap(detailMap);
  detailMap.eachLayer(l=>{ if(l instanceof L.Polyline||l instanceof L.CircleMarker) detailMap.removeLayer(l); });
  const latlngs=(route.points||[]).map(p=>[p[0],p[1]]);
  if(latlngs.length) { L.polyline(latlngs,{color:'#c0392b',weight:4}).addTo(detailMap); detailMap.fitBounds(latlngs,{padding:[20,20]}); }
  else detailMap.setView([39.9,116.4],12);
  (route.markers||[]).forEach(m=>{ L.circleMarker([m.lat,m.lng],{radius:6,color:m.auto?'#e67e22':'#c0392b',fillColor:m.auto?'#e67e22':'#c0392b',fillOpacity:1}).addTo(detailMap).bindTooltip(fmtDist(m.cumDistM)+'km'); });
  setTimeout(()=>detailMap.invalidateSize(),100);
  // 标志点相册
  const withPhoto=(route.markers||[]).filter(m=>m.photo);
  $('#detailMarkers').innerHTML = withPhoto.length? withPhoto.map(m=>
    `<div class="g-item"><img src="${m.photo}"/><div class="g-cap">${fmtDist(m.cumDistM)}km${m.alt!=null?' · '+Math.round(m.alt)+'m':''}</div></div>`).join('')
    : '<div class="empty">本次记录没有拍照标志点</div>';
  // 按钮
  $('#btnSync').hidden = (src!=='local');
  $('#btnDelete').hidden = (src!=='local');
}
$('#btnBackDetail').addEventListener('click',()=>{ switchView('library'); loadLibrary(libSource); });
$('#btnSync').addEventListener('click',async()=>{ if(!currentDetail)return; const r=await serverSave(currentDetail); if(r&&r.ok){currentDetail.synced=true;await idbPut(DB.routes,currentDetail);toast('已同步到网站');} else toast('同步失败，检查服务器'); });
$('#btnDelete').addEventListener('click',()=>{ if(!currentDetail)return; askConfirm('删除本机这条记录？', async()=>{ await idbDel(DB.routes,currentDetail.id); toast('已删除'); switchView('library'); loadLibrary('local'); }); });

// 分享/导出
$('#btnShare').addEventListener('click',async()=>{
  if(!currentDetail)return;
  const blob=new Blob([JSON.stringify(currentDetail)],{type:'application/json'});
  await saveOrShare(blob,(currentDetail.name||'route').replace(/[\\\/:*?"<>|]/g,'')+'.json');
});
$('#btnImport').addEventListener('click',()=>$('#fileImport').click());
$('#fileImport').addEventListener('change',async e=>{
  const f=e.target.files[0]; if(!f)return;
  try{ const txt=await f.text(); const r=JSON.parse(txt); if(!r.points&&!r.markers) throw 0;
    r.id=r.id||uid(); r.owner=r.owner||settings.name||''; await idbPut(DB.routes,r);
    toast('导入成功，已加入本机线路'); loadLibrary('local');
  }catch(err){ toast('文件无法识别'); }
  e.target.value='';
});

// ---------- 视图切换 ----------
function switchView(v){
  $$('.view').forEach(s=>s.hidden=true);
  $('#view-'+v).hidden=false;
  $$('.tab').forEach(t=>t.classList.toggle('active',t.dataset.view===v||(v==='detail'&&t.dataset.view==='library')));
  if(v==='record'){ setTimeout(()=>map&&map.invalidateSize(),80); }
}
$$('.tab').forEach(t=>t.addEventListener('click',(e)=>{ if(!t.dataset.view) return; e.preventDefault(); const v=t.dataset.view; switchView(v); if(v==='library')loadLibrary(libSource); if(v==='stats')renderStats(); if(v==='report')renderReport(); if(v==='steps')renderSteps(); }));

// ---------- 活动统计（周/月/年） ----------
function fmtDurShort(sec){ sec=Math.round(sec||0); const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60); return h?(h+'h'+m+'m'):(m+'m'); }
async function renderStats(){
  const routes=await idbGetAll(DB.routes);
  const now=Date.now(), D=86400000;
  const periods=[['近一周',7],['近一月',30],['近一年',365]];
  let html='';
  for(const [label,days] of periods){
    const from=now-days*D;
    const rs=routes.filter(r=>(r.createdAt||0)>=from);
    const dist=rs.reduce((a,r)=>a+(r.distanceM||0),0);
    const dur=rs.reduce((a,r)=>a+(r.durationSec||0),0);
    const cal=rs.reduce((a,r)=>a+(r.calories||0),0);
    const asc=rs.reduce((a,r)=>a+(r.ascentM||0),0);
    html+=`<div class="stat-card"><div class="stat-head">${label} · ${rs.length} 次活动</div>
      <div class="stat-grid">
        <div><b>${fmtDist(dist)}</b><span>公里</span></div>
        <div><b>${fmtDurShort(dur)}</b><span>时长</span></div>
        <div><b>${cal}</b><span>千卡</span></div>
        <div><b>${paceStr(dist,dur)}</b><span>配速/km</span></div>
      </div>
      <div class="stat-grid" style="margin-top:8px"><div><b>${asc}</b><span>累计爬升 m</span></div>
        <div><b>${rs.length?(dist/rs.length/1000).toFixed(1):'0'}</b><span>平均 km/次</span></div>
        <div><b>${rs.length?(cal/rs.length).toFixed(0):'0'}</b><span>平均 千卡/次</span></div>
        <div><b>${rs.length?Math.round(dur/rs.length/60):'0'}</b><span>平均 分/次</span></div>
      </div></div>`;
  }
  $('#statsBox').innerHTML=html;
}

// ---------- 账号 / 资料 ----------
function authErr(msg){ const el=$('#authErr'); if(msg){ el.textContent=msg; el.hidden=false; } else el.hidden=true; }
function applyMe(){ if(me&&me.weight){ const w=parseFloat(me.weight); if(w) settings.weight=w; } if(settings.sync===undefined) settings.sync=true; }
function showApp(){ $('#tabbar').hidden=false; $('#btnSettings').hidden=false;
  const s=loadRec();
  if(s && s.type){ switchView('record'); try{ resumeSession(s); toast('已恢复进行中的记录，继续跟踪'); }catch(e){ clearRec(); switchView('library'); loadLibrary('local'); } }
  else { switchView('library'); loadLibrary('local'); }
  checkWeightReminder();
}
function showAuth(){ $('#tabbar').hidden=true; $('#btnSettings').hidden=true; switchView('auth'); }
function fillProfile(){
  if(!me) return;
  $('#setName').value=me.nickname||''; $('#setPhone').value=me.phone||''; $('#setGender').value=me.gender||'';
  $('#setBirthday').value=me.birthday||''; $('#setHeight').value=me.height||''; $('#setWeight').value=me.weight||'';
  $('#setIdcard').value=me.idcard||''; $('#setPass').value=''; $('#setSync').checked=!!settings.sync;
  $('#setSecq').value=''; $('#setSeca').value=''; $('#setFitRemind').checked=!!settings.fitRemind; $('#profileHint').textContent='';
}
$('#btnSettings').addEventListener('click',fillProfile);
$('#btnSettings').addEventListener('click',()=>{ $('#modalSettings').hidden=false; });

// 登录 / 注册 切换
$$('.atab').forEach(t=>t.addEventListener('click',()=>{ $$('.atab').forEach(x=>x.classList.remove('active')); t.classList.add('active');
  const m=t.dataset.m; $('#authLogin').hidden=(m!=='login'); $('#authRegister').hidden=(m!=='register'); $('#authForgot').hidden=true; authErr(''); }));

// 找回密码流程
function showForgot(){ $('#authLogin').hidden=true; $('#authRegister').hidden=true; $('#authForgot').hidden=false; $('#fgStep2').hidden=true; authErr(''); }
function backLogin(){ $('#authForgot').hidden=true; $('#authLogin').hidden=false; $$('.atab').forEach(x=>x.classList.toggle('active',x.dataset.m==='login')); authErr(''); }
$('#btnForgot').addEventListener('click',showForgot);
$('#btnFgBack').addEventListener('click',backLogin);
$('#btnFgAsk').addEventListener('click',async()=>{
  const account=$('#fgAccount').value.trim(); if(!account){ authErr('请输入昵称或手机号'); return; }
  const r=await apiPost('forgot_question',{account});
  if(r.ok){ $('#fgQuestion').textContent=r.question; $('#fgStep2').hidden=false; authErr(''); }
  else authErr(r.error||'获取失败');
});
$('#btnFgReset').addEventListener('click',async()=>{
  const account=$('#fgAccount').value.trim(), answer=$('#fgAnswer').value.trim(), password=$('#fgPass').value;
  if(!answer){ authErr('请输入密保答案'); return; } if(password.length<6){ authErr('新密码至少 6 位'); return; }
  const r=await apiPost('forgot_reset',{account,answer,password});
  if(r.ok){ toast('密码已重置，请登录'); $('#fgAnswer').value=''; $('#fgPass').value=''; $('#fgStep2').hidden=true; backLogin(); }
  else authErr(r.error||'重置失败');
});

$('#btnDoLogin').addEventListener('click',async()=>{
  const account=$('#loginAccount').value.trim(), password=$('#loginPass').value;
  if(!account||!password){ authErr('请输入账号和密码'); return; }
  const r=await apiPost('login',{account,password});
  if(r.ok){ token=r.token; me=r.user; saveSession(); applyMe(); $('#loginPass').value=''; showApp(); toast('欢迎回来，'+me.nickname); }
  else authErr(r.error||'登录失败');
});
$('#btnDoRegister').addEventListener('click',async()=>{
  const data={nickname:$('#regNick').value.trim(),phone:$('#regPhone').value.trim(),password:$('#regPass').value,
    gender:$('#regGender').value,birthday:$('#regBirthday').value,height:$('#regHeight').value,weight:$('#regWeight').value,idcard:$('#regIdcard').value.trim(),
    secq:$('#regSecq').value.trim(),seca:$('#regSeca').value.trim()};
  const miss=[['nickname','请填写昵称'],['phone','请填写手机号'],['gender','请选择性别'],['birthday','请选择出生年月日'],['height','请填写身高'],['weight','请填写体重']];
  for(const [f,msg] of miss){ if(!data[f]){ authErr(msg); return; } }
  if(data.password.length<6){ authErr('密码至少 6 位'); return; }
  const r=await apiPost('register',data);
  if(r.ok){ token=r.token; me=r.user; saveSession(); applyMe(); showApp(); toast('注册成功，欢迎 '+me.nickname); }
  else { authErr(r.error||'注册失败'); if(r.field) { const el=$('#reg'+r.field.charAt(0).toUpperCase()+r.field.slice(1)); if(el) el.focus(); } }
});
$('#btnLogout').addEventListener('click',async()=>{
  await apiPost('logout',{}); clearSession(); $('#modalSettings').hidden=true; showAuth(); toast('已退出登录');
});
$('#btnSaveSettings').addEventListener('click',async()=>{
  const data={nickname:$('#setName').value.trim(),phone:$('#setPhone').value.trim(),gender:$('#setGender').value,
    birthday:$('#setBirthday').value,height:$('#setHeight').value,weight:$('#setWeight').value,idcard:$('#setIdcard').value.trim()};
  const miss=[['nickname','昵称不能为空'],['phone','手机号不能为空'],['gender','请选择性别'],['birthday','请选择出生年月日'],['height','请填写身高'],['weight','请填写体重']];
  for(const [f,msg] of miss){ if(!data[f]){ $('#profileHint').textContent=msg; return; } }
  const np=$('#setPass').value; if(np) data.password=np;
  const sq=$('#setSecq').value.trim(), sa=$('#setSeca').value.trim();
  if(sq || sa){ data.secq=sq; data.seca=sa; }
  settings.sync=$('#setSync').checked; settings.fitRemind=$('#setFitRemind').checked;
  saveSettings().catch(()=>{});
  const r=await apiPost('update',data);
  if(r.ok){ me=r.user; saveSession(); applyMe(); $('#setPass').value='';
    const ln=$('#setLogoName').value.trim();
    if(ln){ const d=sealFromName(ln); if(d){ try{ await idbPut(DB.kv,d,'customLogo'); applyLogo(d); toast('印章标志已生成'); }catch(e){} } }
    $('#modalSettings').hidden=true; toast('资料已更新'); }
  else { $('#profileHint').textContent=r.error||'保存失败'; if(r.field==='nickname') $('#setName').focus(); }
});

// ---------- 换肤：自定义 APP 标志 ----------
function sealFromName(name,size){
  size=size||256;
  const ch=(name||'').trim().slice(-1);
  if(!ch) return null;
  const c=document.createElement('canvas'); c.width=c.height=size;
  const x=c.getContext('2d');
  rr(x,8,8,size-16,size-16,28); x.fillStyle='#c0392b'; x.fill();
  x.fillStyle='#fff'; x.font='bold '+Math.round(size*0.56)+'px serif';
  x.textAlign='center'; x.textBaseline='middle';
  x.fillText(ch, size/2, size/2+size*0.02);
  return c.toDataURL('image/png');
}
function applyLogo(src){ if(!src) return; try{ $('#brandLogo').src=src; }catch(e){} try{ LOGO.src=src; }catch(e){} }
async function loadCustomLogo(){ try{ const d=await idbGet(DB.kv,'customLogo'); if(d) applyLogo(d); }catch(e){} }
$('#setLogoImg').addEventListener('change',async e=>{ const f=e.target.files[0]; if(!f)return;
  try{ const d=await downscale(f,512,0.85); await idbPut(DB.kv,d,'customLogo'); applyLogo(d); toast('标志已更新'); }
  catch(err){ toast('图片处理失败'); }
  e.target.value=''; });
$('#btnResetLogo').addEventListener('click',async()=>{ await idbPut(DB.kv,'','customLogo'); applyLogo('icons/logo.jpg'); toast('已恢复默认印章标志'); });

// ---------- 记录页语音开关 ----------
function initVoiceBar(){
  const on=$('#rvOn'), pace=$('#rvPace'), km=$('#rvKm');
  if(on){ on.checked=!!settings.voiceOn; pace.checked=!!settings.voicePace; km.value=settings.voiceKm||1;
    on.addEventListener('change',()=>{ settings.voiceOn=on.checked; saveSettings().catch(()=>{}); toast(on.checked?'语音提醒已开':'语音提醒已关'); });
    pace.addEventListener('change',()=>{ settings.voicePace=pace.checked; saveSettings().catch(()=>{}); });
    km.addEventListener('change',()=>{ settings.voiceKm=parseFloat(km.value)||1; saveSettings().catch(()=>{}); });
  }
}

// ---------- 两次记录对比分析 ----------
function paceOf(r){ const d=r.distanceM||0, t=r.durationSec||0; if(d<50||t<=0) return null; return t/(d/1000); } // 秒/公里
function fmtPace(sec){ if(sec==null) return '--'; const m=Math.floor(sec/60), s=Math.round(sec%60); return m+"'"+String(s).padStart(2,'0')+'"'; }
function speedKmh(r){ const d=r.distanceM||0, t=r.durationSec||0; if(d<=0||t<=0) return 0; return (d/1000)/(t/3600); }
async function resolveRoute(val){ const i=val.indexOf(':'); const src=val.slice(0,i), id=val.slice(i+1);
  if(src==='S') return await serverGet(id); return await idbGet(DB.routes,id); }
async function populateCompare(){
  const local=(await idbGetAll(DB.routes)).sort((a,b)=>b.createdAt-a.createdAt);
  let server=[]; const s=await serverList(); if(Array.isArray(s)) server=s;
  const opt=(r,src)=>`<option value="${src}:${r.id}">${src==='S'?'🌐':'📱'} ${tIcon(r.type)} ${(r.name||'未命名').slice(0,14)} · ${fmtDist(r.distanceM||0)}km · ${new Date(r.createdAt).toLocaleDateString('zh-CN')}</option>`;
  const A=$('#cmpA'), B=$('#cmpB'); if(!A) return;
  const opts='<option value="">选择记录…</option>'+local.map(r=>opt(r,'L')).join('')+(server.length?'<optgroup label="网站线路">'+server.map(r=>opt(r,'S')).join('')+'</optgroup>':'');
  A.innerHTML=opts; B.innerHTML=opts;
  if(local[1]) A.value='L:'+local[1].id; if(local[0]) B.value='L:'+local[0].id;
}
function cmpRow(label, va, vb, better){ // better: 'low'|'high'|'none'
  let diff='—', cls='';
  if(va!=null && vb!=null){ const d=va-vb;
    if(better==='low') cls = d<0?'down':(d>0?'up':'');
    else if(better==='high') cls = d>0?'down':(d<0?'up':'');
  }
  return `<tr><td>${label}</td><td>${va}</td><td>${vb}</td><td class="${cls}">${diff}</td></tr>`;
}
async function renderCompare(){
  const aid=$('#cmpA').value, bid=$('#cmpB').value, box=$('#cmpResult');
  if(!aid||!bid){ box.innerHTML='<div class="empty">请选择两条记录</div>'; return; }
  const A=await resolveRoute(aid), B=await resolveRoute(bid);
  if(!A||!B){ box.innerHTML='<div class="empty">记录加载失败</div>'; return; }
  if((A.distanceM||0)<50 || (B.distanceM||0)<50){ box.innerHTML='<div class="empty">所选记录里程过短，无法对比配速</div>'; return; }
  const pA=paceOf(A), pB=paceOf(B), sA=speedKmh(A), sB=speedKmh(B);
  const dA=(A.distanceM||0)/1000, dB=(B.distanceM||0)/1000;
  const tA=A.durationSec||0, tB=B.durationSec||0;
  const cA=A.calories||0, cB=B.calories||0;
  const paceDiffPct = pB? ((pB-pA)/pB*100) : 0; // 正=更快
  const spdDiff = sA-sB;
  const distDiff = dA-dB;
  const durDiff = tA-tB;
  const calDiff = cA-cB;
  function row(label,va,vb,diff,note){ return `<tr><td>${label}</td><td>${va}</td><td>${vb}</td><td>${diff}</td></tr>`; }
  const d=(x)=>{ const s=x>0?'+':''; return s+x; };
  let html='<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:10px">'
    +'<tr style="color:var(--muted)"><th style="text-align:left;padding:6px 4px">指标</th><th>A</th><th>B</th><th>A−B</th></tr>'
    +row('配速(min/km)', fmtPace(pA), fmtPace(pB), (pB&&pA)?(pA<pB?'快 '+Math.abs(Math.round(pA-pB))+' 秒':'慢 '+Math.round(pA-pB)+' 秒'):'—')
    +row('时速(km/h)', sA.toFixed(1), sB.toFixed(1), d(spdDiff.toFixed(1)))
    +row('总里程(km)', dA.toFixed(2), dB.toFixed(2), d(distDiff.toFixed(2)))
    +row('总用时', fmtTime(tA), fmtTime(tB), (durDiff>=0?'+':'−')+fmtTime(Math.abs(durDiff)))
    +row('总耗能(千卡)', cA, cB, d(calDiff))
    +'</table>';
  // 分析文字
  const lines=[];
  lines.push(paceDiffPct>0.5?('配速较 B 提升约 '+paceDiffPct.toFixed(1)+'%（'+fmtPace(pA)+'/km vs '+fmtPace(pB)+'/km），速度能力增强。')
    :paceDiffPct<-0.5?('配速较 B 慢了约 '+Math.abs(paceDiffPct).toFixed(1)+'%，可能受距离更长/地形/状态影响。')
    :'两次配速基本持平。');
  lines.push('时速 '+sA.toFixed(1)+' vs '+sB.toFixed(1)+' km/h，相差 '+Math.abs(spdDiff).toFixed(1)+' km/h。');
  lines.push(distDiff>0?('A 比 B 多走/跑 '+distDiff.toFixed(2)+' km，训练量更大。'):distDiff<0?('A 比 B 少 '+(Math.abs(distDiff)).toFixed(2)+' km。'):'两次里程相当。');
  lines.push('用时 A '+fmtTime(tA)+'、B '+fmtTime(tB)+'；耗能 A '+cA+'、B '+cB+' 千卡。');
  // 综合
  let score=0; if(paceDiffPct>0)score++; if(spdDiff>0)score++; if(distDiff>0)score++; if(cA>cB)score++;
  lines.push(score>=3?'综合来看 A 的强度/效率更高。':score<=1?'综合来看 B 的强度/效率更高。':'两者各有侧重，整体接近。');
  html+='<div class="summary-text" style="margin-top:12px"><b>分析结论：</b><br>'+lines.map(x=>'· '+x).join('<br>')+'</div>';
  html+='<div class="muted" style="margin-top:8px">A：'+tIcon(A.type)+' '+(A.name||'未命名')+'（'+new Date(A.createdAt).toLocaleDateString('zh-CN')+'）<br>B：'+tIcon(B.type)+' '+(B.name||'未命名')+'（'+new Date(B.createdAt).toLocaleDateString('zh-CN')+'）</div>';
  box.innerHTML='<div class="report-card" style="margin-top:0"><h4>对比分析报告</h4>'+html+'</div>';
}
$('#btnCompare') && $('#btnCompare').addEventListener('click',renderCompare);
$('#btnCmpShare') && $('#btnCmpShare').addEventListener('click',async()=>{
  const box=$('#cmpResult'); if(!box || !box.textContent.trim()){ toast('请先生成分析报告'); return; }
  const txt='【臻慧徒步 · 健身对比分析】\n'+box.innerText;
  if(navigator.share){ try{ await navigator.share({ title:'健身对比分析', text:txt }); return; }catch(e){} }
  try{ await navigator.clipboard.writeText(txt); toast('报告已复制到剪贴板'); }catch(e){ toast('请长按报告文字复制'); }
});

// ---------- 控制按钮 ----------
$$('.btn-hike,.btn-bike,.btn-run').forEach(b=>b.addEventListener('click',()=>startRecording(b.dataset.type)));
$('#btnPause').addEventListener('click',pauseToggle);
$('#btnStop').addEventListener('click',stopRecording);

// ---------- 足迹图 / 短视频 ----------
let currentShare=null, featuredImg=null;
const LOGO=new Image(); LOGO.src='icons/logo.jpg';
function pad2(n){return String(n).padStart(2,'0');}
function downloadBlob(blob,name){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=(name||'file').replace(/[\\\/:*?"<>|]/g,''); document.body.appendChild(a); a.click(); setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove();},1000); }
function rr(ctx,x,y,w,h,r){ ctx.beginPath(); ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r); ctx.arcTo(x+w,y+h,x,y+h,r); ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r); ctx.closePath(); }
function projector(points,x,y,w,h,pad){
  const lats=points.map(p=>p[0]),lngs=points.map(p=>p[1]);
  const minLa=Math.min.apply(0,lats),maxLa=Math.max.apply(0,lats),minLo=Math.min.apply(0,lngs),maxLo=Math.max.apply(0,lngs);
  const midLa=(minLa+maxLa)/2, cosx=Math.cos(midLa*Math.PI/180)||1;
  const spanLa=(maxLa-minLa)||0.0008, spanLo=((maxLo-minLo)*cosx)||0.0008;
  const scale=Math.min((w-2*pad)/spanLo,(h-2*pad)/spanLa);
  const dw=spanLo*scale,dh=spanLa*scale,sx=x+(w-dw)/2,sy=y+(h-dh)/2;
  return p=>[sx+(p[1]*cosx-minLo*cosx)*scale, sy+(maxLa-p[0])*scale];
}
function drawRoute(ctx,route,box,progress){
  const pts=route.points||[]; const x=box.x,y=box.y,w=box.w,h=box.h;
  ctx.save(); rr(ctx,x,y,w,h,18); ctx.clip();
  const bg=ctx.createLinearGradient(x,y,x,y+h); bg.addColorStop(0,'#f7fbf8'); bg.addColorStop(1,'#eef4ef'); ctx.fillStyle=bg; ctx.fillRect(x,y,w,h);
  if(pts.length<2){ ctx.restore(); ctx.fillStyle='#9aa'; ctx.font='24px sans-serif'; ctx.textAlign='center'; ctx.fillText('轨迹点不足',x+w/2,y+h/2); ctx.textAlign='left'; return; }
  const P=projector(pts,x,y,w,h,26);
  const n=Math.max(2,Math.floor(pts.length*progress));
  ctx.lineJoin='round'; ctx.lineCap='round';
  ctx.strokeStyle='rgba(192,57,43,.18)'; ctx.lineWidth=12; ctx.beginPath();
  for(let i=0;i<n;i++){const a=P(pts[i]); i?ctx.lineTo(a[0],a[1]):ctx.moveTo(a[0],a[1]);} ctx.stroke();
  const g=ctx.createLinearGradient(x,y,x+w,y+h); g.addColorStop(0,'#e67e22'); g.addColorStop(1,'#c0392b');
  ctx.strokeStyle=g; ctx.lineWidth=5; ctx.beginPath();
  for(let i=0;i<n;i++){const a=P(pts[i]); i?ctx.lineTo(a[0],a[1]):ctx.moveTo(a[0],a[1]);} ctx.stroke();
  const s=P(pts[0]), e=P(pts[Math.max(1,n-1)]);
  ctx.fillStyle='#27ae60'; ctx.beginPath(); ctx.arc(s[0],s[1],9,0,7); ctx.fill();
  ctx.fillStyle='#c0392b'; ctx.beginPath(); ctx.arc(e[0],e[1],9,0,7); ctx.fill();
  (route.markers||[]).forEach(m=>{ if(m.cumDistM>route.distanceM*progress+1) return; const a=P([m.lat,m.lng]); ctx.fillStyle=m.auto?'#e67e22':'#c0392b'; ctx.beginPath(); ctx.arc(a[0],a[1],4,0,7); ctx.fill(); });
  ctx.restore();
  ctx.strokeStyle='rgba(0,0,0,.06)'; ctx.lineWidth=1; rr(ctx,x,y,w,h,18); ctx.stroke();
}
function drawCover(ctx,img,x,y,w,h,r){
  ctx.save(); rr(ctx,x,y,w,h,r); ctx.clip();
  const ir=img.width/img.height, br=w/h; let sw,sh,sx,sy;
  if(ir>br){ sh=img.height; sw=sh*br; sx=(img.width-sw)/2; sy=0; } else { sw=img.width; sh=sw/br; sx=0; sy=(img.height-sh)/2; }
  ctx.drawImage(img,sx,sy,sw,sh,x,y,w,h); ctx.restore();
}
// ---------- 真实地图底图渲染（足迹图/视频用） ----------
const TILE=256;
function lngX(lng){ return (lng+180)/360; }
function latY(lat){ const s=Math.sin(lat*Math.PI/180); return 0.5 - Math.log((1+s)/(1-s))/(4*Math.PI); }
function loadImg(url){ return new Promise((res,rej)=>{ const im=new Image(); im.crossOrigin='anonymous'; im.onload=()=>res(im); im.onerror=rej; im.src=url; }); }
function routeBox(hasImg){ const W=720,H=1280; let top=244; if(hasImg) top+=380+24; const h=hasImg?380:(H-top-360); return {x:40,y:top,w:W-80,h:h}; }
let mapCanvas=null, mapInfo=null;
async function buildMap(route){
  mapCanvas=null; mapInfo=null;
  const pts=route.points||[]; if(pts.length<1) return;
  const box=routeBox(!!featuredImg);
  const lats=pts.map(p=>p[0]),lngs=pts.map(p=>p[1]);
  const minLa=Math.min.apply(0,lats),maxLa=Math.max.apply(0,lats),minLo=Math.min.apply(0,lngs),maxLo=Math.max.apply(0,lngs);
  const w=box.w,h=box.h;
  let z=17;
  for(;z>=2;z--){ const world=TILE*Math.pow(2,z); const px=(lngX(maxLo)-lngX(minLo))*world; const py=(latY(minLa)-latY(maxLa))*world; if(px<=w&&py<=h) break; }
  const world=TILE*Math.pow(2,z);
  const cX=lngX((minLo+maxLo)/2)*world, cY=latY((minLa+maxLa)/2)*world;
  const originX=cX-w/2, originY=cY-h/2;
  const tx0=Math.floor(originX/TILE), ty0=Math.floor(originY/TILE);
  const tilesX=Math.ceil(w/TILE)+1, tilesY=Math.ceil(h/TILE)+1, maxT=Math.pow(2,z);
  const jobs=[];
  for(let i=0;i<tilesX;i++)for(let j=0;j<tilesY;j++){ const tx=tx0+i,ty=ty0+j; if(tx<0||ty<0||tx>=maxT||ty>=maxT) continue;
    const url='https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/'+z+'/'+ty+'/'+tx;
    jobs.push(loadImg(url).then(im=>({im,px:tx*TILE-originX,py:ty*TILE-originY})).catch(()=>null));
  }
  try{
    const cv=document.createElement('canvas'); cv.width=w; cv.height=h; const c=cv.getContext('2d');
    c.fillStyle='#e8eef0'; c.fillRect(0,0,w,h);
    const loaded=await Promise.all(jobs);
    loaded.forEach(o=>{ if(o&&o.im){ try{ c.drawImage(o.im,o.px,o.py,TILE,TILE); }catch(e){} } });
    mapCanvas=cv; mapInfo={z:z,world:world,originX:originX,originY:originY,box:box};
  }catch(e){ mapCanvas=null; mapInfo=null; }
}
function drawRouteOnMap(ctx,route,box,mi,progress){
  const pts=route.points||[]; if(pts.length<2) return;
  const P=p=>[ box.x + (lngX(p[1])*mi.world - mi.originX), box.y + (latY(p[0])*mi.world - mi.originY) ];
  const n=Math.max(2,Math.floor(pts.length*progress));
  ctx.lineJoin='round'; ctx.lineCap='round';
  ctx.strokeStyle='rgba(0,0,0,.35)'; ctx.lineWidth=8; ctx.beginPath();
  for(let i=0;i<n;i++){const a=P(pts[i]); i?ctx.lineTo(a[0],a[1]):ctx.moveTo(a[0],a[1]);} ctx.stroke();
  ctx.strokeStyle='#ff3b30'; ctx.lineWidth=4; ctx.beginPath();
  for(let i=0;i<n;i++){const a=P(pts[i]); i?ctx.lineTo(a[0],a[1]):ctx.moveTo(a[0],a[1]);} ctx.stroke();
  const s=P(pts[0]), e=P(pts[Math.max(1,n-1)]);
  ctx.fillStyle='#27ae60'; ctx.beginPath(); ctx.arc(s[0],s[1],8,0,7); ctx.fill(); ctx.strokeStyle='#fff'; ctx.lineWidth=2; ctx.stroke();
  ctx.fillStyle='#c0392b'; ctx.beginPath(); ctx.arc(e[0],e[1],8,0,7); ctx.fill(); ctx.strokeStyle='#fff'; ctx.stroke();
}
function drawPoster(canvas,route,img,progress){
  progress=(progress==null)?1:progress;
  const ctx=canvas.getContext('2d'); const W=canvas.width,H=canvas.height;
  ctx.clearRect(0,0,W,H);
  const bg=ctx.createLinearGradient(0,0,0,H); bg.addColorStop(0,'#fff6f0'); bg.addColorStop(1,'#f4f1ec'); ctx.fillStyle=bg; ctx.fillRect(0,0,W,H);
  ctx.fillStyle='#c0392b'; ctx.fillRect(0,0,W,150);
  if(LOGO.complete&&LOGO.naturalWidth){ ctx.save(); rr(ctx,40,38,74,74,14); ctx.clip(); ctx.fillStyle='#fff'; ctx.fillRect(40,38,74,74); ctx.drawImage(LOGO,40,38,74,74); ctx.restore(); }
  ctx.fillStyle='#fff'; ctx.textAlign='left'; ctx.font='bold 40px sans-serif'; ctx.fillText(tLabel(route.type)+'足迹',132,80);
  ctx.font='24px sans-serif'; ctx.fillStyle='rgba(255,255,255,.92)';
  const d=new Date(route.createdAt); const ds=d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate());
  ctx.fillText(ds+(route.owner?'  ·  '+route.owner:''),132,118);
  ctx.fillStyle='#2c2c2c'; ctx.font='bold 34px sans-serif'; ctx.fillText((route.name||'未命名线路').slice(0,16),40,212);
  let top=244;
  if(img){ drawCover(ctx,img,40,top,W-80,380,20); top+=380+24; }
  const routeH = img?380:(H-top-360);
  const rbox={x:40,y:top,w:W-80,h:routeH};
  if(mapCanvas && mapInfo && mapInfo.box.w===rbox.w && mapInfo.box.h===rbox.h && mapInfo.box.y===rbox.y){
    ctx.save(); rr(ctx,rbox.x,rbox.y,rbox.w,rbox.h,18); ctx.clip();
    ctx.drawImage(mapCanvas, rbox.x, rbox.y);
    drawRouteOnMap(ctx,route,rbox,mapInfo,progress);
    ctx.restore();
    ctx.strokeStyle='rgba(0,0,0,.08)'; ctx.lineWidth=1; rr(ctx,rbox.x,rbox.y,rbox.w,rbox.h,18); ctx.stroke();
  } else {
    drawRoute(ctx,route,rbox,progress);
  }
  top+=routeH+28;
  const stats=[ [fmtDist(route.distanceM),'公里'], [fmtTime(route.durationSec),'时长'], [String(route.ascentM||0),'爬升m'], [String(route.calories||0),'千卡'] ];
  const tw=(W-80-3*16)/4;
  stats.forEach((st,i)=>{ const x=40+i*(tw+16); ctx.fillStyle='#fff'; rr(ctx,x,top,tw,120,14); ctx.fill(); ctx.strokeStyle='#eee'; ctx.lineWidth=1; rr(ctx,x,top,tw,120,14); ctx.stroke();
    ctx.fillStyle='#c0392b'; ctx.font='bold 32px sans-serif'; ctx.textAlign='center'; ctx.fillText(st[0],x+tw/2,top+58);
    ctx.fillStyle='#8a8a8a'; ctx.font='20px sans-serif'; ctx.fillText(st[1],x+tw/2,top+96); });
  ctx.textAlign='left';
  ctx.fillStyle='#b0a89e'; ctx.font='20px sans-serif'; ctx.textAlign='center'; ctx.fillText('臻慧徒步 · blessyou.net.cn',W/2,H-40); ctx.textAlign='left';
}
async function openShare(route){
  currentShare=route; featuredImg=null; mapCanvas=null; mapInfo=null;
  switchView('share');
  drawPoster($('#poster'),route,null,1);
  const p=(route.markers||[]).find(m=>m.photo);
  if(p){ const img=new Image(); img.onload=async()=>{ if(currentShare!==route)return; featuredImg=img; await buildMap(route); drawPoster($('#poster'),route,featuredImg,1); }; img.src=p.photo; }
  else { await buildMap(route); if(currentShare===route) drawPoster($('#poster'),route,null,1); }
}
LOGO.onload=()=>{ if(currentShare) drawPoster($('#poster'),currentShare,featuredImg,1); };
$('#btnPoster').addEventListener('click',()=>{ if(currentDetail) openShare(currentDetail); });
$('#btnBackShare').addEventListener('click',()=>{ switchView('library'); loadLibrary(libSource); });
$('#btnAddPhoto').addEventListener('click',()=>$('#fileSharePhoto').click());
$('#fileSharePhoto').addEventListener('change',async e=>{
  const f=e.target.files[0]; if(!f||!currentShare)return;
  try{ const url=await downscale(f,1200,0.82); const img=new Image(); img.onload=async()=>{featuredImg=img; await buildMap(currentShare); drawPoster($('#poster'),currentShare,img,1);}; img.src=url; toast('已加入封面照片'); }
  catch(err){ toast('照片处理失败'); }
  e.target.value='';
});
$('#btnSaveImg').addEventListener('click',()=>{
  if(!currentShare)return;
  $('#poster').toBlob(async b=>{ if(!b){toast('导出失败');return;} await saveOrShare(b,(currentShare.name||'足迹图')+'.png'); },'image/png');
});
$('#btnSaveImgGallery') && $('#btnSaveImgGallery').addEventListener('click',()=>{
  if(!currentShare)return;
  $('#poster').toBlob(async b=>{ if(!b){toast('导出失败');return;} await saveToGallery(b,(currentShare.name||'足迹图')+'.png','image/png'); },'image/png');
});
$('#btnMakeVideo').addEventListener('click',async()=>{
  if(!currentShare)return;
  const canvas=$('#poster');
  if(!canvas.captureStream || typeof MediaRecorder==='undefined'){ toast('该浏览器不支持录制，请用 Chrome'); return; }
  const cands=['video/mp4;codecs=avc1.42E01E','video/mp4;codecs=avc1.4D0028','video/mp4;codecs=avc1.640029','video/mp4;codecs=avc1.64001F','video/mp4;codecs=avc1','video/mp4;codecs=h264','video/mp4;codecs=H264','video/mp4','video/x-m4v','video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'];
  let mime=''; for(const c of cands){ try{ if(MediaRecorder.isTypeSupported(c)){ mime=c; break; } }catch(e){} }
  if(!mime){ toast('不支持视频录制'); return; }
  const isMp4=mime.indexOf('mp4')>=0||mime.indexOf('m4v')>=0||mime.indexOf('avc')>=0||mime.indexOf('h264')>=0, ext=isMp4?'mp4':'webm';
  const btn=$('#btnMakeVideo'); btn.disabled=true; btn.textContent='生成中…';
  try{
    const stream=canvas.captureStream(30); const rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:4000000});
    const chunks=[]; rec.ondataavailable=e=>{ if(e.data&&e.data.size)chunks.push(e.data); };
    const done=new Promise(res=>{rec.onstop=res;});
    rec.start();
    const dur=4500, t0=performance.now();
    await new Promise(res=>{ (function fr(){ const t=performance.now()-t0; const prog=Math.min(1,t/dur);
      drawPoster(canvas,currentShare,featuredImg,prog);
      if(t<dur) requestAnimationFrame(fr); else res(); })(); });
    drawPoster(canvas,currentShare,featuredImg,1);
    await new Promise(r=>setTimeout(r,800));
    rec.stop(); await done;
    const blob=new Blob(chunks,{type:mime});
    if(lastVideo&&lastVideo.url){ try{URL.revokeObjectURL(lastVideo.url);}catch(e){} }
    const url=URL.createObjectURL(blob); lastVideo={blob,ext,url};
    const vp=$('#videoPlayer'); vp.src=url; vp.load(); $('#modalVideo').hidden=false;
    $('#videoHint').textContent='格式：'+ext.toUpperCase()+(isMp4?'（可直接在相册/微信播放）':'（若无法播放请改用系统播放器或截图分享）')+' · 大小约 '+(blob.size/1048576).toFixed(1)+' MB';
    try{ vp.play(); }catch(e){}
    toast('短视频已生成');
  }catch(err){ toast('生成失败：'+(err.message||err)); }
  btn.disabled=false; btn.textContent='生成短视频';
});
let lastVideo=null;
$('#btnVideoClose').addEventListener('click',()=>{ const v=$('#videoPlayer'); try{v.pause(); v.removeAttribute('src'); v.load();}catch(e){} if(lastVideo&&lastVideo.url){ try{URL.revokeObjectURL(lastVideo.url);}catch(e){} lastVideo.url=null; } $('#modalVideo').hidden=true; });
$('#btnVideoSave').addEventListener('click',async()=>{ if(lastVideo) await saveOrShare(lastVideo.blob,((currentShare&&currentShare.name)||'足迹')+'.'+lastVideo.ext); });
$('#btnVideoGallery') && $('#btnVideoGallery').addEventListener('click',async()=>{ if(!lastVideo)return; const mime=lastVideo.ext==='mp4'?'video/mp4':'video/webm'; await saveToGallery(lastVideo.blob, ((currentShare&&currentShare.name)||'足迹')+'.'+lastVideo.ext, mime); });

// ---------- 图层按钮 ----------
['layerRecord','layerDetail','layerNav'].forEach(id=>{ const el=document.getElementById(id); if(el) el.addEventListener('click',toggleBasemap); });

// ---------- 循迹导航 ----------
let navMap=null, nav=null, navPathAll, navPathDone, navUser;
function startNav(route){
  if(!route.points||route.points.length<2){ toast('该线路没有轨迹点，无法循迹'); return; }
  switchView('nav');
  if(!navMap){ navMap=L.map('navMap',{zoomControl:true}); navMap.on('dragstart',()=>{ if(nav) nav.follow=false; }); }
  setBasemap(navMap);
  navMap.eachLayer(l=>{ if(l instanceof L.Polyline||l instanceof L.CircleMarker) navMap.removeLayer(l); });
  const latlngs=route.points.map(p=>[p[0],p[1]]);
  navPathAll=L.polyline(latlngs,{color:'#c0392b',weight:5,opacity:.9}).addTo(navMap);
  navPathDone=L.polyline([],{color:'#27ae60',weight:6}).addTo(navMap);
  navUser=L.circleMarker(latlngs[0],{radius:9,color:'#2980b9',fillColor:'#fff',fillOpacity:1,weight:3}).addTo(navMap);
  L.circleMarker(latlngs[0],{radius:6,color:'#27ae60',fillColor:'#27ae60',fillOpacity:1}).addTo(navMap).bindTooltip('起点');
  L.circleMarker(latlngs[latlngs.length-1],{radius:6,color:'#c0392b',fillColor:'#c0392b',fillOpacity:1}).addTo(navMap).bindTooltip('终点');
  navMap.fitBounds(latlngs,{padding:[30,30]});
  nav={ route, latlngs, watchId:null, follow:true };
  $('#navTitle').textContent=tIcon(route.type)+' '+(route.name||'循迹');
  $('#navTip').textContent='正在获取定位…'; $('#navTip').className='nav-tip';
  $('#navRemain').textContent='--'; $('#navDev').textContent='--'; $('#navProg').textContent='0%';
  nav.watchId=navigator.geolocation.watchPosition(navPos,navErr,{enableHighAccuracy:true,maximumAge:2000,timeout:15000});
  setTimeout(()=>navMap.invalidateSize(),120);
}
function navErr(e){ $('#navTip').textContent='定位失败：'+(e.message||'请检查GPS/权限'); $('#navTip').className='nav-tip warn'; }
function navPos(p){
  if(!nav) return;
  const c=p.coords, u={lat:c.latitude,lng:c.longitude};
  navUser.setLatLng([u.lat,u.lng]);
  let bi=0,bd=1e12;
  for(let i=0;i<nav.latlngs.length;i++){ const d=haversine(u,{lat:nav.latlngs[i][0],lng:nav.latlngs[i][1]}); if(d<bd){bd=d;bi=i;} }
  let remain=0; for(let i=bi;i<nav.latlngs.length-1;i++){ remain+=haversine({lat:nav.latlngs[i][0],lng:nav.latlngs[i][1]},{lat:nav.latlngs[i+1][0],lng:nav.latlngs[i+1][1]}); }
  let total=0; for(let i=0;i<nav.latlngs.length-1;i++){ total+=haversine({lat:nav.latlngs[i][0],lng:nav.latlngs[i][1]},{lat:nav.latlngs[i+1][0],lng:nav.latlngs[i+1][1]}); }
  total=nav.route.distanceM||total;
  const prog=total>0?Math.max(0,Math.min(1,(total-remain)/total)):0;
  $('#navRemain').textContent=(remain/1000).toFixed(2);
  $('#navDev').textContent=Math.round(bd);
  $('#navProg').textContent=Math.round(prog*100)+'%';
  navPathDone.setLatLngs(nav.latlngs.slice(0,bi+1));
  const tip=$('#navTip');
  if(bd>30){ tip.textContent='⚠ 已偏离线路 '+Math.round(bd)+'m，请回到轨迹'; tip.className='nav-tip warn'; }
  else { tip.textContent='✓ 在线路上 · 前方剩余 '+(remain/1000).toFixed(2)+' km'; tip.className='nav-tip ok'; }
  if(nav.follow) navMap.setView([u.lat,u.lng], Math.max(navMap.getZoom(),16));
}
function stopNav(){ if(nav){ navigator.geolocation.clearWatch(nav.watchId); nav=null; } switchView('library'); loadLibrary(libSource); }
$('#btnNavigate').addEventListener('click',()=>{ if(currentDetail) startNav(currentDetail); });
$('#btnNavExit').addEventListener('click',stopNav);

// ---------- 模式选择（记录新路线 / 健身） ----------
$$('.mode-btn').forEach(b=>b.addEventListener('click',()=>{ $$('.mode-btn').forEach(x=>x.classList.remove('active')); b.classList.add('active'); recMode=b.dataset.mode; }));

// ---------- 体重记录 / BMI / 报告 ----------
async function getWeightLogs(){ const v=await idbGet(DB.kv,'weightLogs'); return Array.isArray(v)?v:[]; }
async function setWeightLogs(a){ await idbPut(DB.kv,a,'weightLogs'); }
function dayKey(ts){ const d=new Date(ts); return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate()); }
function bmiOf(kg,cm){ const h=cm/100; return h?kg/(h*h):null; }
function bmiCat(b){ if(b==null)return ''; if(b<18.5)return'偏瘦'; if(b<24)return'正常'; if(b<28)return'超重'; return'肥胖'; }
function fmtDurShort(sec){ sec=Math.round(sec||0); const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60); return h?(h+'h'+m+'m'):(m+'m'); }

function openWeightModal(due){ $('#weightTitle').textContent=due?'今日体重打卡':'记录体重';
  $('#weightSub').textContent=due?'健身提醒：今天称体重了吗？记录一下，追踪减脂/减重进度。':'填写当前体重（kg）。';
  $('#weightInput').value=''; $('#modalWeight').hidden=false; }
$('#btnLogWeight').addEventListener('click',()=>openWeightModal(false));
$('#btnWeightCancel').addEventListener('click',()=>{ $('#modalWeight').hidden=true; });
$('#btnWeightOk').addEventListener('click',async()=>{
  const kg=parseFloat($('#weightInput').value); if(!(kg>20&&kg<250)){ toast('请输入有效体重'); return; }
  const logs=await getWeightLogs(); logs.push({ts:Date.now(),weight:kg}); logs.sort((a,b)=>a.ts-b.ts);
  try{ await setWeightLogs(logs); }catch(e){ toast('保存失败'); return; }
  settings.weight=kg; saveSettings().catch(()=>{});
  if(me){ apiPost('update',{weight:String(kg)}).catch(()=>{}); me.weight=String(kg); saveSession(); }
  $('#modalWeight').hidden=true; toast('已记录体重 '+kg+' kg');
  if(!$('#view-report').hidden) renderReport();
});
async function checkWeightReminder(){ if(!settings.fitRemind) return; const logs=await getWeightLogs(); const today=dayKey(Date.now());
  if(logs.some(l=>dayKey(l.ts)===today)) return; openWeightModal(true); }

function weightAt(logs, ts){ let w=null; for(const l of logs){ if(l.ts<=ts) w=l.weight; else break; } return w; }
function aggOf(rs){ return {count:rs.length, dist:rs.reduce((a,r)=>a+(r.distanceM||0),0), dur:rs.reduce((a,r)=>a+(r.durationSec||0),0), cal:rs.reduce((a,r)=>a+(r.calories||0),0)}; }
function agg(routes, from){ return aggOf(routes.filter(r=>(r.createdAt||0)>=from)); }
function aggRange(routes, from, to){ return aggOf(routes.filter(r=>{const t=r.createdAt||0;return t>=from&&t<to;})); }
function drawWeightChart(cv, logs){
  const ctx=cv.getContext('2d'); const W=cv.width,H=cv.height; ctx.clearRect(0,0,W,H);
  const data=logs.slice(-30); if(data.length<2) return;
  const ws=data.map(d=>d.weight); let min=Math.min.apply(0,ws),max=Math.max.apply(0,ws); if(max-min<1){min-=0.5;max+=0.5;}
  const pad=34, x0=pad, x1=W-10, y0=16, y1=H-24;
  ctx.strokeStyle='#eee'; ctx.lineWidth=1; ctx.beginPath(); ctx.moveTo(x0,y1); ctx.lineTo(x1,y1); ctx.moveTo(x0,y0); ctx.lineTo(x0,y1); ctx.stroke();
  ctx.fillStyle='#8a8a8a'; ctx.font='15px sans-serif'; ctx.fillText(max.toFixed(1),2,y0+8); ctx.fillText(min.toFixed(1),2,y1);
  const px=i=>x0+(x1-x0)*(i/(data.length-1)), py=w=>y1-(y1-y0)*((w-min)/(max-min));
  const g=ctx.createLinearGradient(0,y0,0,y1); g.addColorStop(0,'#e67e22'); g.addColorStop(1,'#c0392b');
  ctx.strokeStyle=g; ctx.lineWidth=3; ctx.beginPath(); data.forEach((d,i)=>{ const X=px(i),Y=py(d.weight); i?ctx.lineTo(X,Y):ctx.moveTo(X,Y); }); ctx.stroke();
  ctx.fillStyle='#c0392b'; data.forEach((d,i)=>{ ctx.beginPath(); ctx.arc(px(i),py(d.weight),4,0,7); ctx.fill(); });
}
function summaryText(o){
  const parts=[];
  if(o.wNow&&o.height){ parts.push('当前 BMI '+o.bmi.toFixed(1)+'（'+bmiCat(o.bmi)+'）。'); }
  if(o.logs.length>=2){ const dw=o.wNow-o.logs[0].weight;
    parts.push(dw<0?('相比开始已减重 '+Math.abs(dw).toFixed(1)+' kg，继续加油！'):dw>0?('相比开始增重 '+dw.toFixed(1)+' kg，注意饮食与运动平衡。'):'体重保持稳定。'); }
  else parts.push('多记录几天体重，就能看到变化趋势。');
  const lw=o.lastWeek;
  if(lw.count){ parts.push('近一周运动 '+lw.count+' 次，累计 '+fmtDist(lw.dist)+' 公里、'+fmtDurShort(lw.dur)+'，消耗约 '+lw.cal+' 千卡，平均配速 '+paceStr(lw.dist,lw.dur)+'/公里。');
    const pw=o.prevWeek; if(pw.count){ const dd=lw.dist-pw.dist; parts.push(dd>=0?('比上一周多 '+(fmtDist(Math.abs(dd)))+' 公里，状态提升。'):('比上一周少 '+(fmtDist(Math.abs(dd)))+' 公里，争取下周补回来。')); }
  } else parts.push('近一周还没有运动记录，安排一次徒步/跑步/骑行吧。');
  return parts.join(' ');
}
async function renderReport(){
  populateCompare();
  const box=$('#reportBox'); const routes=await idbGetAll(DB.routes); const logs=await getWeightLogs();
  const height=parseFloat((me&&me.height))||0;
  const wNow=logs.length?logs[logs.length-1].weight:null, wFirst=logs.length?logs[0].weight:null;
  const bmi=(wNow&&height)?bmiOf(wNow,height):null;
  const now=Date.now(), D=86400000;
  const w7=weightAt(logs, now-7*D), w30=weightAt(logs, now-30*D);
  const lastWeek=agg(routes, now-7*D), prevWeek=aggRange(routes, now-14*D, now-7*D);
  let html='';
  html+='<div class="report-card"><h4>身体指标</h4>';
  if(wNow&&height){ html+='<div class="bmi-big"><b>'+bmi.toFixed(1)+'</b><span class="bmi-cat">'+bmiCat(bmi)+'</span></div><div class="muted" style="margin-top:6px">当前体重 '+wNow+' kg · 身高 '+height+' cm</div>'; }
  else html+='<div class="muted">请在「我的资料」填写身高，并记录体重，才能计算 BMI。</div>';
  if(logs.length){ const dw=wNow-wFirst;
    html+='<div class="rrow"><span class="k">较首次（'+wFirst+'kg）</span><span class="v '+(dw>0?'up':dw<0?'down':'')+'">'+(dw>0?'+':'')+dw.toFixed(1)+' kg</span></div>';
    if(w7!=null){ const d7=wNow-w7; html+='<div class="rrow"><span class="k">较一周前（'+w7+'kg）</span><span class="v '+(d7>0?'up':d7<0?'down':'')+'">'+(d7>0?'+':'')+d7.toFixed(1)+' kg</span></div>'; }
    if(w30!=null){ const d30=wNow-w30; html+='<div class="rrow"><span class="k">较一月前（'+w30+'kg）</span><span class="v '+(d30>0?'up':d30<0?'down':'')+'">'+(d30>0?'+':'')+d30.toFixed(1)+' kg</span></div>'; }
  }
  html+='</div>';
  if(logs.length>=2) html+='<div class="report-card"><h4>体重趋势</h4><canvas id="reportChart" width="640" height="240"></canvas></div>';
  html+='<div class="report-card"><h4>运动趋势（近一周 vs 前一周）</h4>';
  html+='<div class="rrow"><span class="k">次数</span><span class="v">'+lastWeek.count+' / '+prevWeek.count+' 次</span></div>';
  html+='<div class="rrow"><span class="k">总里程</span><span class="v">'+fmtDist(lastWeek.dist)+' / '+fmtDist(prevWeek.dist)+' km</span></div>';
  html+='<div class="rrow"><span class="k">总时长</span><span class="v">'+fmtDurShort(lastWeek.dur)+' / '+fmtDurShort(prevWeek.dur)+'</span></div>';
  html+='<div class="rrow"><span class="k">平均配速</span><span class="v">'+paceStr(lastWeek.dist,lastWeek.dur)+' / '+paceStr(prevWeek.dist,prevWeek.dur)+' 每km</span></div>';
  html+='<div class="rrow"><span class="k">总耗能</span><span class="v">'+lastWeek.cal+' / '+prevWeek.cal+' 千卡</span></div>';
  html+='</div>';
  html+='<div class="report-card"><h4>总结</h4><div class="summary-text">'+summaryText({logs,height,wNow,bmi,lastWeek,prevWeek})+'</div></div>';
  box.innerHTML=html;
  if(logs.length>=2) drawWeightChart($('#reportChart'), logs);
}

// ---------- 密码显隐切换 ----------
function enhancePassword(){
  $$('input[type=password]').forEach(inp=>{
    if(inp.dataset.pw) return; inp.dataset.pw='1';
    const wrap=document.createElement('div'); wrap.className='pw-wrap';
    inp.parentNode.insertBefore(wrap,inp); wrap.appendChild(inp);
    const btn=document.createElement('button'); btn.type='button'; btn.className='pw-eye'; btn.textContent='👁'; btn.title='显示/隐藏密码';
    btn.addEventListener('click',()=>{ const show=inp.type==='password'; inp.type=show?'text':'password'; btn.textContent=show?'🙈':'👁'; });
    wrap.appendChild(btn);
  });
}

// ---------- 启动 ----------
// ---------- 每日步数（自动采集，加速度计峰值法） ----------
const STEP_GAP_MIN=2, BOUT_MIN_STEPS=1000, CADENCE_MIN=100;
const SP2=x=>String(x).padStart(2,'0');
function stepDayKey(ts){ const d=new Date(ts); return d.getFullYear()+'-'+SP2(d.getMonth()+1)+'-'+SP2(d.getDate()); }
function stepStride(){ const s=parseFloat(settings.stride); return (s>=0.3&&s<=1.5)?s:0.68; }
let ped={ enabled:false, avg:0, below:true, lastPeak:0 };
let nativePed=null, hwLast=null, _pedTimer=null, _syncT=null, _lastSync=0, _lastSyncSteps=-1;
let curDay=null, _flush=null, _lastReport='', _lastStride='', _lastPace='', _lastFat='', _lastLoad='', _lastWeb='';
async function ensureToday(){ const day=stepDayKey(Date.now()); curDay=(await idbGet(DB.steps,day))||{day,buckets:{}}; return curDay; }
function flushSoon(){ if(_flush)return; _flush=setTimeout(flushNow,1500); }
function flushNow(){ clearTimeout(_flush); _flush=null; if(curDay){ try{ idbPut(DB.steps,curDay,curDay.day); }catch(e){} } }
function onMotion(e){
  const a=e.accelerationIncludingGravity||e.acceleration; if(!a||(a.x==null&&a.y==null&&a.z==null))return;
  const mag=Math.sqrt((a.x||0)**2+(a.y||0)**2+(a.z||0)**2);
  ped.avg = ped.avg ? ped.avg*0.9+mag*0.1 : mag;
  const now=Date.now();
  if(ped.below && mag>ped.avg+0.45){ if(now-ped.lastPeak>250){ ped.lastPeak=now; ped.below=false; registerStep(now); } }
  else if(!ped.below && mag<ped.avg-0.25){ ped.below=true; }
}
function registerStep(ts){
  if(rec){ rec.steps=(rec.steps||0)+1; }
  const day=stepDayKey(ts); if(!curDay||curDay.day!==day){ flushNow(); curDay={day,buckets:{}}; }
  const min=Math.floor(ts/60000); curDay.buckets[min]=(curDay.buckets[min]||0)+1;
  updateTodayLive(); flushSoon(); syncTodaySoon();
}
function dayTotal(b){ let t=0; for(const k in b) t+=b[k]; return t; }
function dayStepCount(rec){ if(!rec) return 0; const sum=dayTotal(rec.buckets||{}); return (rec.total!=null && rec.total>0)? Math.max(rec.total,sum) : sum; }
function dayBouts(b){ const mins=Object.keys(b).map(Number).sort((x,y)=>x-y); const out=[]; let cur=null;
  for(const m of mins){ if(cur && (m-cur.endMin)<=STEP_GAP_MIN){ cur.endMin=m; cur.steps+=b[m]; } else { if(cur)out.push(cur); cur={startMin:m,endMin:m,steps:b[m]}; } }
  if(cur)out.push(cur); return out.filter(x=>x.steps>=BOUT_MIN_STEPS); }
function dayCadence(b){ let mins=0,steps=0; for(const k in b){ if(b[k]>CADENCE_MIN){ mins++; steps+=b[k]; } } return {mins,steps}; }
function hhmm(min){ const d=new Date(min*60000); return SP2(d.getHours())+':'+SP2(d.getMinutes()); }
function setStepLive(txt){ const el=$('#stepLive'); if(el)el.textContent=txt; }
function updateTodayLive(){ if(!$('#stepToday')||!curDay)return; const b=curDay.buckets, t=dayStepCount(curDay), cad=dayCadence(b);
  $('#stepToday').textContent=t.toLocaleString(); $('#stepDist').textContent=(t*stepStride()/1000).toFixed(2);
  $('#stepBouts').textContent=dayBouts(b).length; $('#stepCadMin').textContent=cad.mins; $('#stepCadSteps').textContent=cad.steps;
  const it=intensityOf(b); setTxt('#intLight',it.l); setTxt('#intMod',it.m); setTxt('#intVig',it.v); }
function startPedometer(){
  if(ped.enabled)return;
  const P=pedPlugin();
  if(P){ nativePed=P; setStepLive('● 正在启用硬件计步…');
    const after=granted=>{ if(!granted){ setStepLive('⚠ 未授予计步权限（设置里开启“身体活动”）'); return; }
      try{ P.start && P.start().catch(()=>{}); }catch(e){}
      try{ P.addListener && P.addListener('step', ev=>{ if(ev&&ev.steps!=null) applyHwSteps(ev.steps); }); }catch(e){}
      hwPoll(); _pedTimer=setInterval(hwPoll,5000); ped.enabled=true; setStepLive('● 硬件计步采集中（锁屏/后台亦累计）');
    };
    if(P.requestPermission){ try{ P.requestPermission().then(r=>after(!r||r.granted!==false)).catch(()=>after(true)); }catch(e){ after(true); } }
    else after(true);
    return;
  }
  // 回退：网页加速度计
  if(typeof DeviceMotionEvent==='undefined'){ setStepLive('⚠ 本机不支持运动传感器'); return; }
  const go=()=>{ window.addEventListener('devicemotion',onMotion); ped.enabled=true; setStepLive('● 自动采集中（保持应用打开）'); };
  if(typeof DeviceMotionEvent.requestPermission==='function'){ try{ DeviceMotionEvent.requestPermission().then(s=>{ if(s==='granted')go(); else setStepLive('⚠ 未授予运动权限'); }).catch(()=>setStepLive('⚠ 运动权限被拒绝')); }catch(e){ setStepLive('⚠ 权限请求失败'); } }
  else go();
}
function pedPlugin(){ try{ return (window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.Pedometer)||null; }catch(e){ return null; } }
function ensureCurTodayBucket(){ const day=stepDayKey(Date.now()); if(!curDay||curDay.day!==day){ flushNow(); curDay={day,buckets:{}}; } }
function applyHwSteps(steps){ if(!curDay) return; if(steps==null) steps=0;
  const d=(hwLast==null)?0:Math.max(0,steps-hwLast); hwLast=steps;
  curDay.total=Math.max(curDay.total||0, steps);
  if(d>0){ const min=Math.floor(Date.now()/60000); curDay.buckets[min]=(curDay.buckets[min]||0)+d; }
  updateTodayLive(); flushSoon(); syncTodaySoon(); }
function hwPoll(){ if(!nativePed) return; try{ nativePed.getToday().then(r=>{ if(!r) return;
  const day=r.day||stepDayKey(Date.now());
  if(r.prevDay && r.prevSteps>0){ persistPrevDay(r.prevDay, r.prevSteps); }
  if(!curDay || curDay.day!==day){ flushNow(); idbGet(DB.steps,day).then(ex=>{ curDay=(ex&&ex.day===day)?ex:{day,buckets:{}}; hwLast=null; applyHwSteps(r.steps); }).catch(()=>{ curDay={day,buckets:{}}; hwLast=null; applyHwSteps(r.steps); }); }
  else applyHwSteps(r.steps);
}).catch(()=>{}); }catch(e){} }
async function persistPrevDay(day,steps){ try{ const ex=await idbGet(DB.steps,day); const rec=(ex&&ex.day===day)?ex:{day,buckets:{}}; rec.total=Math.max(rec.total||0,steps); await idbPut(DB.steps,rec,day); syncDayToServer(rec); }catch(e){} }
function syncTodaySoon(){ if(!settings.stepsSync||!me||!token)return; if(_syncT)return; _syncT=setTimeout(()=>{ _syncT=null; syncDayToServer(curDay); }, 6000); }
async function syncDayToServer(rec){ if(!rec||!settings.stepsSync||!me||!token) return;
  const steps=dayStepCount(rec); if(steps<=0) return; const now=Date.now();
  if(rec===curDay && steps===_lastSyncSteps && now-_lastSync<120000) return;
  const b=rec.buckets||{}, outs=dayBouts(b), cad=dayCadence(b);
  _lastSync=now; _lastSyncSteps=steps;
  try{ await apiPost('steps',{ day:rec.day, steps:steps, distM:Math.round(steps*stepStride()), bouts:outs.length, cadMin:cad.mins, weight:parseFloat((me&&me.weight)||settings.weight||0)||0 }); }catch(e){} }
async function lastNDays(n){ const out=[]; const now=Date.now();
  for(let i=n-1;i>=0;i--){ const ts=now-i*86400000, day=stepDayKey(ts);
    const rec=(curDay&&day===curDay.day)?curDay:(await idbGet(DB.steps,day)); const d=new Date(ts);
    out.push({day,steps:dayStepCount(rec),wd:['日','一','二','三','四','五','六'][d.getDay()]}); } return out; }
async function drawStepChart(){ const cv=$('#stepChart'); if(!cv)return; const days=await lastNDays(7);
  const cw=cv.clientWidth||320; cv.width=cw*2; cv.height=280; const ctx=cv.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); const W=cw,H=140;
  ctx.clearRect(0,0,W,H); const pad=10, vals=days.map(d=>d.steps), max=Math.max(2000,...vals), bw=(W-pad*2)/7;
  ctx.font='10px sans-serif'; ctx.textAlign='center';
  vals.forEach((v,i)=>{ const bh=(H-26)*(v/max), x=pad+i*bw+bw*0.2, w=bw*0.6, y=H-16-bh;
    ctx.fillStyle=v?'#2e7d32':'#d7dee0'; ctx.fillRect(x,y,w,bh);
    ctx.fillStyle='#5a6b6f'; ctx.fillText(days[i].wd, x+w/2, H-4); if(v) ctx.fillText(v>=1000?(v/1000).toFixed(1)+'k':v, x+w/2, y-2); }); }
function sod(ts){ const d=new Date(ts); d.setHours(0,0,0,0); return d.getTime(); }
async function rangeRecs(startTs,endTs){ const all=await idbGetAll(DB.steps);
  if(curDay && new Date(curDay.day+'T00:00:00').getTime()>=startTs && !all.some(r=>r.day===curDay.day)) all.push(curDay);
  const out=[]; for(const r of all){ const t=new Date(r.day+'T00:00:00').getTime(); if(t>=startTs&&t<=endTs){ const s=dayStepCount(r); if(s>0)out.push({day:r.day,steps:s,buckets:r.buckets}); } }
  out.sort((a,b)=>a.day<b.day?-1:1); return out; }
async function reportRange(label,startTs){ const endTs=Date.now(), recs=await rangeRecs(startTs,endTs);
  const total=recs.reduce((a,x)=>a+x.steps,0), active=recs.length, avg=active?Math.round(total/active):0; let mx={steps:0,day:'-'};
  recs.forEach(x=>{ if(x.steps>mx.steps)mx=x; }); const goal=settings.stepGoal||8000, hit=recs.filter(x=>x.steps>=goal).length;
  const lines=['【'+label+'步数分析】','区间：'+new Date(startTs).toLocaleDateString('zh-CN')+' ~ '+new Date(endTs).toLocaleDateString('zh-CN'),'',
    '累计步数：'+total.toLocaleString()+' 步','累计距离：约 '+(total*stepStride()/1000).toFixed(2)+' km','活跃天数：'+active+' 天',
    '日均步数：'+avg.toLocaleString()+' 步','单日最高：'+mx.day+'（'+mx.steps.toLocaleString()+' 步）','达标（≥'+goal+'步）：'+hit+' 天'];
  return {text:lines.join('\n'),recs}; }
function monthSummary(recs){ const m={}; recs.forEach(x=>{ const k=x.day.slice(0,7); m[k]=(m[k]||0)+x.steps; });
  return Object.keys(m).sort().map(k=>k+'：'+m[k].toLocaleString()+' 步').join('\n'); }
// ---------- 步幅趋势（基于锻炼记录：距离/步数） ----------
function dateOf(r){ return new Date(r.createdAt).toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit'}); }
async function strideList(){ const rs=await idbGetAll(DB.routes); return rs.filter(r=>r.strideCm>=30&&r.strideCm<=160&&r.createdAt).sort((a,b)=>a.createdAt-b.createdAt); }
async function strideSessions(days){ const from=Date.now()-days*86400000; return (await strideList()).filter(r=>r.createdAt>=from); }
async function stridePrev(days){ const from=Date.now()-2*days*86400000, to=Date.now()-days*86400000; return (await strideList()).filter(r=>r.createdAt>=from&&r.createdAt<to); }
function avgCm(a){ return a.length? Math.round(a.reduce((s,r)=>s+r.strideCm,0)/a.length):0; }
async function strideReport(label,days){ const s=await strideSessions(days), p=await stridePrev(days);
  const avg=avgCm(s), pavg=avgCm(p), delta=pavg?avg-pavg:0, pct=pavg?Math.round((avg-pavg)/pavg*100):0;
  let mx=null,mn=null; s.forEach(r=>{ if(!mx||r.strideCm>mx.strideCm)mx=r; if(!mn||r.strideCm<mn.strideCm)mn=r; });
  const cad=s.length?Math.round(s.reduce((a,r)=>a+(r.cadenceSpm||0),0)/s.length):0;
  const L=['【'+label+'步幅分析】','区间：近 '+days+' 天 · 有效锻炼 '+s.length+' 次','',
    '平均步幅：'+(avg?avg+' cm':'暂无数据'),'平均步频：'+(cad?cad+' 步/分':'--')];
  if(pavg) L.push('上一周期平均：'+pavg+' cm','环比变化：'+(delta>=0?'+':'')+delta+' cm（'+(delta>=0?'+':'')+pct+'%） '+(delta>1?'↗ 步幅提升':delta<-1?'↘ 步幅下降':'→ 基本持平'));
  if(mx) L.push('最大步幅：'+mx.strideCm+' cm（'+dateOf(mx)+'）'); if(mn) L.push('最小步幅：'+mn.strideCm+' cm（'+dateOf(mn)+'）');
  if(s.length>=2 && avg){ const latest=s[s.length-1].strideCm;
    if(latest<avg-3) L.push('⚠ 最近一次步幅 '+latest+'cm 低于均值 '+avg+'cm（约 '+(avg-latest)+'cm），注意疲劳/状态下滑');
    else if(latest>avg+3) L.push('✓ 最近一次步幅 '+latest+'cm 高于均值，状态良好');
    else L.push('→ 最近一次步幅与均值接近，稳定'); }
  if(s.length){ L.push('','逐次记录（最近 14 次）：'); s.slice(-14).forEach(r=>L.push('  '+dateOf(r)+'  '+tIcon(r.type)+' 步幅'+r.strideCm+'cm · 步频'+(r.cadenceSpm||'-')+' · '+fmtDist(r.distanceM)+'km')); }
  else L.push('','提示：需先记录几次「徒步/跑步」（含距离与步数）才能分析步幅。');
  return L.join('\n');
}
async function updateStrideHead(){ const s=await strideSessions(90); $('#strideAvg').textContent=(avgCm(s)||'--'); $('#strideSess').textContent=s.length;
  // 若有实测步幅，用它作为距离换算默认（仅当用户未手动设过）
  if(s.length && !settings.strideManual){ const a=avgCm(s); if(a>=30&&a<=160){ settings.stride=a/100; saveSettings(); } } }
async function drawStrideChart(){ const cv=$('#strideChart'); if(!cv)return; const s=(await strideSessions(120)).slice(-14);
  const cw=cv.clientWidth||320; cv.width=cw*2; cv.height=240; const ctx=cv.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); const W=cw,H=120;
  ctx.clearRect(0,0,W,H); const pad=10;
  if(s.length<1){ ctx.fillStyle='#98a2a6'; ctx.font='12px sans-serif'; ctx.textAlign='center'; ctx.fillText('暂无步幅数据（先记录徒步/跑步）',W/2,H/2); return; }
  const vals=s.map(r=>r.strideCm), lo=Math.min(...vals)-5, hi=Math.max(...vals)+5, rng=(hi-lo)||1, step=(W-pad*2)/Math.max(1,s.length-1);
  ctx.strokeStyle='#2e7d32'; ctx.lineWidth=2; ctx.beginPath();
  s.forEach((r,i)=>{ const x=pad+i*step, y=H-18-((r.strideCm-lo)/rng)*(H-30); if(i===0)ctx.moveTo(x,y); else ctx.lineTo(x,y); }); ctx.stroke();
  s.forEach((r,i)=>{ const x=pad+i*step, y=H-18-((r.strideCm-lo)/rng)*(H-30); ctx.fillStyle='#2e7d32'; ctx.beginPath(); ctx.arc(x,y,2.5,0,7); ctx.fill();
    ctx.fillStyle='#5a6b6f'; ctx.font='9px sans-serif'; ctx.textAlign='center'; ctx.fillText(r.strideCm, x, y-5); if(i%2===0)ctx.fillText(dateOf(r),x,H-4); });
}

// ---------- 更多分析：强度分级 / 达标 / 热图 / 配速趋势 / 减脂 / 负荷恢复 ----------
function setTxt(s,v){ const el=$(s); if(el) el.textContent=v; }
async function allStepDays(){ const all=await idbGetAll(DB.steps); if(curDay && !all.some(r=>r.day===curDay.day)) all.push(curDay); return all; }
async function lastDaysRecs(days){ const from=Date.now()-days*86400000; return (await allStepDays()).filter(r=>new Date(r.day+'T00:00:00').getTime()>=from); }
async function rangeSteps(days){ return (await lastDaysRecs(days)).reduce((a,r)=>a+dayTotal(r.buckets),0); }
function intensityOf(b){ let l=0,m=0,v=0; for(const k in b){ const c=b[k]||0; if(c<=0)continue; if(c>=100)v++; else if(c>=60)m++; else l++; } return {l,m,v}; }
function intensityRange(recs){ const t={l:0,m:0,v:0}; recs.forEach(r=>{ const x=intensityOf(r.buckets); t.l+=x.l;t.m+=x.m;t.v+=x.v; }); return t; }
async function heatData(days){ const grid=[...Array(7)].map(()=>Array(24).fill(0)); const from=Date.now()-days*86400000;
  for(const r of await allStepDays()){ for(const k in r.buckets){ const t=Number(k)*60000; if(t<from)continue; const d=new Date(t); grid[d.getDay()][d.getHours()]+=r.buckets[k]; } } return grid; }
async function drawHeat(){ const cv=$('#heatCanvas'); if(!cv)return; const g=await heatData(90);
  const cw=cv.clientWidth||320; const cell=Math.max(7,Math.floor((cw-26)/24)); const top=12,left=16; const H=top+cell*7+6;
  cv.width=Math.round(cw*2); cv.height=Math.round(H*2); const ctx=cv.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); ctx.clearRect(0,0,cw,H);
  let max=1; g.forEach(row=>row.forEach(v=>{ if(v>max)max=v; }));
  const wd=['日','一','二','三','四','五','六']; ctx.font='9px sans-serif';
  for(let h=0;h<24;h+=3){ ctx.fillStyle='#8a979c'; ctx.textAlign='center'; ctx.fillText(h, left+h*cell+cell/2, top-3); }
  for(let d0=0;d0<7;d0++){ ctx.fillStyle='#8a979c'; ctx.textAlign='left'; ctx.fillText(wd[d0],1,top+d0*cell+cell-2);
    for(let h=0;h<24;h++){ const v=g[d0][h]; ctx.fillStyle=v?('rgba(46,125,50,'+(0.18+0.82*(v/max)).toFixed(2)+')'):'#eef1f0'; ctx.fillRect(left+h*cell,top+d0*cell,cell-1,cell-1); } } }
async function dayMap(){ const all=await allStepDays(); const m={}; all.forEach(r=>m[r.day]=dayStepCount(r)); return m; }
async function stepStreak(){ const m=await dayMap(); const goal=settings.stepGoal||8000; const keyOf=dd=>dd.getFullYear()+'-'+SP2(dd.getMonth()+1)+'-'+SP2(dd.getDate());
  let p=new Date(); if((m[keyOf(p)]||0)<goal) p=new Date(p.getTime()-86400000);
  let cur=0; for(;;){ if((m[keyOf(p)]||0)>=goal){ cur++; p=new Date(p.getTime()-86400000); } else break; }
  const hit=Object.keys(m).filter(k=>m[k]>=goal).sort(); let longest=0,run=0,prev=null;
  hit.forEach(k=>{ const t=new Date(k+'T00:00:00').getTime(); run=(prev&&t-prev===86400000)?run+1:1; if(run>longest)longest=run; prev=t; }); return {cur,longest}; }
async function stepRate(days){ const m=await dayMap(); const goal=settings.stepGoal||8000; let hit=0,act=0;
  for(let i=0;i<days;i++){ const s=m[stepDayKey(Date.now()-i*86400000)]||0; if(s>0)act++; if(s>=goal)hit++; } return {hit,act,days}; }
function mmss(s){ const m=Math.floor(s/60),ss=Math.round(s%60); return m+"'"+SP2(ss)+'"'; }
async function paceRoutes(){ return (await idbGetAll(DB.routes)).filter(r=>(r.type==='hike'||r.type==='run')&&paceOf(r)&&r.createdAt).sort((a,b)=>a.createdAt-b.createdAt); }
async function drawPaceTrend(){ const cv=$('#paceCanvas'); if(!cv)return; const s=(await paceRoutes()).slice(-14);
  const cw=cv.clientWidth||320; cv.width=cw*2; cv.height=240; const ctx=cv.getContext('2d'); ctx.setTransform(2,0,0,2,0,0); const W=cw,H=120; ctx.clearRect(0,0,W,H);
  if(s.length<2){ ctx.fillStyle='#98a2a6'; ctx.font='12px sans-serif'; ctx.textAlign='center'; ctx.fillText('暂无配速数据（先记录徒步/跑步）',W/2,H/2); return; }
  const ps=s.map(r=>paceOf(r)/60); const lo=Math.min(...ps),hi=Math.max(...ps),rng=(hi-lo)||1,step=(W-20)/Math.max(1,s.length-1);
  ctx.strokeStyle='#e67e22'; ctx.lineWidth=2; ctx.beginPath();
  s.forEach((r,i)=>{ const x=10+i*step, y=20+((hi-ps[i])/rng)*(H-42); if(!i)ctx.moveTo(x,y);else ctx.lineTo(x,y); }); ctx.stroke();
  s.forEach((r,i)=>{ const x=10+i*step, y=20+((hi-ps[i])/rng)*(H-42); ctx.fillStyle='#e67e22'; ctx.beginPath(); ctx.arc(x,y,2.5,0,7); ctx.fill();
    ctx.fillStyle='#5a6b6f'; ctx.font='9px sans-serif'; ctx.textAlign='center'; ctx.fillText(ps[i].toFixed(1),x,y-5); if(i%2===0)ctx.fillText(dateOf(r),x,H-4); }); }
async function paceReport(label,days){ const from=Date.now()-days*86400000; const rs=(await paceRoutes()).filter(r=>r.createdAt>=from);
  if(!rs.length) return ['【'+label+'配速分析】','近 '+days+' 天暂无徒步/跑步记录。'].join('\n');
  const ps=rs.map(r=>paceOf(r)); const avg=ps.reduce((a,b)=>a+b,0)/ps.length, best=Math.min(...ps), worst=Math.max(...ps);
  const prev=(await paceRoutes()).filter(r=>r.createdAt>=from-days*86400000&&r.createdAt<from); const pavg=prev.length?prev.reduce((a,r)=>a+paceOf(r),0)/prev.length:0;
  const L=['【'+label+'配速分析】','区间：近 '+days+' 天 · 锻炼 '+rs.length+' 次','','平均配速：'+mmss(avg)+' /km','最佳：'+mmss(best)+'　最慢：'+mmss(worst)];
  if(pavg) L.push('上一周期平均：'+mmss(pavg)+'（'+(avg<pavg?'↗ 提速 '+mmss(pavg-avg):(avg>pavg?'↘ 放慢 '+mmss(avg-pavg):'→ 持平'))+'）');
  L.push('','逐次（最近 14 次）：'); rs.slice(-14).forEach(r=>L.push('  '+dateOf(r)+'  '+tIcon(r.type)+' '+mmss(paceOf(r))+'/km · '+fmtDist(r.distanceM)+'km'));
  return L.join('\n'); }
async function fatLossReport(){ const logs=await getWeightLogs(); const height=parseFloat(me&&me.height)||0;
  const now=Date.now(); const wNow=logs.length?logs[logs.length-1].weight:null; const wPrev=weightAt(logs, now-28*86400000);
  const steps7=await rangeSteps(7), steps28=await rangeSteps(28);
  const L=['【减脂联合分析】','近7天步数：'+steps7.toLocaleString()+'　近28天步数：'+steps28.toLocaleString(),'近28天日均步数：'+Math.round(steps28/28).toLocaleString()];
  if(wNow){ const bmi=height?bmiOf(wNow,height):null; L.push('当前体重：'+wNow+' kg'+(bmi?(' · BMI '+bmi.toFixed(1)+'（'+bmiCat(bmi)+'）'):'')); }
  if(wNow&&wPrev){ const dw=wNow-wPrev; L.push('近4周体重：'+(dw>0?'+':'')+dw.toFixed(1)+' kg（'+(dw<-0.3?'↘ 下降':dw>0.3?'↗ 上升':'→ 基本持平')+'）'); }
  else L.push('体重趋势：数据不足，请在「报告-记录体重」坚持每天称重');
  const estCal=(steps28*stepStride()/1000)*0.7*(wNow||settings.weight||60);
  L.push('近4周步行额外消耗（估）：约 '+Math.round(estCal).toLocaleString()+' 千卡 ≈ '+(estCal/7700).toFixed(2)+' kg 脂肪');
  return L.join('\n'); }
async function loadReport(){ const rs=await idbGetAll(DB.routes); const D=86400000, now=Date.now();
  const w7=rs.filter(r=>r.createdAt>=now-7*D), wprev=rs.filter(r=>r.createdAt>=now-14*D&&r.createdAt<now-7*D);
  const climb7=w7.reduce((a,r)=>a+(r.ascentM||0),0), dist7=w7.reduce((a,r)=>a+(r.distanceM||0),0), cal7=w7.reduce((a,r)=>a+(r.calories||0),0), prevCal=wprev.reduce((a,r)=>a+(r.calories||0),0);
  const steps7=await rangeSteps(7), inten=intensityRange(await lastDaysRecs(7)), rec2=intensityRange(await lastDaysRecs(2));
  let advice; if(steps7>=45000||dist7>=20000) advice=(rec2.v>=20?'本周训练量偏高，安排1天休息、拉伸与充足睡眠。':'近两天活跃度较低，适合安排轻松恢复或休息。');
  else if(steps7>=25000) advice='训练量适中，保持节奏，可隔天一次中等强度锻炼。';
  else advice='本周活动量偏低，建议每周≥3 次步行/跑步，循序渐进。';
  return ['【训练负荷与恢复】','近7天锻炼：'+w7.length+' 次','总里程：'+fmtDist(dist7)+' km　总爬升：'+Math.round(climb7)+' m','本周消耗（记录）：约 '+cal7+' 千卡'+(prevCal?('　较上周：'+((cal7-prevCal)>=0?'+':'')+(cal7-prevCal)+' 千卡'):''),
    '近7天步数：'+steps7.toLocaleString()+' 步','强度时长：轻度 '+inten.l+' 分　中度 '+inten.m+' 分　高强度 '+inten.v+' 分','','恢复建议：'+advice].join('\n'); }

// ---------- 网站步数汇总（服务器） ----------
async function serverSteps(scope){ try{ const r=await fetch(API+'?action=stepslist&scope='+encodeURIComponent(scope)+'&days=365',{cache:'no-store',headers:{'X-Token':token}}); if(!r.ok) throw 0; return await r.json(); }catch(e){ return {ok:false,error:'网络错误/未登录'}; } }
function serverSummaryReport(scope,res){ if(!res||!res.ok) return '加载失败：'+((res&&res.error)||'请登录后再试');
  const goal=settings.stepGoal||8000;
  if(scope==='mine'){ const d=res.data||[]; const total=d.reduce((a,x)=>a+(x.steps||0),0), avg=d.length?Math.round(total/d.length):0; const mx=d.reduce((m,x)=>(!m||(x.steps||0)>m.steps)?x:m,null); const hit=d.filter(x=>(x.steps||0)>=goal).length;
    return ['【网站步数汇总 · 我的】','同步天数：'+d.length,'累计步数：'+total.toLocaleString()+' 步','日均：'+avg.toLocaleString()+' 步','单日最高：'+(mx?(mx.day+' · '+mx.steps.toLocaleString()+' 步'):'--'),'达标(≥'+goal+')：'+hit+' 天','','近14天：','  '+(d.slice(-14).map(x=>x.day.slice(5)+':'+x.steps).join('  ')||'暂无')].join('\n'); }
  const us=res.users||[]; const L=['【网站步数汇总 · 全部用户】','用户数：'+us.length,''];
  us.forEach(u=>{ const d=u.data||[]; const total=d.reduce((a,x)=>a+(x.steps||0),0), avg=d.length?Math.round(total/d.length):0; L.push('· '+u.nickname+'：累计 '+total.toLocaleString()+' 步 · 日均 '+avg.toLocaleString()+' · 记录 '+d.length+' 天'); });
  if(!us.length) L.push('服务器暂无步数汇总数据。'); return L.join('\n'); }
async function renderWebSteps(scope){ const box=$('#webReport'); if(!box) return; if(!me||!token){ box.textContent='请先在「我的资料」登录，才能查看/同步网站汇总。'; return; } box.textContent='加载中…'; const res=await serverSteps(scope); _lastWeb=serverSummaryReport(scope,res); box.textContent=_lastWeb; }

async function renderSteps(){ if(!curDay) await ensureToday(); updateTodayLive();
  const si=$('#stepStride'); if(si) si.value=Math.round(stepStride()*100);
  const gi=$('#stepGoal'); if(gi) gi.value=settings.stepGoal||8000;
  const ss=$('#setStepsSync'); if(ss) ss.checked=!!settings.stepsSync;
  drawStepChart(); updateStrideHead(); drawStrideChart(); drawHeat(); drawPaceTrend();
  const st=await stepStreak(); setTxt('#stNow',st.cur); setTxt('#stBest',st.longest);
  const rt=await stepRate(30); setTxt('#stRate',(rt.days?Math.round(rt.hit/rt.days*100):0)+'%');
  // 打开页面自动生成一份分析报告（无需点按钮）
  try{
    const b=curDay.buckets, outs=dayBouts(b), cad=dayCadence(b), t=dayStepCount(curDay), it=intensityOf(b);
    const s=['【今日步数分析】',curDay.day,'','总步数：'+t+' 步','步行距离：约 '+(t*stepStride()/1000).toFixed(2)+' km','持续≥'+BOUT_MIN_STEPS+'步的活动：'+outs.length+' 次'];
    outs.forEach((o,i)=>s.push('  活动'+(i+1)+'：'+o.steps+' 步（'+hhmm(o.startMin)+'–'+hhmm(o.endMin)+'）'));
    s.push('强度：轻度 '+it.l+' 分 · 中度 '+it.m+' 分 · 高强度 '+it.v+' 分');
    s.push('步频>'+CADENCE_MIN+'：'+cad.mins+' 分钟，共 '+cad.steps+' 步');
    _lastReport=s.join('\n'); setTxt('#stepReport',_lastReport);
    _lastStride=await strideReport('本周',7); setTxt('#strideReport',_lastStride);
    _lastPace=await paceReport('本周',7); setTxt('#paceReport',_lastPace);
    _lastFat=await fatLossReport(); setTxt('#fatReport',_lastFat);
    _lastLoad=await loadReport(); setTxt('#loadReport',_lastLoad);
  }catch(e){}
}
function initStepsUI(){
  const setRep=t=>{ _lastReport=t; const el=$('#stepReport'); if(el)el.textContent=t; };
  $('#btnStepToday') && $('#btnStepToday').addEventListener('click',()=>{ if(!curDay)return; const b=curDay.buckets, outs=dayBouts(b), cad=dayCadence(b), t=dayStepCount(curDay);
    const s=['【今日步数分析】',curDay.day,'','总步数：'+t+' 步','步行距离：约 '+(t*stepStride()/1000).toFixed(2)+' km','持续≥'+BOUT_MIN_STEPS+'步的活动：'+outs.length+' 次'];
    outs.forEach((o,i)=>s.push('  活动'+(i+1)+'：'+o.steps+' 步（'+hhmm(o.startMin)+'–'+hhmm(o.endMin)+'）'));
    s.push('步频>'+CADENCE_MIN+' 步/分：'+cad.mins+' 分钟，共 '+cad.steps+' 步'); setRep(s.join('\n')); });
  $('#btnStepWeek') && $('#btnStepWeek').addEventListener('click',async()=>{ const r=await reportRange('本周',sod(Date.now()-6*86400000)); setRep(r.text+'\n\n每日明细：\n'+r.recs.map(x=>x.day+'：'+x.steps+' 步').join('\n')); });
  $('#btnStepMonth') && $('#btnStepMonth').addEventListener('click',async()=>{ const d=new Date(); const r=await reportRange('本月',sod(new Date(d.getFullYear(),d.getMonth(),1).getTime())); setRep(r.text+'\n\n每日明细：\n'+r.recs.map(x=>x.day+'：'+x.steps+' 步').join('\n')); });
  $('#btnStepYear') && $('#btnStepYear').addEventListener('click',async()=>{ const d=new Date(); const r=await reportRange('本年',sod(new Date(d.getFullYear(),0,1).getTime())); setRep(r.text+'\n\n月度汇总：\n'+monthSummary(r.recs)); });
  $('#btnStepShare') && $('#btnStepShare').addEventListener('click',async()=>{ const txt=_lastReport||($('#stepReport')&&$('#stepReport').textContent)||'';
    if(!txt.trim()){ toast('请先生成报告'); return; }
    if(navigator.share){ try{ await navigator.share({title:'步数分析',text:txt}); return; }catch(e){} }
    try{ await navigator.clipboard.writeText(txt); toast('报告已复制'); }catch(e){ toast('无法分享/复制'); } });
  const si=$('#stepStride'); if(si) si.addEventListener('change',()=>{ settings.stride=(parseFloat(si.value)||68)/100; settings.strideManual=true; saveSettings(); renderSteps(); });
  const gi=$('#stepGoal'); if(gi) gi.addEventListener('change',()=>{ settings.stepGoal=parseInt(gi.value)||8000; saveSettings(); });
  const setStr=t=>{ _lastStride=t; const el=$('#strideReport'); if(el)el.textContent=t; };
  $('#btnStrideWeek') && $('#btnStrideWeek').addEventListener('click',async()=>{ setStr(await strideReport('本周',7)); });
  $('#btnStrideMonth') && $('#btnStrideMonth').addEventListener('click',async()=>{ setStr(await strideReport('本月',30)); });
  $('#btnStrideYear') && $('#btnStrideYear').addEventListener('click',async()=>{ setStr(await strideReport('本年',365)); });
  $('#btnStrideShare') && $('#btnStrideShare').addEventListener('click',async()=>{ const txt=_lastStride||($('#strideReport')&&$('#strideReport').textContent)||'';
    if(!txt.trim()){ toast('请先生成步幅报告'); return; }
    if(navigator.share){ try{ await navigator.share({title:'步幅分析',text:txt}); return; }catch(e){} }
    try{ await navigator.clipboard.writeText(txt); toast('已复制'); }catch(e){ toast('无法分享/复制'); } });
  const doShare=(get,elSel,title)=>async()=>{ const txt=(get&&get())||($(elSel)&&$(elSel).textContent)||''; if(!txt.trim()){ toast('请先生成报告'); return; }
    if(navigator.share){ try{ await navigator.share({title,text:txt}); return; }catch(e){} }
    try{ await navigator.clipboard.writeText(txt); toast('已复制'); }catch(e){ toast('无法分享/复制'); } };
  const setP=t=>{ _lastPace=t; const e=$('#paceReport'); if(e)e.textContent=t; };
  $('#btnPaceWeek') && $('#btnPaceWeek').addEventListener('click',async()=>{ setP(await paceReport('本周',7)); });
  $('#btnPaceMonth') && $('#btnPaceMonth').addEventListener('click',async()=>{ setP(await paceReport('本月',30)); });
  $('#btnPaceYear') && $('#btnPaceYear').addEventListener('click',async()=>{ setP(await paceReport('本年',365)); });
  $('#btnFat') && $('#btnFat').addEventListener('click',async()=>{ _lastFat=await fatLossReport(); const e=$('#fatReport'); if(e)e.textContent=_lastFat; });
  $('#btnFatShare') && $('#btnFatShare').addEventListener('click',doShare(()=>_lastFat,'#fatReport','减脂分析'));
  $('#btnLoad') && $('#btnLoad').addEventListener('click',async()=>{ _lastLoad=await loadReport(); const e=$('#loadReport'); if(e)e.textContent=_lastLoad; });
  $('#btnLoadShare') && $('#btnLoadShare').addEventListener('click',doShare(()=>_lastLoad,'#loadReport','训练负荷'));
  $('#btnWebMine') && $('#btnWebMine').addEventListener('click',()=>renderWebSteps('mine'));
  $('#btnWebAll') && $('#btnWebAll').addEventListener('click',()=>renderWebSteps('all'));
  $('#btnWebShare') && $('#btnWebShare').addEventListener('click',doShare(()=>_lastWeb,'#webReport','网站步数汇总'));
  const ss=$('#setStepsSync'); if(ss) ss.addEventListener('change',()=>{ settings.stepsSync=ss.checked; saveSettings(); if(ss.checked) syncTodaySoon(); });
}

(async function init(){
  await openDB(); await loadSettings(); try{ initMap(); }catch(e){ console.error('map init failed',e); } updateLayerBtns(); enhancePassword(); loadCustomLogo(); initVoiceBar();
  try{ await ensureToday(); }catch(e){} initStepsUI(); startPedometer();
  document.addEventListener('visibilitychange',()=>{ if(document.hidden){ flushNow(); syncDayToServer(curDay); } else { flushNow(); if(nativePed) hwPoll(); if(curDay) updateTodayLive(); if($('#view-steps')&&!$('#view-steps').hidden) renderSteps(); } });
  window.addEventListener('pagehide',()=>{ flushNow(); syncDayToServer(curDay); });
  if('serviceWorker' in navigator){ try{ navigator.serviceWorker.register('sw.js'); }catch(e){} }
  loadSession();
  if(token){
    const r=await apiMe();
    if(r.ok){ me=r.user; applyMe(); showApp(); }
    else { clearSession(); showAuth(); }
  } else showAuth();
})();
})();
