import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { Client as PgClient } from 'pg';
import { Chess } from 'chess.js';
import { calculateEloChanges, getRatingDivision, getRankedXpReward, DAILY_RANKED_XP_GAME_LIMIT } from '../shared/progression.js';
import {
  createHash, createHmac, randomBytes, randomUUID, timingSafeEqual, scrypt as scryptCallback
} from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCallback);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.use(express.json({ limit: '32kb' }));

const isProduction = process.env.NODE_ENV === 'production';
const configuredOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',').map(value => value.trim()).filter(Boolean);
if (isProduction && !configuredOrigins.length) {
  throw new Error('CLIENT_ORIGIN must contain the exact HTTPS web origin and Capacitor origins in production.');
}
const tokenSecret = process.env.TOKEN_SECRET || (isProduction ? '' : 'local-development-only-change-this-secret');
if (isProduction && tokenSecret.length < 32) {
  throw new Error('TOKEN_SECRET must be at least 32 characters in production.');
}
if (isProduction && !process.env.DATA_DIR && !process.env.DATABASE_URL) {
  throw new Error('Configure DATABASE_URL for PostgreSQL persistence or DATA_DIR for a persistent writable volume in production.');
}

const dataDirectory = resolve(process.env.DATA_DIR || './.data');
const storeFile = resolve(dataDirectory, 'chess-knockz-store.json');
const backupFile = `${storeFile}.bak`;
const DATABASE_LOCK_ID = '1129004626';
let databaseClient = null;
let storageMode = process.env.DATABASE_URL ? 'postgres-jsonb-single-instance' : 'persistent-json-single-instance';
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 90;
const RECONNECT_GRACE_MS = 90_000;
const WAITING_ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const CHAT_LIMIT = 6;
const CHAT_WINDOW_MS = 10_000;
const ROOM_ACTION_WINDOW_MS = 60_000;
const ROOM_ACTION_LIMIT = 10;
const MAX_ROOMS = 4_000;
const MATCH_HISTORY_LIMIT = 10_000;
const TIME_CONTROLS = {
  '1+0': { baseMs: 60_000, incrementMs: 0 },
  '3+2': { baseMs: 180_000, incrementMs: 2_000 },
  '5+0': { baseMs: 300_000, incrementMs: 0 },
  '10+0': { baseMs: 600_000, incrementMs: 0 },
  '15+10': { baseMs: 900_000, incrementMs: 10_000 }
};

const blankStore = () => ({ schemaVersion: 1, players: {}, devices: {}, rooms: {}, matches: [] });
let store = blankStore();
let saveQueue = Promise.resolve();
const rooms = new Map();
const matchmakingQueue = new Map();
const connectedPlayers = new Map();

function cleanName(value) {
  const name = String(value || 'Guest Player').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 24);
  return name || 'Guest Player';
}
function publicPlayer(player) {
  return {
    id: player.id, name: player.name, rating: player.rating,
    ratingDivision: getRatingDivision(player.rating).name,
    rankedXp: player.rankedXp || 0,
    wins: player.wins, losses: player.losses, draws: player.draws,
    games: player.games, createdAt: player.createdAt
  };
}
function createPlayer(name) {
  const id = randomUUID();
  const now = new Date().toISOString();
  const player = {
    id, name: cleanName(name), rating: 800,
    rankedXp: 0, rankedRewardDate: '', rankedRewardGames: 0,
    wins: 0, losses: 0, draws: 0, games: 0, createdAt: now, updatedAt: now
  };
  store.players[id] = player;
  return player;
}
function signToken(playerId, now = Date.now()) {
  const player = store.players[playerId];
  const payload = Buffer.from(JSON.stringify({ sub: playerId, ver: player?.authVersion || 0, exp: Math.floor(now / 1000) + TOKEN_TTL_SECONDS })).toString('base64url');
  const signature = createHmac('sha256', tokenSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return null;
  const expected = createHmac('sha256', tokenSecret).update(payload).digest();
  let received;
  try { received = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.sub || !Number.isInteger(data.exp) || data.exp <= Math.floor(Date.now() / 1000)) return null;
    const player = store.players[data.sub];
    return player && (data.ver || 0) === (player.authVersion || 0) ? data.sub : null;
  } catch { return null; }
}
function validStore(parsed) {
  return parsed?.schemaVersion === 1 && parsed.players && parsed.devices && parsed.rooms && Array.isArray(parsed.matches);
}
async function connectDatabase() {
  if (!process.env.DATABASE_URL || databaseClient) return;
  const client = new PgClient({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
    application_name: 'chess-knockz-multiplayer'
  });
  await client.connect();
  const lock = await client.query('SELECT pg_try_advisory_lock($1::bigint) AS locked', [DATABASE_LOCK_ID]);
  if (!lock.rows[0]?.locked) {
    await client.end();
    throw new Error('Another Chess Knockz multiplayer server already holds the database lock. Run exactly one server instance until the room/queue state is migrated to shared transactional services.');
  }
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS chess_knockz_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      state JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  } catch (error) {
    await client.query('SELECT pg_advisory_unlock($1::bigint)', [DATABASE_LOCK_ID]).catch(() => {});
    await client.end();
    throw new Error(`Could not initialize Chess Knockz PostgreSQL storage: ${error.message}`);
  }
  databaseClient = client;
  storageMode = 'postgres-jsonb-single-instance';
}

function saveStore() {
  const snapshot = JSON.stringify(store);
  // Keep writes ordered, but let a later write recover after an earlier storage error.
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    if (databaseClient) {
      await databaseClient.query(`INSERT INTO chess_knockz_state (id, state, updated_at)
        VALUES (1, $1::jsonb, NOW())
        ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()`, [snapshot]);
      return;
    }
    await mkdir(dataDirectory, { recursive: true });
    const temporary = `${storeFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await copyFile(storeFile, backupFile);
      await chmod(backupFile, 0o600);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await writeFile(temporary, snapshot, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await rename(temporary, storeFile);
    await chmod(storeFile, 0o600);
  });
  return saveQueue;
}
async function loadStore() {
  let parsed = null;
  let primaryError = null;
  if (process.env.DATABASE_URL) {
    await connectDatabase();
    const result = await databaseClient.query('SELECT state FROM chess_knockz_state WHERE id = 1');
    parsed = result.rows[0]?.state || null;
    if (parsed && !validStore(parsed)) throw new Error('PostgreSQL state row has an unsupported schema; do not overwrite it.');
  } else {
    await mkdir(dataDirectory, { recursive: true });
    try {
      parsed = JSON.parse(await readFile(storeFile, 'utf8'));
    if (!validStore(parsed)) throw new Error('Unsupported multiplayer store schema. Preserve the existing data file and migrate it before starting.');
  } catch (error) {
    primaryError = error;
    try {
      const recovered = JSON.parse(await readFile(backupFile, 'utf8'));
      if (!validStore(recovered)) throw new Error('The multiplayer backup has an unsupported schema.');
      parsed = recovered;
      const corruptFile = `${storeFile}.corrupt-${Date.now()}`;
      try { await rename(storeFile, corruptFile); } catch (renameError) { if (renameError.code !== 'ENOENT') throw renameError; }
      await copyFile(backupFile, storeFile);
      await chmod(storeFile, 0o600);
      console.error('Recovered multiplayer data from the last atomic backup. Inspect the preserved corrupt file before deleting it.');
    } catch (backupError) {
      if (primaryError.code !== 'ENOENT' || backupError.code !== 'ENOENT') {
        throw new Error(`Cannot load multiplayer data. Primary store: ${primaryError.message}; backup: ${backupError.message}`);
      }
      }
    }
  }
  if (parsed) store = parsed;
  else {
    store = blankStore();
    await saveStore();
  }

  // Add progression fields to existing v0.5.1 player records without discarding ratings or history.
  let migratedPlayers = false;
  for (const player of Object.values(store.players)) {
    if (!Number.isFinite(player.rating)) { player.rating = 800; migratedPlayers = true; }
    if (!Number.isFinite(player.rankedXp)) { player.rankedXp = 0; migratedPlayers = true; }
    if (typeof player.rankedRewardDate !== 'string') { player.rankedRewardDate = ''; migratedPlayers = true; }
    if (!Number.isInteger(player.rankedRewardGames)) { player.rankedRewardGames = 0; migratedPlayers = true; }
    if (!Number.isInteger(player.wins)) { player.wins = 0; migratedPlayers = true; }
    if (!Number.isInteger(player.losses)) { player.losses = 0; migratedPlayers = true; }
    if (!Number.isInteger(player.draws)) { player.draws = 0; migratedPlayers = true; }
    if (!Number.isInteger(player.games)) { player.games = 0; migratedPlayers = true; }
  }
  if (migratedPlayers) await saveStore();

function actionAllowed(room, playerId, max = ROOM_ACTION_LIMIT) {
  if (!room?.roomActionTimesByPlayer || !playerId) return true;
  const now = Date.now();
  const list = (room.roomActionTimesByPlayer[playerId] || []).filter(t => now - t < ROOM_ACTION_WINDOW_MS);
  if (list.length >= max) return false;
  list.push(now);
  room.roomActionTimesByPlayer[playerId] = list;
  return true;
}

function authHttp(request, response, next) {
  const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const playerId = verifyToken(token);
  if (!playerId) return response.status(401).json({ error: 'Your player session is missing or expired. Reconnect to create a new guest session.' });
  request.playerId = playerId;
  request.player = getPlayer(playerId);
  next();
}

app.use((request, response, next) => {
  const origin = request.headers.origin;
  if (origin && (isProduction ? !configuredOrigins.includes(origin) : configuredOrigins.length && !configuredOrigins.includes(origin))) {
    return response.status(403).json({ error: 'Origin is not allowed.' });
  }
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
  }
  response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  if (request.method === 'OPTIONS') return response.sendStatus(204);
  next();
});

app.get('/health', (_request, response) => response.json({
  ok: true, service: 'Chess Knockz multiplayer service', version: '0.5.0',
  storage: storageMode, activeRooms: [...rooms.values()].filter(room => !room.ended).length,
  queuedPlayers: matchmakingQueue.size, connectedPlayers: connectedPlayers.size
}));

const guestSessionAttempts = new Map();
let lastGuestLimitCleanup = 0;
app.post('/api/session/guest', async (request, response) => {
  const ip = request.ip || request.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const attempts = (guestSessionAttempts.get(ip) || []).filter(time => now - time < 60_000);
  if (attempts.length >= 12) return response.status(429).json({ error: 'Too many guest session attempts. Try again in one minute.' });
  attempts.push(now); guestSessionAttempts.set(ip, attempts);
  const deviceKey = String(request.body?.deviceKey || '');
  if (!/^[A-Za-z0-9_-]{24,128}$/.test(deviceKey)) return response.status(400).json({ error: 'A valid device session key is required.' });
  const digest = createHash('sha256').update(deviceKey).digest('hex');
  let playerId = store.devices[digest];
  let player = playerId ? getPlayer(playerId) : null;
  if (!player) {
    player = createPlayer(request.body?.name);
    playerId = player.id;
    store.devices[digest] = playerId;
  }
  const requestedName = cleanName(request.body?.name);
  if (requestedName !== player.name) {
    player.name = requestedName;
    player.updatedAt = new Date().toISOString();
  }
  await saveStore();
  response.json({ token: signToken(player.id), player: publicPlayer(player) });
});

const normalizeEmail = value => String(value || '').trim().toLowerCase();
async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(String(password), salt, 64);
  return { salt, hash: Buffer.from(derived).toString('hex') };
}
async function verifyPassword(password, player) {
  if (!player?.passwordSalt || !player?.passwordHash) return false;
  const derived = await scrypt(String(password), player.passwordSalt, 64);
  const expected = Buffer.from(player.passwordHash, 'hex');
  const actual = Buffer.from(derived);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
function authRateLimit(request, response) {
  const ip = request.ip || request.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const attempts = (authAttempts.get(ip) || []).filter(time => now - time < 10 * 60_000);
  if (attempts.length >= 20) { response.status(429).json({ error: 'Too many authentication attempts. Try again later.' }); return false; }
  attempts.push(now); authAttempts.set(ip, attempts); return true;
}
const authAttempts = new Map();
app.post('/api/auth/register', async (request, response) => {
  if (!authRateLimit(request, response)) return;
  const email = normalizeEmail(request.body?.email);
  const password = String(request.body?.password || '');
  const name = cleanName(request.body?.name);
  const country = String(request.body?.country || '').trim().slice(0, 56);
  const chessLevel = String(request.body?.chessLevel || 'Beginner').slice(0, 24);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response.status(400).json({ error: 'Enter a valid email address.' });
  if (password.length < 10 || password.length > 128) return response.status(400).json({ error: 'Password must be 10–128 characters.' });
  if (name.length < 2 || name.length > 24) return response.status(400).json({ error: 'Username must be 2–24 characters.' });
  if (Object.values(store.players).some(player => player.email === email)) return response.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
  const player = createPlayer(name);
  const credentials = await hashPassword(password);
  Object.assign(player, { email, passwordSalt: credentials.salt, passwordHash: credentials.hash, country, chessLevel, accountType: 'email', emailVerified: false });
  await saveStore();
  response.status(201).json({ token: signToken(player.id), player: publicPlayer(player), account: { email, country, chessLevel, emailVerified: false } });
});
app.post('/api/auth/login', async (request, response) => {
  if (!authRateLimit(request, response)) return;
  const email = normalizeEmail(request.body?.email);
  const player = Object.values(store.players).find(item => item.email === email);
  if (!player || !(await verifyPassword(request.body?.password || '', player))) return response.status(401).json({ error: 'Email or password is incorrect.' });
  response.json({ token: signToken(player.id), player: publicPlayer(player), account: { email: player.email, country: player.country || '', chessLevel: player.chessLevel || 'Beginner', emailVerified: Boolean(player.emailVerified) } });
});
app.post('/api/auth/logout', authHttp, async (request, response) => {
  request.player.authVersion = (request.player.authVersion || 0) + 1;
  request.player.updatedAt = new Date().toISOString();
  await saveStore();
  // This backend permits one active socket per player; close it immediately so
  // a logged-out token cannot continue sending match actions over an open socket.
  const activeSocketId = connectedPlayers.get(request.playerId);
  if (activeSocketId) io.sockets.sockets.get(activeSocketId)?.disconnect(true);
  response.json({ ok: true, sessionsRevoked: true });
});
app.get('/api/auth/account', authHttp, (request, response) => response.json({ account: { email: request.player.email || null, accountType: request.player.accountType || 'guest', country: request.player.country || '', chessLevel: request.player.chessLevel || 'Beginner', emailVerified: Boolean(request.player.emailVerified) } }));

app.get('/api/me', authHttp, (request, response) => response.json({ player: publicPlayer(request.player) }));
app.patch('/api/me', authHttp, async (request, response) => {
  const name = cleanName(request.body?.name);
  if (name.length < 2) return response.status(400).json({ error: 'Player name must contain at least two characters.' });
  request.player.name = name;
  request.player.updatedAt = new Date().toISOString();
  await saveStore();
  response.json({ player: publicPlayer(request.player) });
});
function getArenaStats() {
  return {
    onlinePlayers: connectedPlayers.size,
    queuedPlayers: matchmakingQueue.size,
    activeGames: [...rooms.values()].filter(room => !room.ended).length
  };
}

app.get('/api/stats', (_request, response) => {
  response.json(getArenaStats());
});

app.get('/api/leaderboard', (_request, response) => {
  const players = Object.values(store.players).sort((a, b) => b.rating - a.rating || b.wins - a.wins).slice(0, 50).map((player, index) => ({ rank: index + 1, ...publicPlayer(player) }));
  response.json({ players });
});
app.get('/api/matches', authHttp, (request, response) => {
  const limit = Math.min(50, Math.max(1, Number(request.query.limit) || 20));
  const matches = store.matches.filter(match => match.white?.id === request.playerId || match.black?.id === request.playerId).slice(-limit).reverse();
  response.json({ matches });
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: configuredOrigins.length ? configuredOrigins : (isProduction ? false : '*'), methods: ['GET', 'POST'] },
  maxHttpBufferSize: 100_000,
  pingInterval: 25_000,
  pingTimeout: 20_000,
  connectionStateRecovery: { maxDisconnectionDuration: RECONNECT_GRACE_MS, skipMiddlewares: false }
});
io.use((socket, next) => {
  const playerId = verifyToken(socket.handshake.auth?.token);
  if (!playerId) return next(new Error('Unauthorized player session.'));
  socket.data.playerId = playerId;
  next();
});

io.on('connection', socket => {
  const player = getPlayer(socket.data.playerId);
  if (!player) return socket.disconnect(true);
  socket.data.chatTimes = [];
  socket.data.roomActionTimes = [];
  socket.data.playerActionTimes = new Map();
  const prior = connectedPlayers.get(player.id);
  if (prior && prior !== socket.id) {
    const old = io.sockets.sockets.get(prior);
    if (old) old.disconnect(true);
  }
  connectedPlayers.set(player.id, socket.id);
  io.emit('arena-stats', getArenaStats());
  socket.emit('authenticated', { player: publicPlayer(player) });
  resumePlayerRoom(socket);

  function ensureNotQueued() { matchmakingQueue.delete(player.id); }

  socket.on('find-match', async payload => {
    // Cooldown removed so players can re-search immediately after cancelling
    if (rooms.size >= MAX_ROOMS) return reject(socket, 'The online arena is at capacity. Try again shortly.');
    const occupiedRoom = playerRoom(player.id);
    if (occupiedRoom && occupiedRoom.status !== 'finished') return reject(socket, 'You are already in an active game.');
    const timeControl = Object.hasOwn(TIME_CONTROLS, payload?.timeControl) ? payload.timeControl : '5+0';
    if (matchmakingQueue.has(player.id)) return socket.emit('matchmaking-queued');
    const now = Date.now();
    const rating = player.rating;
    const candidate = [...matchmakingQueue.values()]
      .filter(entry => entry.playerId !== player.id && entry.timeControl === timeControl && io.sockets.sockets.has(entry.socketId))
      .map(entry => ({ ...entry, waited: now - entry.queuedAt }))
      .filter(entry => Math.abs(entry.rating - rating) <= Math.min(500, 200 + Math.floor(entry.waited / 10_000) * 50))
      .sort((a, b) => a.queuedAt - b.queuedAt)[0];
    if (!candidate) {
      matchmakingQueue.set(player.id, { playerId: player.id, socketId: socket.id, name: player.name, rating, timeControl, queuedAt: now });
      socket.emit('matchmaking-queued', { timeControl });
      return;
    }
    const rivalSocket = io.sockets.sockets.get(candidate.socketId);
    const rival = getPlayer(candidate.playerId);
    if (!rivalSocket || !rival) {
      matchmakingQueue.delete(candidate.playerId);
      return socket.emit('matchmaking-queued', { timeControl });
    }
    matchmakingQueue.delete(candidate.playerId);
    const room = createRoom({
      matchType: 'public', timeControl,
      players: [
        { id: rival.id, socketId: null, name: rival.name, color: 'w', connected: false, disconnectedAt: null },
        { id: player.id, socketId: null, name: player.name, color: 'b', connected: false, disconnectedAt: null }
      ]
    });
    assignSocket(room, room.players[0], rivalSocket);
    assignSocket(room, room.players[1], socket);
    for (const seat of room.players) {
      const opponent = room.players.find(item => item.id !== seat.id);
      const target = io.sockets.sockets.get(seat.socketId);
      target?.emit('room-joined', {
        room: room.id, matchId: room.matchId, color: seat.color,
        fen: room.game.fen(), opponent: opponent.name, matchType: 'public', state: publicState(room)
      });
    }
    emitRoomPresence(room);
    await persistRoom(room);
  });

  socket.on('cancel-match', () => {
    if (socket.data?.playerActionTimes && player?.id) { delete socket.data.playerActionTimes[player.id]; }
    if (matchmakingQueue.delete(player.id)) socket.emit('matchmaking-cancelled');
  });

  socket.on('create-room', async payload => {
    ensureNotQueued();
// cooldown removed
    if (rooms.size >= MAX_ROOMS) return reject(socket, 'The private-room service is at capacity.');
    const occupiedRoom = playerRoom(player.id);
    if (occupiedRoom && occupiedRoom.status !== 'finished') return reject(socket, 'Leave your current game before creating another room.');
    const timeControl = Object.hasOwn(TIME_CONTROLS, payload?.timeControl) ? payload.timeControl : '5+0';
    const room = createRoom({
      matchType: 'private', timeControl,
      players: [{ id: player.id, socketId: null, name: player.name, color: 'w', connected: false, disconnectedAt: null }]
    });
    assignSocket(room, room.players[0], socket);
    socket.emit('room-joined', {
      room: room.id, matchId: room.matchId, color: 'w', fen: room.game.fen(),
      opponent: 'Waiting for player', matchType: 'private', state: publicState(room)
    });
    await persistRoom(room);
  });

  socket.on('join-room', async payload => {
    ensureNotQueued();
// cooldown removed
    const id = String(payload?.room || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(id)) return reject(socket, 'Enter a valid 8-character room code.');
    const room = rooms.get(id);
    if (!room || room.matchType !== 'private' || room.ended || room.players.length >= 2) return reject(socket, 'Room not found, expired or full.');
    if (room.players.some(seat => seat.id === player.id)) return reject(socket, 'You already own this room.');
    const occupiedRoom = playerRoom(player.id);
    if (occupiedRoom && occupiedRoom.id !== room.id && occupiedRoom.status !== 'finished') return reject(socket, 'Leave your current game before joining another room.');
    const host = room.players[0];
    room.players.push({ id: player.id, socketId: null, name: player.name, color: 'b', connected: false, disconnectedAt: null });
    room.status = 'active'; room.startedAt = Date.now(); room.clock.activeColor = 'w'; room.clock.lastTickAt = Date.now();
    room.suspendedAfterRestart = false;
    assignSocket(room, room.players[1], socket);
    socket.emit('room-joined', {
      room: room.id, matchId: room.matchId, color: 'b', fen: room.game.fen(),
      opponent: host.name, matchType: 'private', state: publicState(room)
    });
    const hostSocket = io.sockets.sockets.get(host.socketId);
    hostSocket?.emit('player-joined', { name: player.name });
    emitRoomPresence(room);
    await persistRoom(room);
  });

  socket.on('move', async payload => {
    const roomId = String(payload?.room || '').toUpperCase();
    const room = rooms.get(roomId);
    const seat = findPlayer(room, socket);
    if (!room || socket.data.room !== roomId || !seat) return reject(socket, 'Room not found.');
    if (room.players.length !== 2 || !room.startedAt) return reject(socket, 'Waiting for your opponent.', room);
    if (room.ended || room.game.isGameOver()) return reject(socket, 'This game has already ended.', room);
    if (room.suspendedAfterRestart) return reject(socket, 'Both players must reconnect before the game resumes.', room);
    const now = Date.now();
    const expiredWinner = applyClockTick(room, now);
    if (expiredWinner) {
      await finishRoom(room, { winnerColor: expiredWinner, result: 'Timeout', termination: 'timeout', message: `${expiredWinner === 'w' ? 'White' : 'Black'} wins on time.` });
      return;
    }
    if (room.game.turn() !== seat.color) return reject(socket, 'It is not your turn.', room);
    const from = String(payload?.from || '');
    const to = String(payload?.to || '');
    const promotion = String(payload?.promotion || 'q').toLowerCase();
    if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to) || !['q', 'r', 'b', 'n'].includes(promotion)) return reject(socket, 'Invalid move format.', room);
    let move;
    try { move = room.game.move({ from, to, promotion }); } catch { return reject(socket, 'Illegal move.', room); }
    if (!move) return reject(socket, 'Illegal move.', room);
    const clockKey = seat.color === 'w' ? 'wMs' : 'bMs';
    room.clock[clockKey] += room.clock.incrementMs;
    room.clock.activeColor = room.game.turn();
    room.clock.lastTickAt = now;
    room.drawOfferBy = null;
    room.rematchRequests.clear();
    if (room.game.isCheckmate()) {
      await finishRoom(room, { winnerColor: seat.color, result: 'Checkmate', termination: 'checkmate', message: `${seat.name} delivered checkmate.` });
      return;
    }
    if (room.game.isDraw() || room.game.isStalemate()) {
      await finishRoom(room, { winnerColor: null, result: 'Draw', termination: room.game.isStalemate() ? 'stalemate' : 'draw', message: 'The game ended in a draw.' });
      return;
    }
    await persistRoom(room);
    emitState(room);
    syncClock(room, now);
  });

  socket.on('chat', payload => {
    const roomId = String(payload?.room || '').toUpperCase();
    const room = rooms.get(roomId);
    const seat = findPlayer(room, socket);
    if (!room || socket.data.room !== roomId || !seat || typeof payload?.text !== 'string') return;
    const now = Date.now();
    const times = (room.chatTimesByPlayer.get(player.id) || []).filter(time => now - time < CHAT_WINDOW_MS);
    if (times.length >= CHAT_LIMIT) return reject(socket, 'Please slow down before sending another message.');
    const text = payload.text.replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 200);
    if (!text) return;
    times.push(now); room.chatTimesByPlayer.set(player.id, times);
    io.to(roomId).emit('chat', { name: seat.name, text, sentAt: now });
  });

  socket.on('offer-draw', payload => {
    const roomId = String(payload?.room || '').toUpperCase();
    const room = rooms.get(roomId);
    const seat = findPlayer(room, socket);
    if (!room || socket.data.room !== roomId || !seat || room.players.length !== 2 || room.ended) return;
    if (room.drawOfferBy) return reject(socket, 'A draw offer is already pending.');
// cooldown removed
    room.drawOfferBy = player.id;
    const opponent = room.players.find(item => item.id !== player.id);
    const opponentSocket = io.sockets.sockets.get(opponent?.socketId);
    opponentSocket?.emit('draw-offer', { room: roomId, from: seat.name });
    socket.emit('draw-offer-sent');
  });

  socket.on('draw-response', async payload => {
    const roomId = String(payload?.room || '').toUpperCase();
    const room = rooms.get(roomId);
    const seat = findPlayer(room, socket);
    if (!room || socket.data.room !== roomId || !seat || !room.drawOfferBy || room.drawOfferBy === player.id || room.ended) return;
    if (payload?.accept === true) await finishRoom(room, { winnerColor: null, result: 'Draw', termination: 'agreement', message: 'Both players agreed to a draw.' });
    else {
      const offerer = room.players.find(item => item.id === room.drawOfferBy);
      const offererSocket = io.sockets.sockets.get(offerer?.socketId);
      offererSocket?.emit('draw-declined');
      room.drawOfferBy = null;
    }
  });

  socket.on('rematch', async payload => {
    const roomId = String(payload?.room || '').toUpperCase();
    const room = rooms.get(roomId);
    if (!room || socket.data.room !== roomId || !findPlayer(room, socket) || room.players.length !== 2 || !room.ended) return reject(socket, 'Finish the current game before requesting a rematch.');
    room.rematchRequests.add(player.id);
    io.to(roomId).emit('rematch-status', { accepted: room.rematchRequests.size, total: 2 });
    if (room.rematchRequests.size === 2) {
      room.game = new Chess(); room.matchId = randomUUID(); room.ended = false; room.result = null; room.termination = null;
      room.status = 'active'; room.completedAt = null; room.startedAt = Date.now();
      room.clock = newClock(room.timeControl, 'w'); room.clock.lastTickAt = Date.now();
      room.drawOfferBy = null; room.rematchRequests.clear();
      await persistRoom(room);
      io.to(roomId).emit('state', publicState(room));
      io.to(roomId).emit('rematch-started');
    }
  });

  socket.on('resign', async payload => {
    const roomId = String(payload?.room || '').toUpperCase();
    const room = rooms.get(roomId);
    const seat = findPlayer(room, socket);
    if (!room || socket.data.room !== roomId || !seat || room.players.length !== 2 || room.ended) return reject(socket, 'Resignation is unavailable for this game.');
    const winnerColor = seat.color === 'w' ? 'b' : 'w';
    await finishRoom(room, { winnerColor, result: 'Resignation', termination: 'resignation', message: `${seat.name} resigned.` });
  });

  socket.on('leave-room', async () => {
    const roomId = socket.data.room;
    const room = rooms.get(roomId);
    const seat = findPlayer(room, socket);
    if (room && seat) {
      if (room.startedAt && !room.ended && room.players.length === 2) {
        const winnerColor = seat.color === 'w' ? 'b' : 'w';
        await finishRoom(room, { winnerColor, result: 'Resignation', termination: 'left-game', message: `${seat.name} left the game.` });
      } else {
        rooms.delete(room.id); delete store.rooms[room.id]; await saveStore();
      }
    }
    socket.leave(roomId);
    socket.data.room = undefined;
    socket.data.color = undefined;
  });

  socket.on('disconnect', async () => {
    if (connectedPlayers.get(player.id) === socket.id) {
      connectedPlayers.delete(player.id);
      io.emit('arena-stats', getArenaStats());
    }
    matchmakingQueue.delete(player.id);
    const room = rooms.get(socket.data.room);
    const seat = room?.players.find(item => item.id === player.id && item.socketId === socket.id);
    if (!room || !seat) return;
    seat.socketId = null; seat.connected = false; seat.disconnectedAt = Date.now();
    emitRoomPresence(room);
    await persistRoom(room).catch(error => console.error('Could not persist disconnect:', error));
  });
});

// One-second authoritative clock broadcasts and disconnect-grace adjudication.
setInterval(async () => {
  const now = Date.now();
  if (now - lastGuestLimitCleanup > 10 * 60 * 1000) {
    for (const [ip, attempts] of guestSessionAttempts) {
      const recent = attempts.filter(time => now - time < 60_000);
      if (recent.length) guestSessionAttempts.set(ip, recent); else guestSessionAttempts.delete(ip);
    }
    lastGuestLimitCleanup = now;
  }
  for (const room of rooms.values()) {
    if (room.status === 'finished' && room.completedAt && now - room.completedAt > 2 * 60 * 60 * 1000) {
      rooms.delete(room.id); delete store.rooms[room.id]; continue;
    }
    if (room.status === 'waiting' && now - room.createdAt > WAITING_ROOM_TTL_MS) {
      rooms.delete(room.id); delete store.rooms[room.id]; continue;
    }
    if (room.ended || !room.startedAt) continue;
    if (room.suspendedAfterRestart) {
      const connectedSeats = room.players.filter(seat => seat.connected);
      if (room.players.length === 2 && connectedSeats.length === 1 && room.recoveryDeadline && now > room.recoveryDeadline) {
        const disconnectedSeat = room.players.find(seat => !seat.connected);
        await finishRoom(room, {
          winnerColor: connectedSeats[0].color,
          result: 'Disconnect', termination: 'restart-reconnect-forfeit',
          message: `${disconnectedSeat?.name || 'Your opponent'} did not reconnect after the server restarted.`
        }).catch(error => console.error(error));
      } else if (room.players.length === 2 && connectedSeats.length === 0 && room.recoveryDeadline && now - room.recoveryDeadline > WAITING_ROOM_TTL_MS) {
        rooms.delete(room.id); delete store.rooms[room.id];
      }
      continue;
    }
    const disconnected = room.players.find(seat => !seat.connected && seat.disconnectedAt && now - seat.disconnectedAt > RECONNECT_GRACE_MS);
    if (disconnected) {
      const winnerColor = disconnected.color === 'w' ? 'b' : 'w';
      await finishRoom(room, { winnerColor, result: 'Disconnect', termination: 'disconnect-forfeit', message: `${disconnected.name} did not reconnect in time.` }).catch(error => console.error(error));
      continue;
    }
    const timeoutWinner = applyClockTick(room, now);
    if (timeoutWinner) {
      await finishRoom(room, { winnerColor: timeoutWinner, result: 'Timeout', termination: 'timeout', message: `${timeoutWinner === 'w' ? 'White' : 'Black'} wins on time.` }).catch(error => console.error(error));
      continue;
    }
    if (now - (room.clock.lastBroadcastAt || 0) >= 1_000) {
      room.clock.lastBroadcastAt = now;
      syncClock(room, now);
    }
  }
  // Expired waiting rooms are removed from the durable snapshot in batches.
  if (now % 30_000 < 1_000) await saveStore().catch(error => console.error('Periodic store flush failed:', error));
}, 250);

async function start() {
  await loadStore();
  const port = Number(process.env.PORT || 3001);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Chess Knockz multiplayer service v0.5.0 listening on ${port}`);
    console.log(`Persistence: ${storageMode}${databaseClient ? ' (database lock held; one instance only)' : ` (${storeFile})`}`);
  });
}

async function shutdown() {
  console.log('Saving Chess Knockz multiplayer data…');
  try {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (!room.ended && room.startedAt && !room.suspendedAfterRestart) {
        const timeoutWinner = applyClockTick(room, now);
        if (timeoutWinner) {
          await finishRoom(room, { winnerColor: timeoutWinner, result: 'Timeout', termination: 'timeout', message: `${timeoutWinner === 'w' ? 'White' : 'Black'} wins on time.` });
        } else {
          // A graceful restart pauses live games at the exact persisted clock snapshot.
          room.clock.activeColor = null;
          room.clock.lastTickAt = null;
          room.suspendedAfterRestart = true;
          store.rooms[room.id] = serializeRoom(room);
        }
      }
    }
    await saveStore();
  } catch (error) { console.error('Final save failed:', error); }
  io.close(async () => {
    if (databaseClient) {
      await databaseClient.query('SELECT pg_advisory_unlock($1::bigint)', [DATABASE_LOCK_ID]).catch(() => {});
      await databaseClient.end().catch(error => console.error('PostgreSQL close failed:', error));
      databaseClient = null;
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5_000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch(error => {
  console.error('Unable to start Chess Knockz multiplayer service:', error);
  process.exit(1);
});

}
