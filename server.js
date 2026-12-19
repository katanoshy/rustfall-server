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
      isHost: p.id === room.hostId
    }))
  };
}

wss.on("connection", (ws) => {
  const clientId = "p_" + Math.random().toString(36).slice(2, 9);
  clients.set(clientId, { id: clientId, name: "Survivant", roomId: null, ws });

  ws.send(JSON.stringify({ type: "welcome", id: clientId, rooms: getPublicRooms() }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const client = clients.get(clientId);
    if (!client) return;

    if (msg.type === "set_name" && typeof msg.name === "string") {
      client.name = msg.name.trim().slice(0, 18) || "Survivant";
      if (client.roomId && rooms.has(client.roomId)) {
        const room = rooms.get(client.roomId);
        const p = room.players.get(clientId);
        if (p) p.name = client.name;
        broadcastRoom(room, { type: "room_update", room: serializeRoom(room) });
      }
    }

    if (msg.type === "list_servers") {
      ws.send(JSON.stringify({ type: "server_list", rooms: getPublicRooms() }));
    }

    if (msg.type === "create_room") {
      removeFromRoom(clientId);
      const roomId = "r_" + Math.random().toString(36).slice(2, 7);
      const room = {
        id: roomId,
        name: String(msg.name || "Salon Rustfall").slice(0, 28),
        map: String(msg.map || "Ruelles Mortes"),
        difficulty: String(msg.difficulty || "Normal"),
        maxPlayers: Math.min(4, Math.max(2, Number(msg.maxPlayers) || 4)),
        wave: 1,
        state: "lobby",
        hostId: clientId,
        players: new Map()
      };
      room.players.set(clientId, {
        id: clientId,
        name: client.name,
        ready: true,
        points: 500,
        ws
      });
      rooms.set(roomId, room);
      client.roomId = roomId;

      ws.send(JSON.stringify({ type: "room_joined", room: serializeRoom(room) }));
      broadcastLobbyList();
    }

    if (msg.type === "join_room") {
      const room = rooms.get(msg.roomId);
      if (!room || room.players.size >= room.maxPlayers) {
        ws.send(JSON.stringify({ type: "error", message: "Salon plein ou introuvable." }));
        return;
      }
      removeFromRoom(clientId);
      room.players.set(clientId, {
        id: clientId,
        name: client.name,
        ready: false,
        points: 500,
        ws
      });
      client.roomId = room.id;

      ws.send(JSON.stringify({ type: "room_joined", room: serializeRoom(room) }));
      broadcastRoom(room, { type: "room_update", room: serializeRoom(room) });
      broadcastLobbyList();
    }

    if (msg.type === "leave_room") {
      removeFromRoom(clientId);
      ws.send(JSON.stringify({ type: "room_left" }));
    }

    if (msg.type === "toggle_ready") {
      const room = rooms.get(client.roomId);
      if (!room) return;
      const p = room.players.get(clientId);
      if (p) p.ready = !p.ready;
      broadcastRoom(room, { type: "room_update", room: serializeRoom(room) });
    }

    if (msg.type === "update_settings") {
      const room = rooms.get(client.roomId);
      if (!room || room.hostId !== clientId) return;
      if (msg.name) room.name = String(msg.name).slice(0, 28);
      if (msg.map) room.map = String(msg.map);
      if (msg.difficulty) room.difficulty = String(msg.difficulty);
      broadcastRoom(room, { type: "room_update", room: serializeRoom(room) });
      broadcastLobbyList();
    }

    if (msg.type === "start_game") {
      const room = rooms.get(client.roomId);
      if (!room || room.hostId !== clientId) return;
      room.state = "ingame";
      broadcastRoom(room, { type: "game_started", room: serializeRoom(room) });
      broadcastLobbyList();
    }

    if (
      msg.type === "player_state" ||
      msg.type === "shoot" ||
      msg.type === "wave_sync" ||
      msg.type === "points_sync"
    ) {
      const room = rooms.get(client.roomId);
      if (!room) return;
      if (msg.type === "wave_sync" && typeof msg.wave === "number") {
        room.wave = msg.wave;
      }
      broadcastRoom(room, { ...msg, senderId: clientId }, clientId);
    }
  });

  ws.on("close", () => {
    removeFromRoom(clientId);
    clients.delete(clientId);
  });
});

server.listen(PORT, () => {
  console.log(`Rustfall WebSocket server listening on port ${PORT}`);
});
