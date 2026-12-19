/* =====================================================================
   RUSTFALL · serveur multijoueur (Node.js ≥ 18 + paquet « ws »)
   Déploiement : npm i ws && node server.js   (Render : PORT fourni automatiquement)
   Rôle : salons, liste des serveurs, prêt/lancement, relais des messages de jeu.
   La simulation (zombies, manches) tourne chez l'HÔTE du salon ; le serveur ne fait que relayer.
   ===================================================================== */
const http=require('http');
const {WebSocketServer}=require('ws');

const PORT=process.env.PORT||8080;
const MAPS=['ruelles','pendus','cimetiere','manoir'];
const DIFFS=['facile','normal','difficile','cauchemar'];
/* Messages relayés aux autres joueurs du salon (le champ « from » est ajouté par le serveur) */
const RELAY=new Set(['player_state','shoot','wave_sync','points_sync','zombies_sync','zombie_die','game_over','door_opened']);
/* Messages que seul l'hôte peut émettre */
const HOST_ONLY=new Set(['wave_sync','zombies_sync','zombie_die','game_over','player_damage']);

const clients=new Map();
const rooms=new Map();
let nextClient=1,nextRoom=1;

const clean=(s,max,def)=>{s=String(s==null?'':s).replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,max);return s||def;};
const send=(c,type,data={})=>{if(c&&c.ws.readyState===1)c.ws.send(JSON.stringify({type,...data}));};
const roomPlayers=r=>[...r.players].map(id=>clients.get(id)).filter(Boolean);
const roomInfo=r=>({id:r.id,name:r.name,map:r.map,difficulty:r.difficulty,maxPlayers:r.maxPlayers,hostId:r.hostId,state:r.state,wave:r.wave,players:r.players.size});
const broadcast=(r,type,data,exceptId)=>{for(const p of roomPlayers(r))if(p.id!==exceptId)send(p,type,data);};
const roomState=r=>broadcast(r,'room_state',{room:roomInfo(r),players:roomPlayers(r).map(p=>({id:p.id,name:p.name,ready:p.ready,host:p.id===r.hostId}))});
const settings=(s={},old={})=>({
  name:clean(s.name,28,old.name||'Salon RUSTFALL'),
  map:MAPS.includes(s.map)?s.map:(old.map||'ruelles'),
  difficulty:DIFFS.includes(s.difficulty)?s.difficulty:(old.difficulty||'normal'),
  maxPlayers:Math.max(2,Math.min(8,parseInt(s.maxPlayers,10)||old.maxPlayers||4))
});

function leaveRoom(c){
  const r=rooms.get(c.roomId);c.roomId=null;c.ready=false;if(!r)return;
  r.players.delete(c.id);
  if(!r.players.size){rooms.delete(r.id);return;}
  broadcast(r,'player_left',{id:c.id});
  if(r.hostId===c.id){r.hostId=[...r.players][0];const h=clients.get(r.hostId);if(h)h.ready=true;}
  roomState(r);
}

const server=http.createServer((req,res)=>{
  res.writeHead(200,{'content-type':'text/plain; charset=utf-8','access-control-allow-origin':'*'});
  res.end(`RUSTFALL server OK · ${rooms.size} salon(s) · ${clients.size} joueur(s)\n`);
});
const wss=new WebSocketServer({server,maxPayload:96*1024});

wss.on('connection',ws=>{
  const c={id:'p'+(nextClient++),ws,name:'Survivant',roomId:null,ready:false,alive:true};
  clients.set(c.id,c);ws.isAlive=true;
  ws.on('pong',()=>{ws.isAlive=true;});
  send(c,'welcome',{id:c.id});
  ws.on('message',raw=>{
    ws.isAlive=true;
    let m;try{m=JSON.parse(raw);}catch(e){return;}
    if(!m||typeof m.type!=='string')return;
    const r=rooms.get(c.roomId);
    switch(m.type){
      case'hello':c.name=clean(m.name,16,'Survivant');if(r)roomState(r);break;
      case'ping':send(c,'pong',{t:m.t});break;
      case'list_servers':send(c,'server_list',{servers:[...rooms.values()].map(roomInfo)});break;
      case'create_room':{
        leaveRoom(c);
        const s=settings(m.settings),room={id:'r'+(nextRoom++),...s,hostId:c.id,state:'lobby',wave:0,players:new Set([c.id])};
        rooms.set(room.id,room);c.roomId=room.id;c.ready=true;roomState(room);break;}
      case'update_room':
        if(r&&r.hostId===c.id&&r.state==='lobby'){Object.assign(r,settings(m.settings,r));roomState(r);}break;
      case'join_room':{
        const t=rooms.get(m.roomId);
        if(!t){send(c,'error',{code:'no_room',message:'Ce salon n\'existe plus.'});break;}
        if(c.roomId===t.id){roomState(t);if(t.state==='playing')send(c,'game_start',{room:roomInfo(t)});break;}
        if(t.players.size>=t.maxPlayers){send(c,'error',{code:'full',message:'Salon complet.'});break;}
        leaveRoom(c);t.players.add(c.id);c.roomId=t.id;c.ready=false;roomState(t);
        if(t.state==='playing')send(c,'game_start',{room:roomInfo(t)});
        break;}
      case'leave_room':leaveRoom(c);send(c,'left_room',{});break;
      case'set_ready':if(r){c.ready=!!m.ready||r.hostId===c.id;roomState(r);}break;
      case'start_game':
        if(r&&r.hostId===c.id&&r.state==='lobby'){
          r.state='playing';r.wave=0;broadcast(r,'game_start',{room:roomInfo(r)});roomState(r);
        }break;
      case'zombie_hit':
        /* Un invité touche un zombie : seul l'hôte (autorité) reçoit le coup */
        if(r&&r.state==='playing'&&r.hostId!==c.id)send(clients.get(r.hostId),'zombie_hit',{...m,from:c.id});break;
      case'player_damage':
        /* L'hôte inflige des dégâts à un joueur précis */
        if(r&&r.hostId===c.id&&r.players.has(m.target))send(clients.get(m.target),'player_damage',{...m,from:c.id});break;
      default:
        if(!r||!RELAY.has(m.type))break;
        if(HOST_ONLY.has(m.type)&&r.hostId!==c.id)break;
        if(m.type==='wave_sync')r.wave=m.wave|0;
        broadcast(r,m.type,{...m,from:c.id},c.id);
        if(m.type==='game_over'){r.state='lobby';r.wave=0;for(const p of roomPlayers(r))p.ready=p.id===r.hostId;roomState(r);}
    }
  });
  ws.on('close',()=>{leaveRoom(c);clients.delete(c.id);});
  ws.on('error',()=>{});
});

/* Détection des connexions mortes (mobile en veille, proxy coupé) */
setInterval(()=>{for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;try{ws.ping();}catch(e){}}},20000);

server.listen(PORT,()=>console.log('RUSTFALL server · port '+PORT));
