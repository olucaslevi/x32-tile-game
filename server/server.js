
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({limit: '25mb'}));

const tilesetsDir = path.join(__dirname, 'tilesets');
const mapsDir = path.join(__dirname, 'maps');
fs.mkdirSync(tilesetsDir, { recursive: true });
fs.mkdirSync(mapsDir, { recursive: true });
// Helpers para Maps
function sanitizeName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, ''); // tira hifens no começo/fim
}
function mapFileOf(name) {
  const safe = sanitizeName(name);
  return path.join(mapsDir, `${safe}.json`);
}
function ensureCollisionsShape(map) {
  const total = (map.width|0) * (map.height|0);
  if (!Array.isArray(map.collisions) || map.collisions.length !== total) {
    map.collisions = new Array(total).fill(0);
  }
}

app.use('/tilesets/files', express.static(tilesetsDir));

app.get('/tilesets', (req, res) => {
  try {
    const files = fs.readdirSync(tilesetsDir).filter(f=>f.toLowerCase().endsWith('.png')).sort((a,b)=>{
      const na = parseInt(a,10), nb = parseInt(b,10);
      if(!isNaN(na)&&!isNaN(nb)) return na-nb;
      return a.localeCompare(b);
    }).map(name=>({ id: path.parse(name).name, url: `/tilesets/files/${name}`}));
    res.json({ tilesets: files });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/maps', (req, res) => {
  const { name, width, height, layers, collisions, meta } = req.body || {};
  if (!name || !width || !height || !layers) {
    return res.status(400).json({ error: 'Missing fields' });
  }
  const fp = mapFileOf(name);
  if (fs.existsSync(fp)) return res.status(409).json({ error: 'Map with this name already exists' });

  const data = {
    name: sanitizeName(name),
    width: width|0,
    height: height|0,
    layers,
    collisions: Array.isArray(collisions) ? collisions : new Array((width|0)*(height|0)).fill(0),
    meta: meta || {},
    savedAt: new Date().toISOString()
  };
  ensureCollisionsShape(data);
  fs.writeFileSync(fp, JSON.stringify(data, null, 2));
  res.json({ ok: true, name: data.name });
});
// ATUALIZA/CRIA por nome (upsert) — use no cliente para "Salvar"
app.put('/maps/:name', (req, res) => {
  try {
    const paramName = sanitizeName(req.params.name);
    const body = req.body || {};
    const name = sanitizeName(body.name || paramName);
    if (!name) return res.status(400).json({ error: 'Name required' });

    const fp = mapFileOf(name);
    const data = {
      ...body,
      name,
      savedAt: new Date().toISOString()
    };
    ensureCollisionsShape(data);
    fs.writeFileSync(fp, JSON.stringify(data, null, 2));
    res.json({ ok: true, name });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.get('/maps', (req, res) => {
  try {
    const files = fs.readdirSync(mapsDir)
      .filter(f => f.endsWith('.json'))
      .map(f => path.basename(f, '.json'))
      .sort((a,b) => a.localeCompare(b));
    res.json({ maps: files });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
// LÊ mapa por nome
app.get('/maps/:name', (req, res) => {
  try {
    const fp = mapFileOf(req.params.name);
    if (!fs.existsSync(fp)) return res.status(404).json({ error: 'Map not found' });
    const raw = fs.readFileSync(fp, 'utf8');
    res.setHeader('Content-Type', 'application/json');
    res.send(raw);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


const httpServer = app.listen(PORT, ()=> console.log('HTTP listening on http://localhost:'+PORT) );
const wss = new WebSocketServer({ server: httpServer });

const rooms = new Map();
const TILE = 32;

function createEmptyMap(w=80,h=60){
  const make = ()=> new Array(w*h).fill(0);
  return { name:'untitled', width:w, height:h, layers:[make(),make(),make(),make()], collisions: new Array(w*h).fill(0), meta:{} };
}
function getRoom(id){
  if(!rooms.has(id)){
    rooms.set(id, { players: new Map(), map: createEmptyMap(), npcs: [] });
  }
  return rooms.get(id);
}
function broadcast(roomId, type, payload){
  const msg = JSON.stringify({ type, ...payload });
  for(const client of wss.clients){
    if(client.readyState===1 && client.roomId===roomId) client.send(msg);
  }
}

wss.on('connection', (ws)=>{
  ws.authed = false;
  ws.on('message', (raw)=>{
    let msg; try{ msg = JSON.parse(raw);}catch(e){ return; }

    if(!ws.authed){
      if(msg.type==='auth'){
        const { name, room } = msg;
        ws.authed = true;
        ws.roomId = (room || 'lobby').slice(0,24);
        ws.playerId = uuidv4();
        const rm = getRoom(ws.roomId);
        const p = { id: ws.playerId, name: (name||'Guest').slice(0,24), x: 5*TILE, y:5*TILE, dir:'down', anim:0, color:'#fff' };
        rm.players.set(ws.playerId, p);
        ws.send(JSON.stringify({ type:'init', id: ws.playerId, map: rm.map, players: Array.from(rm.players.values()), room: ws.roomId, npcs: rm.npcs }));
        broadcast(ws.roomId, 'player_joined', { player: p });
      }
      return;
    }

    const rm = getRoom(ws.roomId);
    const me = rm.players.get(ws.playerId);
    if(!me) return;

    switch(msg.type){
      case 'set_name':
        me.name = (msg.name||'Guest').slice(0,24);
        broadcast(ws.roomId, 'player_updated', { player: me });
        break;
      case 'move_to':
        if(Number.isInteger(msg.tx) && Number.isInteger(msg.ty)){
          me.target = { x: msg.tx*TILE+TILE/2, y: msg.ty*TILE+TILE/2 };
          broadcast(ws.roomId, 'player_target', { id: me.id, target: me.target });
        }
        break;
      case 'pos_update':
        if(typeof msg.x==='number' && typeof msg.y==='number'){ me.x=msg.x; me.y=msg.y; }
        if(msg.dir) me.dir = msg.dir;
        if(typeof msg.anim==='number') me.anim = msg.anim;
        broadcast(ws.roomId, 'player_pos', { id: me.id, x: me.x, y: me.y, dir: me.dir, anim: me.anim });
        break;
      case 'chat':
        if(typeof msg.text==='string'){
          const text = msg.text.slice(0,240);
          broadcast(ws.roomId, 'chat', { id: me.id, name: me.name, text, ts: Date.now() });
        }
        break;
      case 'paint':
        if(!rm.map) break;
        if(Number.isInteger(msg.layer) && Number.isInteger(msg.x) && Number.isInteger(msg.y)){
          const idx = msg.y*rm.map.width + msg.x;
          rm.map.layers[msg.layer][idx] = (msg.tileId ?? 0);
          broadcast(ws.roomId, 'paint', { layer: msg.layer, x: msg.x, y: msg.y, tileId: rm.map.layers[msg.layer][idx] });
        }
        break;
      case 'paint_collision':
        if(!rm.map) break;
        if(Number.isInteger(msg.x) && Number.isInteger(msg.y)){
          const idx = msg.y*rm.map.width + msg.x;
          rm.map.collisions[idx] = msg.value?1:0;
          broadcast(ws.roomId, 'paint_collision', { x: msg.x, y: msg.y, value: rm.map.collisions[idx] });
        }
        break;
      case 'replace_map':
        if(msg.map && Number.isInteger(msg.map.width) && Number.isInteger(msg.map.height) && Array.isArray(msg.map.layers)){
          rooms.get(ws.roomId).map = msg.map;
          const total = msg.map.width * msg.map.height;
          if(!Array.isArray(msg.map.collisions) || msg.map.collisions.length!==total) msg.map.collisions = new Array(total).fill(0);
          broadcast(ws.roomId, 'map_replaced', { map: msg.map });
        }
        break;
      case 'fill_layer':
        if(getRoom(ws.roomId).map && Number.isInteger(msg.layer)){
          const rm2 = getRoom(ws.roomId);
          rm2.map.layers[msg.layer] = new Array(rm2.map.width*rm2.map.height).fill(msg.tileId??0);
          broadcast(ws.roomId, 'map_replaced', { map: rm2.map });
        }
        break;
      case 'npc_add':
        if(!getRoom(ws.roomId).npcs) getRoom(ws.roomId).npcs = [];
        const npc = { id: uuidv4(), name: msg.name||'NPC', level: msg.level||1, behavior: msg.behavior||'pacifico', range: msg.range||3, x: msg.x||0, y: msg.y||0, sprite: msg.sprite||'', vx:0, vy:0 };
        getRoom(ws.roomId).npcs.push(npc);
        broadcast(ws.roomId, 'npc_added', { npc });
        break;
      case 'npc_update':
        if(!getRoom(ws.roomId).npcs) getRoom(ws.roomId).npcs = [];
        const i = getRoom(ws.roomId).npcs.findIndex(n=>n.id===msg.id);
        if(i>=0){ getRoom(ws.roomId).npcs[i] = { ...getRoom(ws.roomId).npcs[i], ...msg.patch }; broadcast(ws.roomId, 'npc_updated', { npc: getRoom(ws.roomId).npcs[i] }); }
        break;
      case 'npc_remove':
        if(!getRoom(ws.roomId).npcs) getRoom(ws.roomId).npcs = [];
        getRoom(ws.roomId).npcs = getRoom(ws.roomId).npcs.filter(n=>n.id!==msg.id);
        broadcast(ws.roomId, 'npc_removed', { id: msg.id });
        break;
    }
  });

  ws.on('close', ()=>{
    if(!ws.authed) return;
    const rm = getRoom(ws.roomId);
    rm.players.delete(ws.playerId);
    broadcast(ws.roomId, 'player_left', { id: ws.playerId });
  });
});

// --- Simple NPC wander loop ---
const STEP_DT = 0.2; // seconds per tick
const NPC_SPEED = 48; // px/s
setInterval(()=>{
  for(const [roomId, rm] of rooms){
    const map = rm.map || createEmptyMap();
    for(const n of rm.npcs || []){
      if(Math.random() < 0.05 || (!n.vx && !n.vy)){
        const dirs = [[1,0],[-1,0],[0,1],[0,-1],[0,0]];
        const d = dirs[Math.floor(Math.random()*dirs.length)];
        n.vx = d[0]; n.vy = d[1];
      }
      const nx = n.x + n.vx * NPC_SPEED * STEP_DT;
      const ny = n.y + n.vy * NPC_SPEED * STEP_DT;
      const gx = Math.floor(nx/32), gy = Math.floor(ny/32);
      const inside = gx>=0 && gy>=0 && gx<map.width && gy<map.height;
      const idx = inside ? (gy*map.width + gx) : -1;
      const blocked = (!inside) || (map.collisions[idx]===1);
      if(!blocked){ n.x = nx; n.y = ny; } else { n.vx = 0; n.vy = 0; }
      broadcast(roomId, 'npc_updated', { npc: n });
    }
  }
}, STEP_DT*1000);
