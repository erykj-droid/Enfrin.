
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const users = {}; 
const queues = { 1: null, 3: null, 5: null, 10: null, 50: null };
const matches = {};

const MAP_W = 800;
const MAP_H = 500;

function createObstacles() {
  return [
    { id: 1, x: 250, y: 120, w: 40, h: 100, hp: 100 },
    { id: 2, x: 250, y: 280, w: 40, h: 100, hp: 100 },
    { id: 3, x: 510, y: 120, w: 40, h: 100, hp: 100 },
    { id: 4, x: 510, y: 280, w: 40, h: 100, hp: 100 },
    { id: 5, x: 380, y: 210, w: 40, h: 80, hp: 100 }
  ];
}

io.on('connection', (socket) => {
  let currentUser = null;

  socket.on('login', (nick) => {
    const cleanNick = String(nick).trim().substring(0, 15) || 'Gracz_' + Math.floor(Math.random() * 1000);
    if (!users[cleanNick]) {
      users[cleanNick] = { nick: cleanNick, wallet: 2000, streak: 0, lastDaily: 0 };
    }
    currentUser = users[cleanNick];
    socket.emit('userData', currentUser);
  });

  socket.on('claimDaily', () => {
    if (!currentUser) return;
    const now = Date.now();
    if (now - currentUser.lastDaily >= 24 * 60 * 60 * 1000) {
      currentUser.wallet += 5;
      currentUser.lastDaily = now;
      socket.emit('userData', currentUser);
      socket.emit('info', 'Odebrano dzienny bonus +5!');
    } else {
      socket.emit('info', 'Dzienny bonus już odebrany dzisiaj.');
    }
  });

  socket.on('findMatch', (bet) => {
    if (!currentUser || !queues.hasOwnProperty(bet)) return;
    if (currentUser.wallet < bet) {
      socket.emit('info', 'Za mało środków w portfelu!');
      return;
    }

    Object.keys(queues).forEach(k => {
      if (queues[k] && queues[k].id === socket.id) queues[k] = null;
    });

    const waiting = queues[bet];
    if (waiting && waiting.id !== socket.id && users[waiting.nick]?.wallet >= bet) {
      queues[bet] = null;
      startMatch(waiting, { id: socket.id, nick: currentUser.nick }, bet);
    } else {
      queues[bet] = { id: socket.id, nick: currentUser.nick };
      socket.emit('waiting', bet);
    }
  });

  socket.on('input', (data) => {
    const match = Object.values(matches).find(m => m.p1.id === socket.id || m.p2.id === socket.id);
    if (!match) return;
    const player = match.p1.id === socket.id ? match.p1 : match.p2;
    player.input = data;
  });

  socket.on('shoot', () => {
    const match = Object.values(matches).find(m => m.p1.id === socket.id || m.p2.id === socket.id);
    if (!match) return;
    const player = match.p1.id === socket.id ? match.p1 : match.p2;
    const now = Date.now();

    if (player.ammo > 0 && now - player.lastShot >= 1000) {
      player.ammo--;
      player.shotsFired++;
      player.lastShot = now;
      const dir = player.side === 'left' ? 1 : -1;
      match.bullets.push({
        owner: player.id, x: player.x + (dir * 20), y: player.y, vx: dir * 8, vy: 0
      });
    }
  });

  socket.on('shield', () => {
    const match = Object.values(matches).find(m => m.p1.id === socket.id || m.p2.id === socket.id);
    if (!match) return;
    const player = match.p1.id === socket.id ? match.p1 : match.p2;
    const now = Date.now();

    if (player.shieldsLeft > 0 && player.shieldHits === 0 && now - player.shieldCooldownEnd >= 0) {
      player.shieldsLeft--;
      player.shieldHits = 3;
    }
  });

  socket.on('disconnect', () => {
    Object.keys(queues).forEach(k => {
      if (queues[k] && queues[k].id === socket.id) queues[k] = null;
    });
    const matchId = Object.keys(matches).find(id => matches[id].p1.id === socket.id || matches[id].p2.id === socket.id);
    if (matchId) {
      const m = matches[matchId];
      const winner = m.p1.id === socket.id ? m.p2 : m.p1;
      endMatch(matchId, winner.nick);
    }
  });
});

function startMatch(p1Info, p2Info, bet) {
  users[p1Info.nick].wallet -= bet;
  users[p2Info.nick].wallet -= bet;

  const matchId = p1Info.id + '_' + p2Info.id;
  const match = {
    id: matchId, bet, startTime: Date.now(), lastRedBallTime: 0,
    obstacles: createObstacles(), bullets: [], redBalls: [],
    p1: {
      id: p1Info.id, nick: p1Info.nick, side: 'left', color: '#00FF66',
      x: 80, y: 250, hp: 70, ammo: 70, shotsFired: 0, lastShot: 0,
      shieldsLeft: 3, shieldHits: 0, shieldCooldownEnd: 0,
      ammoPack: null, lastAmmoSpawn: 0, input: { up: false, down: false, left: false, right: false }
    },
    p2: {
      id: p2Info.id, nick: p2Info.nick, side: 'right', color: '#00CCFF',
      x: 720, y: 250, hp: 70, ammo: 70, shotsFired: 0, lastShot: 0,
      shieldsLeft: 3, shieldHits: 0, shieldCooldownEnd: 0,
      ammoPack: null, lastAmmoSpawn: 0, input: { up: false, down: false, left: false, right: false }
    }
  };

  matches[matchId] = match;
  io.to(p1Info.id).emit('matchStart', { side: 'left', opponent: p2Info.nick, bet });
  io.to(p2Info.id).emit('matchStart', { side: 'right', opponent: p1Info.nick, bet });
}

function endMatch(matchId, winnerNick) {
  const m = matches[matchId];
  if (!m) return;
  delete matches[matchId];

  const loserNick = m.p1.nick === winnerNick ? m.p2.nick : m.p1.nick;
  if (users[winnerNick]) {
    users[winnerNick].wallet += m.bet * 2;
    users[winnerNick].streak += 1;
    if (users[winnerNick].streak % 3 === 0) users[winnerNick].wallet += 200;
  }
  if (users[loserNick]) users[loserNick].streak = 0;

  io.to(m.p1.id).emit('matchEnd', { winner: winnerNick, userData: users[m.p1.nick] });
  io.to(m.p2.id).emit('matchEnd', { winner: winnerNick, userData: users[m.p2.nick] });
}

setInterval(() => {
  const now = Date.now();
  Object.values(matches).forEach(m => {
    const elapsedSec = (now - m.startTime) / 1000;

    if (elapsedSec >= 180 && m.redBalls.length < 3) {
      if (m.redBalls.length === 0 || now - m.lastRedBallTime >= 60000) {
        m.lastRedBallTime = now;
        m.redBalls.push({
          x: MAP_W / 2, y: Math.random() * (MAP_H - 60) + 30,
          vx: (Math.random() > 0.5 ? 1 : -1) * 1.5, vy: (Math.random() > 0.5 ? 1 : -1) * 1.5
        });
      }
    }

    m.redBalls.forEach(b => {
      b.x += b.vx; b.y += b.vy;
      if (b.x < 15 || b.x > MAP_W - 15) b.vx *= -1;
      if (b.y < 15 || b.y > MAP_H - 15) b.vy *= -1;
    });

    [m.p1, m.p2].forEach(p => {
      const speed = 4;
      let nx = p.x + (p.input.right ? speed : 0) - (p.input.left ? speed : 0);
      let ny = p.y + (p.input.down ? speed : 0) - (p.input.up ? speed : 0);

      ny = Math.max(20, Math.min(MAP_H - 20, ny));
      if (p.side === 'left') nx = Math.max(20, Math.min(MAP_W / 2 - 20, nx));
      else nx = Math.max(MAP_W / 2 + 20, Math.min(MAP_W - 20, nx));

      const hitObs = m.obstacles.some(o => o.hp > 0 && nx + 15 > o.x && nx - 15 < o.x + o.w && ny + 15 > o.y && ny - 15 < o.y + o.h);
      if (!hitObs) { p.x = nx; p.y = ny; }

      if (p.shotsFired >= 50 && !p.ammoPack && now - p.lastAmmoSpawn >= 20000) {
        p.lastAmmoSpawn = now;
        const minX = p.side === 'left' ? 40 : MAP_W / 2 + 40;
        const maxX = p.side === 'left' ? MAP_W / 2 - 40 : MAP_W - 40;
        p.ammoPack = {
          x: Math.floor(Math.random() * (maxX - minX)) + minX,
          y: Math.floor(Math.random() * (MAP_H - 80)) + 40
        };
      }

      if (p.ammoPack && Math.hypot(p.x - p.ammoPack.x, p.y - p.ammoPack.y) < 25) {
        p.ammo += 3; p.ammoPack = null; p.lastAmmoSpawn = now;
      }

      m.redBalls.forEach(b => {
        if (Math.hypot(p.x - b.x, p.y - b.y) < 22) {
          p.hp -= 1; b.x = MAP_W / 2;
        }
      });
    });

    m.bullets = m.bullets.filter(b => {
      b.x += b.vx;
      if (b.x < 0 || b.x > MAP_W) return false;

      for (let o of m.obstacles) {
        if (o.hp > 0 && b.x > o.x && b.x < o.x + o.w && b.y > o.y && b.y < o.y + o.h) {
          o.hp -= 20; o.h = Math.max(0, o.h * 0.8); o.y += o.h * 0.1;
          return false;
        }
      }

      const target = b.owner === m.p1.id ? m.p2 : m.p1;
      if (Math.hypot(b.x - target.x, b.y - target.y) < 18) {
        if (target.shieldHits > 0) {
          target.shieldHits--;
          if (target.shieldHits === 0) target.shieldCooldownEnd = now + 15000;
        } else {
          target.hp -= 1;
        }
        return false;
      }
      return true;
    });

    if (m.p1.hp <= 0) return endMatch(m.id, m.p2.nick);
    if (m.p2.hp <= 0) return endMatch(m.id, m.p1.nick);

    const state = {
      p1: m.p1, p2: m.p2, obstacles: m.obstacles,
      bullets: m.bullets, redBalls: m.redBalls, time: Math.floor(elapsedSec)
    };
    io.to(m.p1.id).emit('state', state);
    io.to(m.p2.id).emit('state', state);
  });
}, 1000 / 30);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Serwer ENFRIN działa na porcie ' + PORT));
