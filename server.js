const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const { LIAR_CATEGORIES } = require('./data/liarWords');
const { startLiar, handleLiarAction, getLiarView } = require('./engines/liarEngine');
const { startSpyfall, handleSpyfallAction, getSpyfallView } = require('./engines/spyfallEngine');
const { startInsider, handleInsiderAction, getInsiderView } = require('./engines/insiderEngine');
const { WEREWOLF_ROLES, getRecommendedDeck, startWerewolf, handleWerewolfAction, getWerewolfView } = require('./engines/werewolfEngine');
const { startAvalon, handleAvalonAction, getAvalonView } = require('./engines/avalonEngine');

const PORT = Number(process.env.PORT) || 3002;
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOM_TTL_MS = 8 * 60 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

const rooms = new Map();

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let k = 0; k < 4; k++) c += chars[crypto.randomInt(chars.length)];
    if (!rooms.has(c)) return c;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
}

function uniqueName(room, raw, excludeId = null) {
  const base = String(raw || '').trim().slice(0, 14) || '플레이어';
  const used = new Set(room.players.filter((p) => p.id !== excludeId).map((p) => p.name));
  if (!used.has(base)) return base;
  for (let i = 2; i <= 20; i++) {
    const cand = `${base.slice(0, 11)} ${i}`;
    if (!used.has(cand)) return cand;
  }
  return `${base.slice(0, 10)}_${crypto.randomInt(99)}`;
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(urlObj.pathname);

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }

  if (pathname === '/' || pathname.startsWith('/room/')) {
    pathname = '/index.html';
  }

  const filePath = path.resolve(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(filePath).pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws' });

function sendJson(ws, data) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(data));
}

function buildGameView(room, playerId) {
  const g = room.game;
  if (!g) return null;
  if (g.type === 'liar') return getLiarView(g, playerId, room.players);
  if (g.type === 'spyfall') return getSpyfallView(g, playerId, room.players);
  if (g.type === 'insider') return getInsiderView(g, playerId, room.players);
  if (g.type === 'werewolf') return getWerewolfView(g, playerId, room.players);
  if (g.type === 'avalon') return getAvalonView(g, playerId, room.players);
  return null;
}

function buildRoomState(room, playerId) {
  return {
    type: 'state',
    roomCode: room.code,
    youId: playerId,
    selectedGame: room.selectedGame,
    liarCategories: Object.keys(LIAR_CATEGORIES),
    werewolfRoleMeta: WEREWOLF_ROLES,
    recommendedWerewolfDeck: getRecommendedDeck(Math.max(3, Math.min(10, room.players.length))),
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      connected: p.connected
    })),
    game: buildGameView(room, playerId)
  };
}

function broadcastRoom(room, extra = null) {
  room.updatedAt = Date.now();
  for (const c of room.clients) {
    sendJson(c.ws, buildRoomState(room, c.playerId));
    if (extra) sendJson(c.ws, extra);
  }
}

wss.on('connection', (ws) => {
  const client = { ws, roomCode: null, playerId: null };

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'ping') {
      sendJson(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'create_room') {
      const code = genRoomCode();
      const playerId = `p_${crypto.randomBytes(5).toString('hex')}`;
      const sessionToken = crypto.randomBytes(12).toString('hex');

      const room = {
        code,
        selectedGame: 'liar',
        players: [],
        game: null,
        clients: new Set(),
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      const host = {
        id: playerId,
        sessionToken,
        name: uniqueName(room, msg.name || '방장'),
        isHost: true,
        connected: true
      };
      room.players.push(host);
      rooms.set(code, room);

      client.roomCode = code;
      client.playerId = playerId;
      room.clients.add(client);

      sendJson(ws, { type: 'session', roomCode: code, playerId, sessionToken, name: host.name });
      broadcastRoom(room);
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.roomCode || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        return sendJson(ws, { type: 'error', code: 'ROOM_NOT_FOUND', message: '방을 찾을 수 없습니다. 방 코드를 확인해주세요.' });
      }

      let player = null;
      if (msg.sessionToken) {
        player = room.players.find((p) => p.sessionToken === msg.sessionToken) || null;
      }

      if (player) {
        player.connected = true;
      } else {
        if (room.game) {
          return sendJson(ws, { type: 'error', code: 'GAME_IN_PROGRESS', message: '현재 게임이 진행 중입니다. 이번 판이 끝나면 입장할 수 있어요!' });
        }
        if (room.players.length >= 16) {
          return sendJson(ws, { type: 'error', code: 'ROOM_FULL', message: '최대 16명까지 입장할 수 있습니다.' });
        }
        const playerId = `p_${crypto.randomBytes(5).toString('hex')}`;
        const sessionToken = crypto.randomBytes(12).toString('hex');
        player = {
          id: playerId,
          sessionToken,
          name: uniqueName(room, msg.name),
          isHost: false,
          connected: true
        };
        room.players.push(player);
      }

      client.roomCode = code;
      client.playerId = player.id;
      room.clients.add(client);

      sendJson(ws, { type: 'session', roomCode: code, playerId: player.id, sessionToken: player.sessionToken, name: player.name });
      broadcastRoom(room);
      return;
    }

    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    const me = room ? room.players.find((p) => p.id === client.playerId) : null;
    if (!room || !me) return;

    // Lobby controls (Host)
    if (msg.type === 'select_game' && me.isHost && !room.game) {
      const allowed = ['liar', 'spyfall', 'insider', 'werewolf', 'avalon'];
      if (allowed.includes(msg.gameType)) {
        room.selectedGame = msg.gameType;
        broadcastRoom(room);
      }
      return;
    }

    if (msg.type === 'kick_player' && me.isHost && !room.game) {
      const idx = room.players.findIndex((p) => p.id === msg.playerId && !p.isHost);
      if (idx !== -1) {
        const targetId = room.players[idx].id;
        room.players.splice(idx, 1);
        for (const c of room.clients) {
          if (c.playerId === targetId) {
            sendJson(c.ws, { type: 'kicked', message: '방장에 의해 대기실에서 제외되었습니다.' });
            c.roomCode = null;
            c.playerId = null;
            room.clients.delete(c);
          }
        }
        broadcastRoom(room);
      }
      return;
    }

    if (msg.type === 'start_game' && me.isHost) {
      const gameType = msg.gameType || room.selectedGame;
      const cfg = msg.config || {};
      let result;
      if (gameType === 'liar') result = startLiar(room.players, cfg);
      else if (gameType === 'spyfall') result = startSpyfall(room.players, cfg);
      else if (gameType === 'insider') result = startInsider(room.players, cfg);
      else if (gameType === 'werewolf') result = startWerewolf(room.players, cfg);
      else if (gameType === 'avalon') result = startAvalon(room.players, cfg);
      else return;

      if (result.error) {
        return sendJson(ws, { type: 'error', message: result.error });
      }
      room.selectedGame = gameType;
      room.game = result.game;
      broadcastRoom(room, { type: 'game_started', gameType });
      return;
    }

    if (msg.type === 'back_to_lobby' && me.isHost) {
      room.game = null;
      broadcastRoom(room);
      return;
    }

    // In-game action dispatcher
    if (msg.type === 'game_action' && room.game) {
      let res = {};
      if (room.game.type === 'liar') res = handleLiarAction(room.game, me, msg, room.players);
      else if (room.game.type === 'spyfall') res = handleSpyfallAction(room.game, me, msg, room.players);
      else if (room.game.type === 'insider') res = handleInsiderAction(room.game, me, msg, room.players);
      else if (room.game.type === 'werewolf') res = handleWerewolfAction(room.game, me, msg, room.players);
      else if (room.game.type === 'avalon') res = handleAvalonAction(room.game, me, msg, room.players);

      if (res.error) return sendJson(ws, { type: 'error', message: res.error });
      if (res.changed) broadcastRoom(room);
    }
  });

  ws.on('close', () => {
    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (!room) return;
    room.clients.delete(client);
    const p = room.players.find((pl) => pl.id === client.playerId);
    if (p) {
      p.connected = [...room.clients].some((c) => c.playerId === p.id);
    }
    broadcastRoom(room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.updatedAt > ROOM_TTL_MS && room.clients.size === 0) {
      rooms.delete(code);
    }
  }
}, 15 * 60 * 1000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`PartyBox Server listening on http://0.0.0.0:${PORT}`);
});
