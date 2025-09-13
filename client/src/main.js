// =========================
// Client v5.2 — Editor Pro
// =========================

const TILE = 32;
const API_HOST = `${location.hostname}:${3000}`;
const API_BASE = `${location.protocol}//${API_HOST}`;
const WS_URL   = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${API_HOST}`;
let lastPaintTile = null;      // último tile pintado no arraste
let paintedThisDrag = null;    // Set de "x,y" pintados nessa passada
const state = {
  mode: 'move',
  activeLayer: 0,
  zoom: 2,
  ws: null, me: null,
  players: new Map(), npcs: [], map: null,
  tilesets: [], activeTileset: null,
  paintSource: null, // {tsId, tileId, ids?}
  keys: {}, hover:{x:-1,y:-1},
  mapsList: [], mapIndex: -1,
  // edição
  editMode: false,
  dirty: false,
  showCollisions: true,
  terrainAuto: false,
  terrain: null,

};

// ===== DOM =====
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled=false;
const DPR = () => Math.max(1, Math.floor(window.devicePixelRatio || 1));
state.dpr = DPR();

function fitCanvas(){
  state.dpr = DPR();
  const w = window.innerWidth, h = window.innerHeight;

  // tamanho CSS já é 100vw/100vh pelo CSS
  canvas.width  = Math.floor(w * state.dpr);   // bitmap interno
  canvas.height = Math.floor(h * state.dpr);

  // SEM suavização em nenhum engine
  ctx.imageSmoothingEnabled = false;
  ctx.webkitImageSmoothingEnabled = false;
  ctx.mozImageSmoothingEnabled = false;
}
window.addEventListener('resize', fitCanvas);
fitCanvas();

const nameInput = document.getElementById('name');
const tilesetsDiv = document.getElementById('tilesets');
const paletteDiv = document.getElementById('palette');
state.chatActive = false;
const chatLog = document.getElementById('chatLog');
const chatInput = document.getElementById('chatInput');
const chatForm = document.getElementById('chatForm');
const cursorInfo = document.getElementById('cursorInfo');
const statusDiv = document.getElementById('status');
const btnUndo = document.getElementById('btnUndo');
const btnRedo = document.getElementById('btnRedo');
const btnModePaint = document.getElementById('btnModePaint');
const btnModeColl  = document.getElementById('btnModeColl');

function setModePaint(){
  state.mode='paint';
  btnModePaint.classList.add('active'); btnModeColl.classList.remove('active');
}
function toggleColl(){
  if(state.mode==='coll'){ setModePaint(); }
  else { state.mode='coll'; btnModeColl.classList.add('active'); btnModePaint.classList.remove('active'); }
}
btnModePaint.onclick = setModePaint;
const btnTerrain = document.getElementById('btnTerrain');
btnTerrain.onclick = () => {
  if (!state.terrain) {
    addChatLine('[AutoTerreno] Primeiro selecione um bloco 3×4 na paleta e aperte T para configurar.');
    return;
  }
  state.terrainAuto = !state.terrainAuto;
  btnTerrain.classList.toggle('active', state.terrainAuto);
  addChatLine(`[AutoTerreno] ${state.terrainAuto ? 'ON' : 'OFF'}`);
};

btnModeColl.onclick  = toggleColl;
function setChat(on){
  state.chatActive = !!on;
  if(state.chatActive){
    chatInput.disabled = false;
    chatInput.value = '';
    chatInput.focus();
  }else{
    chatInput.blur();
  }
}

btnUndo.onclick = ()=>{ if(state.editMode) doUndo(); };
btnRedo.onclick = ()=>{ if(state.editMode) doRedo(); };
const layerBox = document.getElementById('layerBox');
const undoStack = [];
const redoStack = [];
const MAX_STACK = 100;
function pushUndo(op){ undoStack.push(op); if(undoStack.length>MAX_STACK) undoStack.shift(); redoStack.length=0; }
function idxToXY(i,w){ return { x: i % w, y: Math.floor(i / w) }; }
function applyChanges(changes, layerIndex, toPrev=false){
  const m = state.map; const w=m.width;
  for(const ch of changes){
    const val = toPrev ? ch.prev : ch.next;
    if(layerIndex==='coll'){
      m.collisions[ch.i] = val;
      const {x,y}=idxToXY(ch.i,w);
      send({type:'paint_collision', x, y, value: val?1:0});
    }else{
      m.layers[layerIndex][ch.i] = val;
      const {x,y}=idxToXY(ch.i,w);
      send({type:'paint', layer: layerIndex, x, y, tileId: val});
    }
  }
  markDirty();
}
function doUndo(){
  const op = undoStack.pop(); if(!op) return;
  if(op.type==='tiles') applyChanges(op.changes, op.layer, true);
  if(op.type==='coll')  applyChanges(op.changes, 'coll', true);
  redoStack.push(op);
}
function doRedo(){
  const op = redoStack.pop(); if(!op) return;
  if(op.type==='tiles') applyChanges(op.changes, op.layer, false);
  if(op.type==='coll')  applyChanges(op.changes, 'coll', false);
  undoStack.push(op);
}
const btnClearLayer = document.getElementById('btnClearLayer');
if (btnClearLayer) {
  btnClearLayer.onclick = ()=>{
    if(!state.editMode || !state.map) return;
    const L = state.map.layers[state.activeLayer]; if(!L) return;
    const changes=[];
    for(let i=0;i<L.length;i++){
      const prev=L[i];
      if(prev && prev!==0){ changes.push({i, prev, next:0}); L[i]=0; }
    }
    if(changes.length) pushUndo({type:'tiles', layer: state.activeLayer, changes});
    markDirty();
  };
}

// Edição (painel)
const editorPanel  = document.getElementById('editorPanel');
const toggleEditBt = document.getElementById('toggleEdit');
const mapNameEl = document.getElementById('mapName');
const mapWEl = document.getElementById('mapW');
const mapHEl = document.getElementById('mapH');
const btnNewMap = document.getElementById('btnNewMap');
const btnSave   = document.getElementById('btnSave');
const btnClose  = document.getElementById('btnClose');
const mapSelect2 = document.getElementById('mapSelect2');
const mapSave = document.getElementById('mapSave');
const mapLoad2  = document.getElementById('mapLoad2');
const btnFillPanel = document.getElementById('btnFill');
const editorHeader = document.getElementById('editorHeader');
function setDirty(on){
  state.dirty = !!on;
  const topSave = document.getElementById('saveMap');
  if (topSave) topSave.disabled = !on || !state.editMode;
  if (typeof btnSave !== 'undefined') btnSave.disabled = !on;
}

function syncMapNameUI(name, w, h){
  // painel do editor
  if (mapNameEl) mapNameEl.value = name || '';
  if (mapWEl)    mapWEl.value = w ?? 80;
  if (mapHEl)    mapHEl.value = h ?? 60;

  // se você tiver um input/label no topo para o nome do mapa, atualize aqui:
  const topInput = document.getElementById('mapNameTop');  // opcional
  if (topInput) topInput.value = name || '';

  const topLabel = document.getElementById('currentMap');  // opcional (span/label)
  if (topLabel) topLabel.textContent = name || '';

  updateCreateGoLabel?.();
}

(function makeDraggable(panel, handle){
  let dragging=false, ox=0, oy=0, startX=0, startY=0;
  function clamp(x,y){
    const W = window.innerWidth, H = window.innerHeight;
    const rect = panel.getBoundingClientRect();
    const w=rect.width, h=rect.height;
    x = Math.max(0, Math.min(W - w, x));
    y = Math.max(0, Math.min(H - h, y));
    return {x,y};
  }
  handle.addEventListener('mousedown', (e)=>{
    dragging=true;
    const r=panel.getBoundingClientRect();
    startX=r.left; startY=r.top;
    ox=e.clientX; oy=e.clientY;
    document.body.style.userSelect='none';
  });
  window.addEventListener('mousemove', (e)=>{
    if(!dragging) return;
    const nx = startX + (e.clientX - ox);
    const ny = startY + (e.clientY - oy);
    const p = clamp(nx, ny);
    panel.style.left = p.x+'px';
    panel.style.top  = p.y+'px';
    panel.style.right = 'auto'; // solta o right fixo
  });
  window.addEventListener('mouseup', ()=>{
    dragging=false; document.body.style.userSelect='';
  });
})(editorPanel, editorHeader);
function makeDraggablePanel(panel){
  const header = panel.querySelector('.panelHeader');
  (function(panel, handle){
    let dragging=false, ox=0, oy=0, startX=0, startY=0;
    function clamp(x,y){
      const W = window.innerWidth, H = window.innerHeight;
      const r = panel.getBoundingClientRect();
      const w=r.width, h=r.height;
      x = Math.max(0, Math.min(W-w, x));
      y = Math.max(0, Math.min(H-h, y));
      return {x,y};
    }
    handle.addEventListener('mousedown', (e)=>{
      dragging=true;
      const r=panel.getBoundingClientRect();
      startX=r.left; startY=r.top;
      ox=e.clientX; oy=e.clientY;
      document.body.style.userSelect='none';
    });
    window.addEventListener('mousemove', (e)=>{
      if(!dragging) return;
      const nx = startX + (e.clientX - ox);
      const ny = startY + (e.clientY - oy);
      const p = clamp(nx,ny);
      panel.style.left = p.x+'px';
      panel.style.top  = p.y+'px';
      panel.style.right = 'auto';
    });
    window.addEventListener('mouseup', ()=>{ dragging=false; document.body.style.userSelect=''; });
  })(panel, header);
}
['skillsPanel','itemsPanel','partyPanel'].forEach(id=>{
  const p = document.getElementById(id);
  makeDraggablePanel(p);
});
document.getElementById('btnSkills').onclick=()=>{ const p=skillsPanel; p.style.display=p.style.display==='none'?'block':'none'; };
document.getElementById('btnItems').onclick =()=>{ const p=itemsPanel;  p.style.display=p.style.display==='none'?'block':'none'; };
document.getElementById('btnParty').onclick =()=>{ const p=partyPanel;  p.style.display=p.style.display==='none'?'block':'none'; };
function updateCreateGoLabel(){
  const name = (mapNameEl.value||'').trim();
  const exists = !!state.mapsList.find(m => m === name);
  btnNewMap.textContent = exists ? 'Ir' : 'Criar';
}

mapNameEl.addEventListener('input', updateCreateGoLabel);
// após abrir o painel/refresh:
toggleEditBt.onclick = () => {
  const on = !state.editMode;
  setEditMode(on);
  editorPanel.style.display = on ? 'block' : 'none';
  if(on){
    mapNameEl.value = state.map?.name || '';
    mapWEl.value = state.map?.width || 80;
    mapHEl.value = state.map?.height || 60;
    refreshMaps();
    buildTilesetsInPanel();
    updateCreateGoLabel();
  }
};
btnClose.onclick = () => { editorPanel.style.display = 'none'; setEditMode(false); };
btnNewMap.onclick = () => {
  const name = (mapNameEl.value || 'mapa').trim();
  if(name) goToMapByName(name);   // "Criar/Ir"
};

mapLoad2.onclick = () => {
  const typed = (mapNameEl.value||'').trim();
  if(typed){ goToMapByName(typed); return; }
  const idx = parseInt(mapSelect2.value||'-1',10);
  if(idx>=0 && idx<state.mapsList.length) goToMapByName(state.mapsList[idx]);
};

mapSave.onclick = () => saveIfEditable();  // "Salvar"

async function goToMapByName(name){
  name = (name||'').trim();
  if(!name) return;

  // tenta carregar
  try{
    const r = await fetch(`${API_BASE}/maps/`+encodeURIComponent(name));
    if (r.ok) {
      const map = await r.json();
      state.map = map;
      send({ type:'replace_map', map });

      // atualiza o input
      mapNameEl.value = map.name;   // <<< aqui

      mapWEl.value = map.width;
      mapHEl.value = map.height;
      state.dirty = false; btnSave.disabled = true;
      addChatLine('[OK] Mapa carregado: ' + map.name);
      return;

    }
  }catch{}

  // se não existir: cria e já vai (sem salvar aqui)
  const w = Math.max(8, parseInt(mapWEl.value||'80',10));
  const h = Math.max(8, parseInt(mapHEl.value||'60',10));
  const make = ()=> new Array(w*h).fill(0);

  const newMap = {
    name,
    width: w,
    height: h,
    layers: [make(), make(), make(), make()],
    collisions: new Array(w*h).fill(0),
    meta: {}
  };

  state.map = newMap;
  send({ type:'replace_map', map:newMap });
  state.dirty = true;            // criou localmente -> está "sujo" até salvar
  btnSave.disabled = false;
  addChatLine('[OK] Mapa criado localmente: ' + name + ' (clique SALVAR)');
}

btnSave.onclick = saveIfEditable;
mapLoad2.onclick = ()=>{
  const typed = (mapNameEl.value||'').trim();
  if(typed){ goToMapByName(typed); return; }
  const idx=parseInt(mapSelect2.value||'-1',10);
  if(idx>=0 && idx<state.mapsList.length) goToMapByName(state.mapsList[idx]);
};
btnFillPanel.onclick = () => {
  if (!state.editMode) return;
  state.mode = 'fill';         // entra no modo balde
  setModePaint();              // garante estilos do grupo (opcional)
  state.mode = 'fill';         // re-força o modo depois do setModePaint
};

// ===== helpers edição =====
function setEditMode(on){
  state.editMode = !!on;
  document.body.classList.toggle('editing', state.editMode);
  document.getElementById('saveMap').disabled = !state.editMode || !state.dirty;
  // document.getElementById('btnFill').disabled    = !state.editMode;
  if(state.editMode) setModePaint();
}
function markDirty(){
  state.dirty = true;
  if(state.editMode){
    document.getElementById('saveMap').disabled = false;
    btnSave.disabled = false;
  }
}
async function saveIfEditable(){
  if(!state.editMode || !state.map) return;

  state.map.name = mapNameEl.value.trim() || state.map.name || 'mapa';

  try{
    const res = await saveMapByName(state.map);   // PUT /maps/:name
    if (res?.name) state.map.name = res.name;     // nome “sanitizado” do servidor

    syncMapNameUI(state.map.name, state.map.width, state.map.height);
    setDirty(false);
    addChatLine('[OK] Mapa salvo: ' + state.map.name);

    await refreshMaps();
    updateCreateGoLabel();
  }catch(err){
    addChatLine('[ERRO] ' + err.message);
  }
}
mapSelect2?.addEventListener('change', () => {
  const idx = parseInt(mapSelect2.value || '-1', 10);
  if (idx >= 0 && idx < state.mapsList.length) {
    const name = state.mapsList[idx];
    mapNameEl.value = name;          // <<< atualiza o INPUT
    updateCreateGoLabel?.();         // opcional: troca "Criar" ↔ "Ir"
  }
});


function keyXY(x,y){ return `${x},${y}`; }

function paintTerrainLine(x0,y0,x1,y1){
  const T = state.terrain; if(!T) return;
  const val = `${T.tsId}#${T.centerId}`;
  lineTiles(x0,y0,x1,y1,(x,y)=>{
    if(x<0||y<0||x>=state.map.width||y>=state.map.height) return;
    paintAt(x,y,state.activeLayer, val);
    paintedThisDrag?.add(`${x},${y}`);
  });
}


function retileBulkAround(setKeys){
  const T = state.terrain; if(!T) return;
  const seen = new Set();
  for(const k of setKeys){
    const [x,y] = k.split(',').map(n=>parseInt(n,10));
    for(let dy=-1; dy<=1; dy++){
      for(let dx=-1; dx<=1; dx++){
        const xx=x+dx, yy=y+dy, kk=`${xx},${yy}`;
        if(seen.has(kk)) continue; seen.add(kk);
        if(xx<0||yy<0||xx>=state.map.width||yy>=state.map.height) continue;
        if (filledTerrain(xx,yy,T)) retileAt(xx,yy,T);   // ⬅️ aqui estava chamando isTerrainVal(...)
      }
    }
  }
}


function syncMapsToPanel(){
  const sel = document.getElementById('mapSelect2');
  if(!sel) return;

  sel.innerHTML = '';
  state.mapsList.forEach((m,i)=>{
    const o = document.createElement('option');
    o.value = i;
    o.textContent = m;
    sel.appendChild(o);
  });

  // tenta marcar o selecionado baseado no input ou mapa atual:
  const current = (mapNameEl.value || state.map?.name || '').trim();
  const idxCur = state.mapsList.indexOf(current);
  if (idxCur >= 0) sel.value = String(idxCur);
}



// ===== sprite/anim 4x4 =====
const SPR = {
  COL: { IDLE1: 0, STEP_R: 1, IDLE2: 2, STEP_L: 3 },
  ROW: { down: 0, left: 1, right: 2, up: 3 },
  W: null, H: null
};
const ANIM_SPEED = 120; // ms por fase

function rowFromDir(dir){ if(typeof dir==='number') return dir; return SPR.ROW[dir] ?? 0; }
function pickWalkColumn(isMoving, animMs){
  if(!isMoving) return SPR.COL.IDLE1;
  const phase = Math.floor(animMs / ANIM_SPEED) % 4;
  return [SPR.COL.STEP_R, SPR.COL.IDLE1, SPR.COL.STEP_L, SPR.COL.IDLE1][phase];
}
function updateAnimState(entity, vx, vy, dtMs){
  const sp = Math.hypot(vx,vy);
  const moving = sp > 0.1;
  entity.moving = moving;
  entity.animTime = (entity.animTime||0) + (moving ? dtMs*1000 : -entity.animTime);
  if(moving){
    if(Math.abs(vx)>Math.abs(vy)) entity.dir = vx>0 ? 'right' : 'left';
    else entity.dir = vy>0 ? 'down' : 'up';
  }
}

// ===== chat/ws =====
function status(t){ statusDiv.textContent = 'Status: '+t; }
function send(obj){ if(state.ws && state.ws.readyState===1) state.ws.send(JSON.stringify(obj)); }
function connect(){
  const ws = new WebSocket(WS_URL); state.ws = ws; status('Conectando...');
  ws.onopen = ()=>{ status('Conectado'); ws.send(JSON.stringify({type:'auth', name: nameInput.value||'Jogador'})); };
  ws.onmessage = (ev)=>{
    const msg = JSON.parse(ev.data);
    switch(msg.type){
      case 'init': state.me=msg.id; state.map=msg.map; state.players=new Map(msg.players.map(p=>[p.id,p])); state.npcs=msg.npcs||[]; break;
      case 'player_joined':
      case 'player_updated': state.players.set(msg.player.id, msg.player); break;
      case 'player_left': state.players.delete(msg.id); break;
      case 'player_pos': { const p=state.players.get(msg.id); if(p){ p.x=msg.x;p.y=msg.y;p.dir=msg.dir;p.anim=msg.anim; } } break;
      case 'paint': {
        const idx = msg.y*state.map.width+msg.x;
        const prev = state.map.layers[msg.layer][idx];   // <-- pega antes
        const next = msg.tileId;
        pushUndo({type:'tiles', layer: msg.layer, changes:[{i:idx, prev, next}]});
        state.map.layers[msg.layer][idx] = next;
        state.dirty = true;
      } break;

      case 'paint_collision': {
        const idx = msg.y*state.map.width+msg.x;
        const prev = state.map.collisions[idx] || 0;     // <-- pega antes
        const next = msg.value ? 1 : 0;
        pushUndo({type:'coll', changes:[{i:idx, prev, next}]});
        state.map.collisions[idx] = next;
        state.dirty = true;
      } break;
      case 'map_replaced': state.map=msg.map; break;
      case 'chat': addChatLine(`${msg.name}: ${msg.text}`); for(const p of state.players.values()){ if(p.id===msg.id){ p.bubble={text:msg.text.slice(0,90), until:performance.now()+2500}; }} break;
      case 'npc_added': state.npcs.push(msg.npc); break;
      case 'npc_updated': { const i=state.npcs.findIndex(n=>n.id===msg.npc.id); if(i>=0) state.npcs[i]=msg.npc; } break;
      case 'npc_removed': state.npcs=state.npcs.filter(n=>n.id!==msg.id); break;
    }
  };
  ws.onclose = ()=>{ status('WS fechado. Reconectando...'); setTimeout(connect, 1000); };
}
connect();

chatForm.onsubmit=(e)=>{ e.preventDefault(); const t=chatInput.value.trim(); if(t) send({type:'chat', text:t}); chatInput.value=''; };
function addChatLine(t){ const p=document.createElement('div'); p.textContent=t; chatLog.appendChild(p); chatLog.scrollTop=chatLog.scrollHeight; }

// ===== input/câmera =====
const camera={x:0,y:0};
canvas.addEventListener('wheel', (e)=>{ e.preventDefault(); const d=Math.sign(e.deltaY); state.zoom=Math.min(4,Math.max(0.75,state.zoom-d*0.25)); });
canvas.addEventListener('mousemove', (e)=>{
  const r=canvas.getBoundingClientRect();
  const mx=(e.clientX-r.left), my=(e.clientY-r.top);
  const worldX=Math.floor((mx/state.zoom + camera.x)/TILE);
  const worldY=Math.floor((my/state.zoom + camera.y)/TILE);
  state.hover={x:worldX,y:worldY};
  cursorInfo.textContent = `x:${worldX} y:${worldY}`;

  // arrastando com botão ESQUERDO
  if((e.buttons & 1) && state.mode==='paint'){
    if(state.terrainAuto && state.terrain && lastPaintTile){
      if(worldX!==lastPaintTile.x || worldY!==lastPaintTile.y){
        paintTerrainLine(lastPaintTile.x,lastPaintTile.y, worldX,worldY);
        lastPaintTile = {x:worldX, y:worldY};
      }
    } else if(state.paintSource?.ids){
      stampAt(worldX,worldY);
    } else if(state.paintSource){
      brushAt(worldX,worldY);
    }
  }

  // arrastando com botão DIREITO
  if((e.buttons & 2) && state.mode==='paint'){
    if(state.terrainAuto && state.terrain){
      eraseTerrainAt(worldX, worldY);
    } else {
      paintAt(worldX,worldY,state.activeLayer,0);
    }
  }

  if((e.buttons & 1) && state.mode==='coll'){ paintCollision(worldX,worldY,1); }
  if((e.buttons & 2) && state.mode==='coll'){ paintCollision(worldX,worldY,0); }
});

canvas.addEventListener('contextmenu', e=>e.preventDefault());
window.addEventListener('keydown', e=>{
  state.keys[e.key.toLowerCase()]=true;
  if(e.key==='p')state.mode='paint';
  if(e.key==='m')state.mode='move';
  if(e.key==='c')state.mode='coll';
   // CHAT toggle com Enter
  if(e.key === 'Enter' && !e.shiftKey){
      e.preventDefault();
      if(!state.chatActive){
        setChat(true);
      }else{
        const t = chatInput.value.trim();
        if(t){ send({type:'chat', text:t}); chatInput.value=''; }
        setChat(false);
      }
      return;
    }
  // ESC fecha chat sem enviar
  if(e.key === 'Escape' && state.chatActive){
    e.preventDefault(); setChat(false); return;
 }
  if(state.editMode && e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='z'){ e.preventDefault(); doUndo(); }
  if(state.editMode && e.ctrlKey && e.altKey && e.key.toLowerCase()==='z'){ e.preventDefault(); doRedo(); }
  if(e.ctrlKey && e.key.toLowerCase()==='s'){ e.preventDefault(); saveIfEditable(); }
  if(e.key.toLowerCase()==='e'){ setEditMode(!state.editMode); editorPanel.style.display = state.editMode ? 'block':'none'; }
  if(e.shiftKey && e.key.toLowerCase()==='c'){ state.showCollisions=!state.showCollisions; }
  if(e.key.toLowerCase()==='i'){ state.mode='pipette'; }
  if (!state.chatActive && e.key.toLowerCase() === 'b') {
    state.mode = 'fill';
  }
// T sozinho = capturar seleção 3×4 e ligar
if (e.key.toLowerCase()==='t' && !e.ctrlKey && !e.altKey && !e.metaKey) {
  e.preventDefault();
  captureCliffFromSelection();
}




});
window.addEventListener('keyup', e=> state.keys[e.key.toLowerCase()]=false);

function paintAt(x,y,layer,tileVal){
  if(!state.editMode) return;
  if(!state.map) return;
  if(x<0||y<0||x>=state.map.width||y>=state.map.height) return;
  send({type:'paint',layer,x,y,tileId:tileVal});
  markDirty();
}
function paintCollision(x,y,val){
  if(!state.editMode) return;
  if(!state.map) return;
  if(x<0||y<0||x>=state.map.width||y>=state.map.height) return;
  const idx = y*state.map.width + x;
  state.map.collisions[idx] = val ? 1 : 0;
  send({ type:'paint_collision', x, y, value: val?1:0 });
  markDirty();
}

function stampAt(mapX,mapY){
  const sel=state.paintSource; if(!sel?.ids)return;
  for(let ry=0;ry<sel.ids.length;ry++){
    for(let rx=0;rx<sel.ids[0].length;rx++){
      const id=sel.ids[ry][rx];
      paintAt(mapX+rx,mapY+ry,state.activeLayer, `${sel.tsId}#${id}`);
    }
  }
}
function brushAt(x,y){
  if(state.paintSource){ paintAt(x,y,state.activeLayer, `${state.paintSource.tsId}#${state.paintSource.tileId}`); }
}
// --- helpers de valor do tile ---
function parseVal(v){
  if(typeof v !== 'string') return null;
  const i = v.indexOf('#'); if(i<0) return null;
  return { tsId: v.slice(0,i), id: parseInt(v.slice(i+1),10) || 0 };
}
function valueAt(x,y, layer){
  const m=state.map; if(!m) return 0;
  if(x<0||y<0||x>=m.width||y>=m.height) return 0;
  return m.layers[layer || state.activeLayer][y*m.width+x];
}
// Substitui captureTerrainFromSelection()
function captureCliffFromSelection(){
  const sel = state.paintSource;
  if (!sel?.ids) { addChatLine('[AutoTerreno] Selecione 3×3 (+1 ou +2 linhas de parede) e aperte T.'); return; }

  const H = sel.ids.length;
  const W = sel.ids[0].length;
  if (W!==3 || (H!==3 && H!==4 && H!==5)) {
    addChatLine('[AutoTerreno] Precisa ser 3 colunas × 3/4/5 linhas.');
    return;
  }

  // topo 3×3 (ordem linha-a-linha)
  const top9 = [];
  for (let r=0;r<3;r++) for (let c=0;c<3;c++) top9.push(sel.ids[r][c]);

  // saias (opcionais)
  const skirtH = Math.max(0, H-3);  // 0,1,2
  const wallRow1 = skirtH>=1 ? [sel.ids[3][0], sel.ids[3][1], sel.ids[3][2]] : null;
  const wallRow2 = skirtH>=2 ? [sel.ids[4][0], sel.ids[4][1], sel.ids[4][2]] : null;

  state.terrain = {
    kind: 'cliff3x3',
    tsId: sel.tsId,
    top9,                  // [NW,N,NE,W,C,E,SW,S,SE]  (índices 0..8)
    centerId: top9[4],     // sentinela gravada no mapa
    skirtH,
    wallRow1,              // [L,C,R] (1ª linha de parede)
    wallRow2,              // [L,C,R] (2ª linha de parede)
    isMine(v){ const p = parseVal(v); return p && p.tsId===String(this.tsId) && p.id===this.centerId; }
  };

  state.terrainAuto = true;
  btnTerrain?.classList.toggle('active', true);
  addChatLine(`[AutoTerreno] Cliff 3×3 configurado (saia ${skirtH}t).`);
}

function tileIdToPx(ts, id){
  const zero = (parseInt(id,10)||1) - 1;
  return { sx: (zero % ts.cols) * TILE, sy: Math.floor(zero / ts.cols) * TILE };
}


function sameTerrain(x,y,T){ return isTerrainVal(valueAt(x,y), T); }

function isTerrainVal(v, terrain){
  return terrain?.isMine?.(v) || false;
}


// --- calcula máscara NESW (1,2,4,8) olhando vizinhos que pertencem ao mesmo terreno ---

const IDX3x4 = { C: 4, ISO: 0 };

function indexForMask3x4(mask){
  const N=!!(mask&1), E=!!(mask&2), S=!!(mask&4), W=!!(mask&8);
  const cnt = (N?1:0)+(E?1:0)+(S?1:0)+(W?1:0);

  if (cnt===0) return IDX3x4.SOLO;                  // ilhota
  if (cnt>=3)  return IDX3x4.C;                     // 3 ou 4 lados → centro
  if (N&&E) return IDX3x4.NE;
  if (N&&W) return IDX3x4.NW;
  if (S&&E) return IDX3x4.SE;
  if (S&&W) return IDX3x4.SW;
  if (N) return IDX3x4.N;
  if (S) return IDX3x4.S;
  if (E) return IDX3x4.E;
  if (W) return IDX3x4.W;
  return IDX3x4.C;
}
function retileAt(x, y, T){
  if(!T || !state.map) return;
  // grava sempre o “center” (sentinela); o visual é composto no draw
  const val = `${T.tsId}#${T.centerId}`;
  paintAt(x, y, state.activeLayer, val);
}


// --- pintar terreno no (x,y) e re-tilear vizinhos ---
function paintTerrainAt(x,y){
  const T = state.terrain; if(!T) return;
  retileAt(x,y,T);
  // ao arrastar você já está pintando vários; o desenho composto usa os vizinhos na hora
}

// --- apagar (voltar pra 0) e re-tilear vizinhos que ainda são terreno ---
function eraseTerrainAt(x,y){
  const T = state.terrain;
  paintAt(x,y, state.activeLayer, 0);
  // o redesenho composto dos vizinhos já reflete a remoção automaticamente
}
function canMoveTo(px,py){
  if(!state.map) return false; const gx=Math.floor(px/32), gy=Math.floor(py/32);
  if(gx<0||gy<0||gx>=state.map.width||gy>=state.map.height) return false;
  return !state.map.collisions[gy*state.map.width+gx];
}

let last=performance.now();
function update(ts){
  const dt=(ts-last)/1000; last=ts;
  const me=state.players.get(state.me);
  if(me){
    const speed=210; let dx=0,dy=0;
    if(!state.chatActive){
      if(state.keys['w']||state.keys['arrowup'])dy-=1;
      if(state.keys['s']||state.keys['arrowdown'])dy+=1;
      if(state.keys['a']||state.keys['arrowleft'])dx-=1;
      if(state.keys['d']||state.keys['arrowright'])dx+=1;
  }
    if(dx||dy){
      const len=Math.hypot(dx,dy)||1; dx/=len; dy/=len;
      const nx=me.x+dx*speed*dt, ny=me.y+dy*speed*dt;
      if(canMoveTo(nx,ny)){ me.x=nx; me.y=ny; }
    }
    updateAnimState(me, dx, dy, dt);
    send({type:'pos_update',x:me.x,y:me.y,dir:me.dir,anim:me.animTime||0});
    camera.x=Math.floor(me.x-canvas.width/state.zoom/2);
    camera.y=Math.floor(me.y-canvas.height/state.zoom/2);
    if(camera.x<0)camera.x=0; if(camera.y<0)camera.y=0;
  }
  draw(); requestAnimationFrame(update);
}
requestAnimationFrame(update);

// ===== sprites =====
const sprite = new Image(); sprite.src='/sprites/chars/sprite3.png';
sprite.onerror = ()=>{ sprite.src = '/sprites/chars/default.png'; };
const spriteCache={};

// ===== draw =====
function draw(){
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if(!state.map){
    ctx.save(); ctx.fillStyle='#8aa'; ctx.font='14px monospace';
    ctx.fillText('Conectando ao servidor / aguardando mapa...', 20, 30);
    ctx.restore();
    return;
  }
  const w=state.map.width,h=state.map.height;
  const viewW=Math.ceil(canvas.width/state.zoom/TILE)+2, viewH=Math.ceil(canvas.height/state.zoom/TILE)+2;
  const startX=Math.floor(camera.x/TILE), startY=Math.floor(camera.y/TILE);
  ctx.save(); ctx.scale(state.zoom,state.zoom);

  for(const l of [0,1]) drawLayer(l,startX,startY,viewW,viewH);
  for(const n of state.npcs){ drawCharacter(n.x,n.y,n.sprite,`${n.name||'NPC'} Lv${n.level||1}`); }
  for(const p of state.players.values()){ drawCharacter(p.x,p.y,sprite,p.name||''); if(p.bubble && performance.now()<p.bubble.until) drawBubble(p); }
  for(const l of [2,3]) drawLayer(l,startX,startY,viewW,viewH);

  // overlay de colisão sempre que relevante
  if(state.editMode && state.showCollisions) drawCollisionOverlay();
  
  if(state.mode!=='move'){
    const hx=state.hover.x*TILE - camera.x, hy=state.hover.y*TILE - camera.y;
    ctx.strokeStyle=state.mode==='coll'?'rgba(255,80,80,0.7)':'rgba(0,255,255,0.6)';
    ctx.strokeRect(hx,hy,TILE,TILE);
  }
  drawPaintPreview();
  ctx.restore();
  
}
function getTilesetById(id){
  // aceita número ou string; cai para o ativo / primeiro se ainda não carregou
  if (id == null) return state.activeTileset || state.tilesets[0];
  const t = state.tilesets.find(t => String(t.id) === String(id));
  return t || state.activeTileset || state.tilesets[0];
}
function filledTerrain(x,y,T){
  const v = valueAt(x,y, state.activeLayer);
  return T?.isMine?.(v) || false;
}

// Mapeia NESW -> índice do topo 3×3
// top9 = [NW,N,NE, W,C,E, SW,S,SE]
function pickTopIndex3x3(N,E,S,W){
  const cnt = (N?1:0)+(E?1:0)+(S?1:0)+(W?1:0);
  if (cnt>=3) return 4;
  if ((N&&S)||(E&&W)) return 4;
  if (N&&E) return 2;
  if (N&&W) return 0;
  if (S&&E) return 8;
  if (S&&W) return 6;
  if (N) return 1; if (S) return 7; if (E) return 5; if (W) return 3;
  return 4;
}

function drawTile(ts, tileId, x, y){
  const zero = (tileId-1);
  const sx = (zero % ts.cols) * 32;
  const sy = Math.floor(zero / ts.cols) * 32;
  ctx.drawImage(ts.img, sx,sy, 32,32, x*32 - camera.x, y*32 - camera.y, 32,32);
}

function drawCliff3x3Skirt(x, y, T){
  const ts = getTilesetById(T.tsId); if(!ts || !ts.img) return;

  const N = filledTerrain(x, y-1, T);
  const E = filledTerrain(x+1, y, T);
  const S = filledTerrain(x, y+1, T);
  const W = filledTerrain(x-1, y, T);

  // 1) topo 3×3
  const idx = pickTopIndex3x3(N,E,S,W);
  const tileIdTop = T.top9[idx];
  drawTile(ts, tileIdTop, x, y);

  // 2) saia (1–2) só se não há terreno abaixo e o tile abaixo está vazio
  if (!S && T.skirtH>0) {
    const belowVal = valueAt(x, y+1, state.activeLayer);
    if (!belowVal || belowVal===0) {
      const leftEdge  = !W;
      const rightEdge = !E;
      const pickRow = (row, L, C, R) => {
        if (!row) return C;
        const l=row[0]??C, c=row[1]??C, r=row[2]??C;
        return L ? l : (R ? r : c);
      };
      const cTop = tileIdTop; // fallback

      const t1 = pickRow(T.wallRow1, leftEdge,  T.wallRow1?.[1]||T.wallRow1?.[0]||cTop, rightEdge);
      drawTile(ts, t1, x, y+1);
      if (T.skirtH>=2) {
        const t2 = pickRow(T.wallRow2, leftEdge,  T.wallRow2?.[1]||T.wallRow2?.[0]||t1, rightEdge);
        drawTile(ts, t2, x, y+2);
      }
    }
  }
}

function drawLayer(layerIndex, startX, startY, viewW, viewH){
  const w = state.map.width, h = state.map.height;
  const A = state.map.layers[layerIndex];

  // posição do jogador (para atenuar overlay)
  const me  = state.players.get(state.me);
  const pgx = me ? Math.floor(me.x/32) : -999;
  const pgy = me ? Math.floor(me.y/32) : -999;
  for (let y=startY; y<startY+viewH; y++){
    for (let x=startX; x<startX+viewW; x++){
      if (x<0||y<0||x>=w||y>=h) continue;
      const idx = y*w + x;
      const val = A[idx];
      if (!val || val===0) continue;
      // (NOVO) cliff 3×3 com saia
      if (state.terrain?.kind === 'cliff3x3' && state.terrain.isMine(val)) {
        drawCliff3x3Skirt(x, y, state.terrain);
        continue; // não desenhar o 32×32 bruto
      }

      // ---- draw normal 32×32 com guarda ----
      let ts = state.activeTileset, tileId = 0;
      if (typeof val==='string' && val.includes('#')) {
        const [tsId,id] = val.split('#');
        ts      = getTilesetById(tsId);
        tileId  = parseInt(id,10) || 0;
      } else {
        tileId = parseInt(val,10) || 0;
      }
      if (!ts || !ts.img || tileId<=0) continue;

      const zero = tileId-1;
      const sx = (zero % ts.cols) * 32;
      const sy = Math.floor(zero / ts.cols) * 32;

      // transparência se overlay + player dentro
      let loweredAlpha = false;
      if ((layerIndex===2 || layerIndex===3) && x===pgx && y===pgy){
        ctx.save(); ctx.globalAlpha=0.45; loweredAlpha=true;
      }
      ctx.drawImage(ts.img, sx,sy, 32,32, x*32 - camera.x, y*32 - camera.y, 32,32);
      if (loweredAlpha) ctx.restore();
    }
  }
}

function drawPaintPreview(){
  if(state.mode!=='paint' || !state.editMode) return;
  const sel = state.paintSource; if(!sel) return;
  const ts = getTilesetById(sel.tsId); if(!ts || !ts.img?.width) return;

  const ids = sel.ids || [[sel.tileId]];
  const baseTileX = state.hover.x, baseTileY = state.hover.y;

  ctx.save();
  ctx.globalAlpha = 0.7;
  for(let ry=0; ry<ids.length; ry++){
    for(let rx=0; rx<ids[0].length; rx++){
      const id = parseInt(ids[ry][rx],10) || 0;
      if(id<=0) continue;
      const zero=id-1, sx=(zero%ts.cols)*TILE, sy=Math.floor(zero/ts.cols)*TILE;
      const dx = Math.floor((baseTileX+rx)*TILE - camera.x);
      const dy = Math.floor((baseTileY+ry)*TILE - camera.y);
      ctx.drawImage(ts.img, sx,sy,TILE,TILE, dx,dy, TILE,TILE);
    }
  }
  ctx.restore();
}


function drawCharacter(px,py,imgOrPath,label){
  let img=imgOrPath;
  if(typeof imgOrPath==='string'){
    img = spriteCache[imgOrPath]||(spriteCache[imgOrPath]=new Image(), spriteCache[imgOrPath].src=imgOrPath, spriteCache[imgOrPath]);
  }
  if(!img || !img.width) return;
  if(SPR.W==null || SPR.H==null){ SPR.W=(img.width/4)|0; SPR.H=(img.height/4)|0; }

  let entity = Array.from(state.players.values()).find(pl=>Math.abs(pl.x-px)<1 && Math.abs(pl.y-py)<1);
  if(!entity){ entity = state.npcs.find(n=>Math.abs(n.x-px)<1 && Math.abs(n.y-py)<1) || {dir:'down',animTime:0,moving:false}; }

  const row = rowFromDir(entity.dir);
  const col = pickWalkColumn(!!entity.moving, entity.animTime||0);

  const sx = col*SPR.W, sy = row*SPR.H;
  const dx = Math.floor(px - camera.x - SPR.W/2);
  const dy = Math.floor(py - camera.y - SPR.H + 16);

  try{ ctx.drawImage(img, sx, sy, SPR.W, SPR.H, dx, dy, SPR.W, SPR.H); }catch(e){}
  if(label){
    ctx.fillStyle="#000000aa"; ctx.font="12px monospace";
    const w=ctx.measureText(label).width+16;
    ctx.fillRect(dx-8,dy-16,w,14); ctx.fillStyle="white"; ctx.fillText(label,dx,dy-4);
  }
}
function drawBubble(p){
  const text=p.bubble.text; const maxWidth=180; ctx.font="12px monospace";
  const words=text.slice(0,42).split(' '); const lines=[]; let cur='';
  for(const w of words){ const t=cur?cur+' '+w:w; if(ctx.measureText(t).width>maxWidth){ lines.push(cur); cur=w; } else cur=t; }
  if(cur) lines.push(cur);
  const w=Math.max(...lines.map(l=>ctx.measureText(l).width))+16, h=lines.length*14+8;
  const px=Math.floor(p.x - camera.x - w/2), py=Math.floor(p.y - camera.y - 58 - h);
  ctx.fillStyle="rgba(0,0,0,0.45)"; ctx.fillRect(px,py,w,h); ctx.fillStyle="white"; for(let i=0;i<lines.length;i++){ ctx.fillText(lines[i],px+8,py+14*(i+1)-2); }
}

// ===== pipette do mapa =====
function pickFromMap(tx,ty){
  const m=state.map; if(!m) return 0;
  const order=[2,1,state.activeLayer,0];
  for(const li of order){
    const v=m.layers[li][ty*m.width+tx];
    if(v && v!==0) return v;
  }
  return 0;
}
canvas.addEventListener('click',(e)=>{
  if(state.mode!=='pipette') return;
  const {tx,ty}=worldToTileFromEvent(e);
  const v=pickFromMap(tx,ty);
  if(v){
    const [tsId,id]=String(v).includes('#')?String(v).split('#'):[state.activeTileset?.id||0,v];
    state.paintSource={tsId, tileId: parseInt(id,10), ids:[[parseInt(id,10)]]};
  }
});

// ===== helpers geometria =====
let shiftStart=null;
function worldToTileFromEvent(e){
  const r=canvas.getBoundingClientRect();
  const mx=(e.clientX-r.left), my=(e.clientY-r.top);
  const tx=Math.floor((mx/state.zoom + camera.x)/TILE);
  const ty=Math.floor((my/state.zoom + camera.y)/TILE);
  return {tx,ty};
}
function lineTiles(x0,y0,x1,y1, cb){
  const dx=Math.abs(x1-x0), dy=Math.abs(y1-y0);
  const sx = x0<x1?1:-1, sy = y0<y1?1:-1;
  let err=dx-dy, x=x0, y=y0;
  while(true){
    cb(x,y); if(x===x1 && y===y1) break;
    const e2=2*err; if(e2>-dy){err-=dy;x+=sx;} if(e2<dx){err+=dx;y+=sy;}
  }
}
canvas.addEventListener('mousedown', (e) => {
  // Linha com Shift (seu recurso atual continua valendo)
  if (e.shiftKey) {
    shiftStart = worldToTileFromEvent(e);
    return;
  }

  const { tx, ty } = worldToTileFromEvent(e);

  // Botão esquerdo
  if (e.button === 0) {
    if (!state.editMode || !state.map) return;

    if (state.mode === 'fill') {
      if (window.applyFillAt) window.applyFillAt(tx, ty);
      markDirty();
      return;
    }

    if (state.mode === 'paint') {
      if (state.terrainAuto && state.terrain) {
        // inicia “pincel de caminho”: 1 clique = 1 tile
        paintedThisDrag = new Set();
        lastPaintTile = { x: tx, y: ty };
        paintTerrainLine(tx, ty, tx, ty);
        return;
      }
      if (state.paintSource?.ids){ stampAt(tx,ty); return; }
      if (state.paintSource){ brushAt(tx,ty); return; }
      return;
    }

    if (state.mode === 'coll') { paintCollision(tx, ty, 1); return; }
  }

  // Botão direito (borracha)
  if (e.button === 2) {
    if (!state.editMode || !state.map) return;

    if (state.mode === 'paint') {
      if (state.terrainAuto && state.terrain) { eraseTerrainAt(tx,ty); return; }
      paintAt(tx, ty, state.activeLayer, 0);
      return;
    }
    if (state.mode === 'coll') { paintCollision(tx, ty, 0); return; }
  }
});

window.addEventListener('mouseup', (e)=>{
  // finaliza o “caminho” do AutoTerreno
  if(paintedThisDrag && paintedThisDrag.size){
    retileBulkAround(paintedThisDrag);  // aparar bordas/cantos
  }
  paintedThisDrag = null;
  lastPaintTile   = null;

  // mantém seu recurso de desenhar linha com Shift
  if(!shiftStart || !state.map) return;
  const {tx,ty}=worldToTileFromEvent(e);
  const m=state.map;
  lineTiles(shiftStart.tx, shiftStart.ty, tx, ty, (x,y)=>{
    if(x<0||y<0||x>=m.width||y>=m.height) return;
    const i=y*m.width+x;
    if(state.mode==='coll'){ m.collisions[i]=1; markDirty(); }
    else if(state.editMode){
      const ids=state.paintSource?.ids||[[state.paintSource?.tileId||0]];
      const tileId=ids[0][0];
      m.layers[state.activeLayer][i] = `${state.activeTileset?.id||0}#${tileId}`;
      markDirty();
    }
  });
  shiftStart=null;
});


// ===== overlay colisão =====
function drawCollisionOverlay(){
  if(!state.map) return;
  const m=state.map, size=TILE;
  ctx.save(); ctx.globalAlpha=0.35; ctx.fillStyle='#ff0044';
  for(let y=0;y<m.height;y++){
    for(let x=0;x<m.width;x++){
      if(m.collisions[y*m.width+x]===1){
        ctx.fillRect(x*size - camera.x, y*size - camera.y, size, size);
      }
    }
  }
  ctx.restore();
}

// ===== camadas =====
function buildLayerPanelEditor(){
  const host = document.getElementById('layerBoxEditor');
  if(!host) return;
  host.innerHTML = '';
  ['Ground','Objects','Overlay','Overlay2'].forEach((name,i)=>{
    const b=document.createElement('button');
    b.textContent=name; b.className='secondary';
    b.onclick=()=>{ state.activeLayer=i; };
    host.appendChild(b);
  });
}

function buildLayerPanelTop(){
  // painel antigo (canto superior esquerdo). Vamos apenas respeitar edição ON/OFF.
  layerBox.innerHTML='';
  const label=document.createElement('span'); label.textContent='Layer:'; label.style.marginRight='6px';
  layerBox.appendChild(label);
  ['Ground','Objects','Overlay','Overlay2'].forEach((name,i)=>{
    const b=document.createElement('button');
    b.textContent=name; b.className='secondary';
    b.onclick=()=>{ state.activeLayer=i; };
    layerBox.appendChild(b);
  });
  // visível só em edição:
  layerBox.style.display = state.editMode ? 'flex' : 'none';
}

// ===== paleta lateral =====
function setActiveTileset(id){
  state.activeTileset = state.tilesets.find(t=>t.id==id);
  // marca ativo nos botões do painel
  document.querySelectorAll('#panelTilesets .ts').forEach(btn=>{
    btn.classList.toggle('active', btn.textContent.includes(`Tileset ${id}`));
  });
  rebuildPalettePanel();
}

function rebuildPalette(){
  paletteDiv.innerHTML=''; if(!state.activeTileset) return;
  const {img,id:tsId}=state.activeTileset; const ui=document.createElement('div');
  const zoomRow=document.createElement('div'); zoomRow.className='toolRow'; zoomRow.innerHTML='<span>Zoom:</span>';
  const zoom=document.createElement('input'); zoom.type='range'; zoom.min='0.5'; zoom.max='3'; zoom.step='0.25'; zoom.value='1'; zoomRow.appendChild(zoom);
  const c=document.createElement('canvas'); const cc=c.getContext('2d'); cc.imageSmoothingEnabled=false;
  paletteDiv.appendChild(zoomRow); paletteDiv.appendChild(c);
  let z=1, sel=null, dragStart=null;
  function draw(){ c.width=Math.min(520,img.width*z); c.height=Math.min(900,img.height*z); cc.clearRect(0,0,c.width,c.height); cc.drawImage(img,0,0,img.width,img.height,0,0,img.width*z,img.height*z); cc.strokeStyle='rgba(255,255,255,0.1)'; for(let x=0;x<=img.width;x+=32){ cc.beginPath(); cc.moveTo(x*z,0); cc.lineTo(x*z,c.height); cc.stroke(); } for(let y=0;y<=img.height;y+=32){ cc.beginPath(); cc.moveTo(0,y*z); cc.lineTo(c.width,y*z); cc.stroke(); } if(sel){ cc.strokeStyle='rgba(0,255,180,0.9)'; cc.lineWidth=2; cc.strokeRect(sel.x*z,sel.y*z,sel.w*z,sel.h*z); } }
  const snap=(mx,my)=>({x:Math.floor(mx/z/32)*32, y:Math.floor(my/z/32)*32});
  c.addEventListener('mousedown',(e)=>{ const r=c.getBoundingClientRect(); dragStart=snap(e.clientX-r.left,e.clientY-r.top); sel={x:dragStart.x,y:dragStart.y,w:32,h:32}; draw(); });
  c.addEventListener('mousemove',(e)=>{ if(!dragStart) return; const r=c.getBoundingClientRect(); const cur=snap(e.clientX-r.left,e.clientY-r.top); sel={x: Math.min(dragStart.x,cur.x), y:Math.min(dragStart.y,cur.y), w:Math.abs(cur.x-dragStart.x)+32, h:Math.abs(cur.y-dragStart.y)+32}; draw(); });
  window.addEventListener('mouseup',()=>{ if(!dragStart||!sel){dragStart=null;return;} const cols=state.activeTileset.cols; const startCol=Math.floor(sel.x/32), startRow=Math.floor(sel.y/32); const wTiles=sel.w/32, hTiles=sel.h/32; const ids=[]; for(let ry=0;ry<hTiles;ry++){ const row=[]; for(let rx=0;rx<wTiles;rx++){ row.push(1+(startRow+ry)*cols+(startCol+rx)); } ids.push(row);} state.paintSource={tsId, tileId: ids[0][0], ids}; dragStart=null; });
  zoom.addEventListener('input',()=>{ z=parseFloat(zoom.value); draw(); });
  draw();
}

// ===== tilesets loader + chroma-key =====
function chromaKeyAuto(img, tol=28){
  const c = document.createElement('canvas'); c.width=img.width; c.height=img.height;
  const g = c.getContext('2d', { willReadFrequently:true }); g.drawImage(img,0,0);
  const d = g.getImageData(0,0,c.width,c.height);
  const samples = [];
  const step = Math.max(1, Math.floor(Math.min(c.width, c.height) / 40));
  for(let x=0;x<c.width;x+=step){
    let i1 = (0*c.width + x)*4, i2 = ((c.height-1)*c.width + x)*4;
    samples.push([d.data[i1],d.data[i1+1],d.data[i1+2]]);
    samples.push([d.data[i2],d.data[i2+1],d.data[i2+2]]);
  }
  for(let y=0;y<c.height;y+=step){
    let i1 = (y*c.width + 0)*4, i2 = (y*c.width + (c.width-1))*4;
    samples.push([d.data[i1],d.data[i1+1],d.data[i1+2]]);
    samples.push([d.data[i2],d.data[i2+1],d.data[i2+2]]);
  }
  const bucket = new Map();
  for(const [r,gc,b] of samples){
    const key = `${Math.round(r/8)}_${Math.round(gc/8)}_${Math.round(b/8)}`;
    bucket.set(key, (bucket.get(key)||0)+1);
  }
  let bestKey=null, bestCnt=-1;
  for(const [k,cnt] of bucket.entries()) if(cnt>bestCnt){ bestCnt=cnt; bestKey=k; }
  const [kr,kg,kb] = bestKey.split('_').map(v=>parseInt(v,10)*8);

  for(let i=0;i<d.data.length;i+=4){
    const r=d.data[i], g_=d.data[i+1], b=d.data[i+2];
    const dist = Math.abs(r-kr)+Math.abs(g_-kg)+Math.abs(b-kb);
    if(dist<=tol){ d.data[i+3]=0; }
  }
  g.putImageData(d,0,0);
  const out = new Image(); out.src = c.toDataURL();
  return out;
}

async function loadTilesets(){
  try{
    const res=await fetch(`${API_BASE}/tilesets`); const {tilesets}=await res.json();
    state.tilesets=[];
    for(const t of tilesets){
      const img=new Image(); img.crossOrigin='anonymous'; img.src=`${API_BASE}`+t.url; await img.decode().catch(()=>{});
      const keyed = chromaKeyAuto(img); await keyed.decode?.().catch(()=>{});
      const ts = {id:t.id,img:keyed,cols:Math.floor(img.width/32),rows:Math.floor(img.height/32)};
      state.tilesets.push(ts);
      const el=document.createElement('button'); el.className='ts'; el.textContent=`Tileset ${t.id}`; el.onclick=()=>setActiveTileset(t.id); tilesetsDiv.appendChild(el);
    }
    if(state.tilesets.length) setActiveTileset(state.tilesets[0].id);
    // buildLayerPanelTop();
    buildLayerPanelEditor();
    if (document.getElementById('panelTilesets')) buildTilesetsInPanel();
  }catch(e){
    console.warn('Falha ao carregar tilesets', e);
  }
}

// ===== paleta do painel (mesma lógica, outro container) =====
function buildTilesetsInPanel(){
  const wrap = document.getElementById('panelTilesets'); wrap.innerHTML='';
  for(const t of state.tilesets){
    const b = document.createElement('button'); b.className='ts'; b.textContent = `Tileset ${t.id}`;
    b.onclick = ()=>{ setActiveTileset(t.id); rebuildPalettePanel(); };
    wrap.appendChild(b);
  }
  rebuildPalettePanel();
}
function rebuildPalettePanel(){
  const holder = document.getElementById('panelPalette'); if(!holder) return;
  holder.innerHTML=''; if(!state.activeTileset) return;

  const {img,id:tsId}=state.activeTileset;
  const zoomRow=document.createElement('div'); zoomRow.className='toolRow'; zoomRow.innerHTML='<span>Zoom:</span>';
  const zoom=document.createElement('input'); zoom.type='range'; zoom.min='0.5'; zoom.max='3'; zoom.step='0.25'; zoom.value='1'; zoomRow.appendChild(zoom);

  const c=document.createElement('canvas'); const cc=c.getContext('2d'); cc.imageSmoothingEnabled=false;
  holder.appendChild(zoomRow); holder.appendChild(c);

  let z=1, sel=null, dragStart=null;
  function draw(){ c.width=Math.min(520,img.width*z); c.height=Math.min(900,img.height*z); cc.clearRect(0,0,c.width,c.height); cc.drawImage(img,0,0,img.width,img.height,0,0,img.width*z,img.height*z); cc.strokeStyle='rgba(255,255,255,0.1)'; for(let x=0;x<=img.width;x+=32){ cc.beginPath(); cc.moveTo(x*z,0); cc.lineTo(x*z,c.height); cc.stroke(); } for(let y=0;y<=img.height;y+=32){ cc.beginPath(); cc.moveTo(0,y*z); cc.lineTo(c.width,y*z); cc.stroke(); } if(sel){ cc.strokeStyle='rgba(0,255,180,0.9)'; cc.lineWidth=2; cc.strokeRect(sel.x*z,sel.y*z,sel.w*z,sel.h*z); } }
  const snap=(mx,my)=>({x:Math.floor(mx/z/32)*32, y:Math.floor(my/z/32)*32});
  c.addEventListener('mousedown',(e)=>{ const r=c.getBoundingClientRect(); dragStart=snap(e.clientX-r.left,e.clientY-r.top); sel={x:dragStart.x,y:dragStart.y,w:32,h:32}; draw(); });
  c.addEventListener('mousemove',(e)=>{ if(!dragStart) return; const r=c.getBoundingClientRect(); const cur=snap(e.clientX-r.left,e.clientY-r.top); sel={x: Math.min(dragStart.x,cur.x), y:Math.min(dragStart.y,cur.y), w:Math.abs(cur.x-dragStart.x)+32, h:Math.abs(cur.y-dragStart.y)+32}; draw(); });
  window.addEventListener('mouseup',()=>{ if(!dragStart||!sel){dragStart=null;return;} const cols=state.activeTileset.cols; const startCol=Math.floor(sel.x/32), startRow=Math.floor(sel.y/32); const wTiles=sel.w/32, hTiles=sel.h/32; const ids=[]; for(let ry=0;ry<hTiles;ry++){ const row=[]; for(let rx=0;rx<wTiles;rx++){ row.push(1+(startRow+ry)*cols+(startCol+rx)); } ids.push(row);} state.paintSource={tsId, tileId: ids[0][0], ids}; dragStart=null; });
  zoom.addEventListener('input',()=>{ z=parseFloat(zoom.value); draw(); });
  draw();
}

// ===== maps =====
async function saveMapByName(map){
  const name = (map?.name || '').trim();
  if(!name) throw new Error('Nome do mapa vazio');

  const r = await fetch(`${API_BASE}/maps/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify(map)
  });
  const j = await r.json().catch(()=>null);
  if(!r.ok) throw new Error(j?.error || `Falha ao salvar (${r.status})`);
  return j; // { ok:true, name }
}

async function refreshMaps(){
  try{
    const r = await fetch(`${API_BASE}/maps`);
    const { maps } = await r.json();
    state.mapsList = maps || [];
    syncMapsToPanel();          // popula o <select id="mapSelect2">
  }catch(e){
    console.warn('Falha /maps', e);
  }
}
// ===== iniciar =====
nameInput.addEventListener('change', ()=> send({type:'set_name', name: nameInput.value}));

loadTilesets(); refreshMaps();

// ===== flood fill local =====
if(!window.applyFillAt){
  window.applyFillAt = function(tx, ty){
    const map = state.map; if(!map) return;
    const w=map.width, h=map.height, layer=map.layers[state.activeLayer];
    const ids = state.paintSource?.ids || [[state.paintSource?.tileId||0]];
    const next = `${state.activeTileset?.id||0}#${ids[0][0]}`;
    const target = layer[ty*w+tx];           // valor ORIGINAL da região
    if(target === next) return;              // já está com esse tile
    const q=[[tx,ty]]; const seen=new Set([ty*w+tx]);
    const changed = [];
    while(q.length){
      const [x,y]=q.pop();
      const i=y*w+x;
      if(layer[i] !== target) continue;      // só pinta quem bate com a origem
      const prev = layer[i];                 // pega ANTES de sobrescrever
      layer[i] = next;                       // aplica
      changed.push({i, prev, next});         // empilha no undo
      if(x>0){ const k=y*w+(x-1); if(!seen.has(k)){ seen.add(k); q.push([x-1,y]); } }
      if(x<w-1){ const k=y*w+(x+1); if(!seen.has(k)){ seen.add(k); q.push([x+1,y]); } }
      if(y>0){ const k=(y-1)*w+x; if(!seen.has(k)){ seen.add(k); q.push([x,y-1]); } }
      if(y<h-1){ const k=(y+1)*w+x; if(!seen.has(k)){ seen.add(k); q.push([x,y+1]); } }
    }
    if(changed.length) pushUndo({type:'tiles', layer: state.activeLayer, changes: changed});
    markDirty();
  };
}

