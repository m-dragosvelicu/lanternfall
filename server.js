// Lanternfall — couch social deduction. TV is the host screen, phones are controllers.
const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const SPEED = Number(process.env.SPEED || 1); // >1 shortens timers (testing)
const SECONDS = { roles: 10, night: 30, day: 90, vote: 45, verdict: 9 };
const dur = (k) => (SECONDS[k] * 1000) / SPEED;
const MIN_PLAYERS = 4;
const MAX_PLAYERS = 12;

const ROLES = {
  mafia: { name: 'Mafia', team: 'Mafia', desc: 'Each night, agree with your fellow Mafia on one townsperson to eliminate.' },
  sheriff: { name: 'Sheriff', team: 'Town', desc: 'Each night, investigate one player to learn if they are Suspicious or Innocent.' },
  doctor: { name: 'Doctor', team: 'Town', desc: 'Each night, protect one player from being eliminated.' },
  jester: { name: 'Jester', team: 'Alone', desc: 'Trick the town into voting you out during the day and you win on the spot.' },
  villager: { name: 'Villager', team: 'Town', desc: 'You have no night power: find the Mafia by day and vote them out.' },
};

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();

// ---------- HTTP ----------
function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return null;
}
app.get('/', (req, res) => {
  const mobile = /Mobi|Android|iPhone|iPod/i.test(req.headers['user-agent'] || '');
  if (mobile && req.query.host === undefined) return res.redirect('/play');
  res.sendFile(path.join(__dirname, 'public', 'host.html'));
});
app.get('/play', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/api/info', (req, res) => {
  let base = process.env.PUBLIC_URL;
  if (!base) {
    const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0];
    const ip = lanIp();
    base = /^(localhost|127\.|\[::1\])/.test(host) && ip ? `http://${ip}:${PORT}` : `${proto}://${host}`;
  }
  res.json({ base: base.replace(/\/$/, '') });
});
app.get('/qr.svg', async (req, res) => {
  try {
    const svg = await QRCode.toString(String(req.query.d || '').slice(0, 300), {
      type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1b1206', light: '#f1e3c2' },
    });
    res.type('image/svg+xml').send(svg);
  } catch (e) { res.status(400).end(); }
});
app.use(express.static(path.join(__dirname, 'public')));

// ---------- helpers ----------
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCode() {
  let c;
  do { c = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join(''); } while (rooms.has(c));
  return c;
}
const token = () => crypto.randomBytes(16).toString('hex');
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const alive = (room) => room.players.filter((p) => p.alive);
const byPid = (room, pid) => room.players.find((p) => p.pid === pid);
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);

function rolesFor(n) {
  const mafia = n >= 10 ? 3 : n >= 7 ? 2 : 1;
  const list = Array(mafia).fill('mafia').concat(['sheriff', 'doctor']);
  if (n >= 5) list.push('jester'); // at 4 players a Jester leaves the town too thin
  while (list.length < n) list.push('villager');
  return shuffle(list);
}

// ---------- state views ----------
function publicView(room) {
  const end = room.phase === 'end';
  const v = {
    code: room.code, phase: room.phase, round: room.round,
    remaining: room.deadline ? Math.max(0, room.deadline - Date.now()) : null,
    min: MIN_PLAYERS, max: MAX_PLAYERS,
    players: room.players.map((p) => ({
      pid: p.pid, name: p.name, hue: p.hue, connected: p.connected, alive: p.alive,
      role: (end || !p.alive) && p.role ? p.role : undefined,
      roleName: (end || !p.alive) && p.role ? ROLES[p.role].name : undefined,
    })),
  };
  if (room.phase === 'night') {
    const need = alive(room).filter((p) => p.connected);
    v.ready = { done: need.filter((p) => room.night.done.has(p.pid)).length, total: need.length };
  }
  if (room.phase === 'day' || end) v.lastNight = room.lastNight;
  if (room.phase === 'vote') {
    const tally = {}; let skip = 0;
    for (const t of Object.values(room.votes)) { if (t === 'skip') skip++; else tally[t] = (tally[t] || 0) + 1; }
    v.votes = { tally, skip, voted: Object.keys(room.votes), map: room.votes };
  }
  if (room.phase === 'verdict' || end) v.lastTrial = room.lastTrial;
  if (end) v.winner = room.winner;
  return v;
}
function playerView(room, p) {
  const v = publicView(room);
  const me = { pid: p.pid, name: p.name, alive: p.alive };
  if (p.role) {
    const r = ROLES[p.role];
    Object.assign(me, { role: p.role, roleName: r.name, team: r.team, desc: r.desc });
    if (p.role === 'mafia') me.mates = room.players.filter((m) => m.role === 'mafia' && m !== p).map((m) => ({ pid: m.pid, name: m.name, alive: m.alive }));
    if (p.role === 'sheriff') me.notes = p.notes;
  }
  if (room.phase === 'night') {
    me.done = room.night.done.has(p.pid);
    me.myTarget = room.night.picks[p.pid] || null;
    if (p.role === 'mafia') {
      me.mateVotes = Object.entries(room.night.mafiaVotes).filter(([pid]) => pid !== p.pid)
        .map(([pid, t]) => ({ name: byPid(room, pid).name, targetPid: t, target: byPid(room, t).name }));
      me.chat = room.night.chat;
    }
  }
  if (room.phase === 'vote') me.myVote = room.votes[p.pid] || null;
  v.me = me;
  return v;
}
function broadcast(room) {
  if (room.hostSocket) io.to(room.hostSocket).emit('state', publicView(room));
  for (const p of room.players) if (p.socketId) io.to(p.socketId).emit('state', playerView(room, p));
}

// ---------- game flow ----------
function setPhase(room, phase, key, next) {
  clearTimeout(room.timer);
  room.phase = phase;
  room.deadline = key ? Date.now() + dur(key) : null;
  room.timer = key ? setTimeout(() => next(room), dur(key)) : null;
  room.touched = Date.now();
  broadcast(room);
}
function startGame(room) {
  const roles = rolesFor(room.players.length);
  room.players.forEach((p, i) => { p.role = roles[i]; p.alive = true; p.notes = []; });
  room.round = 0; room.lastNight = null; room.lastTrial = null; room.winner = null;
  setPhase(room, 'roles', 'roles', startNight);
}
function startNight(room) {
  room.round++;
  room.night = { mafiaVotes: {}, doctor: null, picks: {}, done: new Set(), chat: [] };
  setPhase(room, 'night', 'night', resolveNight);
}
function maybeEndNight(room) {
  const need = alive(room).filter((p) => p.connected);
  // The Mafia may keep changing their pick, so they only count as ready once they all agree.
  const picks = need.filter((p) => p.role === 'mafia').map((p) => room.night.mafiaVotes[p.pid]);
  const agreed = picks.every((t) => t && t === picks[0]);
  if (room.night.closing) { clearTimeout(room.night.closing); room.night.closing = null; }
  if (need.length && agreed && need.every((p) => room.night.done.has(p.pid))) {
    // brief beat so the last tap doesn't snap the screen (and a Mafia change of mind cancels it)
    room.night.closing = setTimeout(() => resolveNight(room), 1500 / SPEED);
  }
}
function resolveNight(room) {
  if (room.phase !== 'night') return;
  clearTimeout(room.night.closing);
  const counts = {};
  for (const t of Object.values(room.night.mafiaVotes)) counts[t] = (counts[t] || 0) + 1;
  const top = Math.max(0, ...Object.values(counts));
  const tied = Object.keys(counts).filter((k) => counts[k] === top);
  const targetPid = tied.length ? tied[crypto.randomInt(tied.length)] : null;
  const target = targetPid && byPid(room, targetPid);
  const result = { killed: null, saved: false };
  if (target && target.alive) {
    if (room.night.doctor === targetPid) result.saved = true;
    else { target.alive = false; result.killed = { pid: target.pid, name: target.name, role: target.role, roleName: ROLES[target.role].name }; }
  }
  room.lastNight = result;
  const w = winner(room);
  if (w) return endGame(room, w);
  setPhase(room, 'day', 'day', startVote);
}
function startVote(room) {
  if (room.phase !== 'day') return;
  room.votes = {};
  setPhase(room, 'vote', 'vote', resolveVote);
}
function resolveVote(room) {
  if (room.phase !== 'vote') return;
  const tally = {}; let skip = 0;
  for (const [voter, t] of Object.entries(room.votes)) {
    const vp = byPid(room, voter);
    if (!vp || !vp.alive) continue;
    if (t === 'skip') skip++; else tally[t] = (tally[t] || 0) + 1;
  }
  const n = alive(room).length;
  const hit = Object.keys(tally).find((k) => tally[k] > n / 2); // strict majority of the living
  const out = hit && byPid(room, hit);
  room.lastTrial = { eliminated: null, tally, skip };
  if (out) {
    out.alive = false;
    room.lastTrial.eliminated = { pid: out.pid, name: out.name, role: out.role, roleName: ROLES[out.role].name };
  }
  setPhase(room, 'verdict', 'verdict', (r) => {
    if (out && out.role === 'jester') return endGame(r, 'jester');
    const w = winner(r);
    if (w) return endGame(r, w);
    startNight(r);
  });
}
function winner(room) {
  const living = alive(room);
  const mafia = living.filter((p) => p.role === 'mafia').length;
  if (mafia === 0) return 'town';
  if (mafia >= living.length - mafia) return 'mafia';
  return null;
}
function endGame(room, w) {
  room.winner = w;
  setPhase(room, 'end');
}

// ---------- sockets ----------
io.on('connection', (socket) => {
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    if (!room) return {};
    if (socket.data.host) return { room, host: room.hostSocket === socket.id };
    const p = room.players.find((x) => x.socketId === socket.id);
    return { room, p };
  };
  const ack = (cb, v) => typeof cb === 'function' && cb(v);

  socket.on('host:create', (cb) => {
    const room = {
      code: newCode(), hostToken: token(), hostSocket: socket.id, players: [], phase: 'lobby', round: 0,
      deadline: null, timer: null, night: null, votes: {}, lastNight: null, lastTrial: null, winner: null, touched: Date.now(), seq: 0,
    };
    rooms.set(room.code, room);
    socket.data = { code: room.code, host: true };
    ack(cb, { ok: true, code: room.code, hostToken: room.hostToken });
    broadcast(room);
  });
  socket.on('host:rejoin', (d, cb) => {
    const room = rooms.get(String(d && d.code));
    if (!room || room.hostToken !== (d && d.hostToken)) return ack(cb, { ok: false });
    room.hostSocket = socket.id;
    socket.data = { code: room.code, host: true };
    ack(cb, { ok: true, code: room.code });
    broadcast(room);
  });
  socket.on('host:start', () => {
    const { room, host } = ctx();
    if (!host || room.phase !== 'lobby') return;
    room.players = room.players.filter((p) => p.connected); // drop people who left the lobby
    if (room.players.length < MIN_PLAYERS) return broadcast(room);
    startGame(room);
  });
  socket.on('host:skip', () => { const { room, host } = ctx(); if (host && room.phase === 'day') startVote(room); });
  socket.on('host:final', () => { const { room, host } = ctx(); if (host && room.phase === 'vote') resolveVote(room); });
  socket.on('host:again', () => {
    const { room, host } = ctx();
    if (!host || room.phase !== 'end') return;
    room.players.forEach((p) => { p.role = null; p.alive = true; p.notes = []; });
    room.round = 0;
    setPhase(room, 'lobby');
  });
  socket.on('host:kick', (d) => {
    const { room, host } = ctx();
    if (!host || room.phase !== 'lobby') return;
    const p = byPid(room, d && d.pid);
    if (!p) return;
    if (p.socketId) io.to(p.socketId).emit('kicked');
    room.players = room.players.filter((x) => x !== p);
    broadcast(room);
  });

  function attach(room, p) {
    if (p.socketId && p.socketId !== socket.id) io.to(p.socketId).emit('replaced');
    p.socketId = socket.id; p.connected = true;
    socket.data = { code: room.code };
    room.touched = Date.now();
  }
  socket.on('player:join', (d, cb) => {
    const code = String((d && d.code) || '').toUpperCase().trim();
    const name = cleanName(d && d.name);
    const room = rooms.get(code);
    if (!room) return ack(cb, { ok: false, error: 'No room with that code.' });
    if (!name) return ack(cb, { ok: false, error: 'Enter a name.' });
    const same = room.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (same) {
      // Same name on a dropped seat = that person coming back on a fresh browser.
      if (same.connected) return ack(cb, { ok: false, error: 'That name is taken.' });
      attach(room, same);
      ack(cb, { ok: true, code, token: same.token });
      return broadcast(room);
    }
    if (room.phase !== 'lobby') return ack(cb, { ok: false, error: 'Game in progress. Join the next round.' });
    if (room.players.length >= MAX_PLAYERS) return ack(cb, { ok: false, error: 'Room is full.' });
    const p = { pid: 'p' + (++room.seq), token: token(), name, hue: (room.seq * 47) % 360, socketId: null, connected: true, alive: true, role: null, notes: [] };
    room.players.push(p);
    attach(room, p);
    ack(cb, { ok: true, code, token: p.token });
    broadcast(room);
  });
  socket.on('player:rejoin', (d, cb) => {
    const room = rooms.get(String((d && d.code) || '').toUpperCase());
    const p = room && room.players.find((x) => x.token === (d && d.token));
    if (!p) return ack(cb, { ok: false });
    attach(room, p);
    ack(cb, { ok: true, code: room.code });
    broadcast(room);
  });

  socket.on('player:night', (d) => {
    const { room, p } = ctx();
    if (!room || !p || room.phase !== 'night' || !p.alive) return;
    if (p.role !== 'mafia' && room.night.done.has(p.pid)) return; // only the Mafia may change their mind
    const t = byPid(room, d && d.target);
    if (!t || !t.alive) return;
    if (p.role === 'mafia') { if (t.role === 'mafia') return; room.night.mafiaVotes[p.pid] = t.pid; }
    else if (p.role === 'doctor') room.night.doctor = t.pid;
    else if (t === p) return;
    if (p.role === 'sheriff') p.notes.push({ round: room.round, name: t.name, suspicious: t.role === 'mafia' });
    room.night.picks[p.pid] = t.pid;
    room.night.done.add(p.pid);
    broadcast(room);
    maybeEndNight(room);
  });
  socket.on('player:mafiaChat', (d) => {
    const { room, p } = ctx();
    if (!room || !p || room.phase !== 'night' || !p.alive || p.role !== 'mafia') return;
    const text = String((d && d.text) || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    if (!text) return;
    room.night.chat.push({ name: p.name, text });
    if (room.night.chat.length > 30) room.night.chat.shift();
    for (const m of room.players) if (m.role === 'mafia' && m.socketId) io.to(m.socketId).emit('state', playerView(room, m));
  });
  socket.on('player:vote', (d) => {
    const { room, p } = ctx();
    if (!room || !p || room.phase !== 'vote' || !p.alive) return; // votes can be moved until the host calls Final
    const target = d && d.target;
    if (target !== 'skip') {
      const t = byPid(room, target);
      if (!t || !t.alive || t === p) return;
    }
    room.votes[p.pid] = target;
    broadcast(room);
  });

  socket.on('disconnect', () => {
    const { room, p } = ctx();
    if (!room) return;
    if (socket.data.host) { if (room.hostSocket === socket.id) room.hostSocket = null; return; }
    if (!p) return;
    p.connected = false; p.socketId = null;
    broadcast(room);
    if (room.phase === 'night') maybeEndNight(room);
  });
});

// Sweep rooms nobody has touched for 3 hours.
setInterval(() => {
  for (const [code, r] of rooms) if (Date.now() - r.touched > 3 * 3600e3) { clearTimeout(r.timer); rooms.delete(code); }
}, 600e3).unref();

server.listen(PORT, () => {
  const ip = lanIp();
  console.log(`\nLanternfall is running.\n  TV / laptop:  http://localhost:${PORT}`);
  if (ip) console.log(`  Phones (same Wi-Fi):  http://${ip}:${PORT}/play`);
  console.log('');
});
