const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true, game: "Rustfall", rooms: rooms.size }));
});

const wss = new WebSocketServer({ server });
const rooms = new Map();
const clients = new Map();

function getPublicRooms() {
  return Array.from(rooms.values()).map((r) => ({
    id: r.id,
    name: r.name,
    map: r.map,
    difficulty: r.difficulty,
    maxPlayers: r.maxPlayers,
    wave: r.wave,
    state: r.state,
    playersCount: r.players.size
  }));
}

function broadcastLobbyList() {
  const payload = JSON.stringify({ type: "server_list", rooms: getPublicRooms() });
  for (const ws of wss.clients) {
    if (ws.readyState === 1) ws.send(payload);
  }
}

function broadcastRoom(room, message, excludeId = null) {
  const payload = JSON.stringify(message);
  for (const [id, p] of room.players.entries()) {
    if (id !== excludeId && p.ws.readyState === 1) {
      p.ws.send(payload);
    }
  }
}

function removeFromRoom(clientId) {
  const client = clients.get(clientId);
  if (!client || !client.roomId) return;
  const room = rooms.get(client.roomId);
  client.roomId = null;
  if (!room) return;

  room.players.delete(clientId);
  if (room.players.size === 0) {
    rooms.delete(room.id);
  } else {
    if (room.hostId === clientId) {
      room.hostId = room.players.keys().next().value;
    }
    broadcastRoom(room, {
      type: "room_update",
      room: serializeRoom(room)
    });
  }
  broadcastLobbyList();
}

function serializeRoom(room) {
  return {
    id: room.id,
    name: room.name,
    map: room.map,
    difficulty: room.difficulty,
    maxPlayers: room.maxPlayers,
    wave: room.wave,
    state: room.state,
    hostId: room.hostId,
    players: Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      ready: p.ready,
      points: p.points,
      isHost: p.
