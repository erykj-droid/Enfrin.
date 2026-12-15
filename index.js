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
const MAP_H = 480;

function createObstacles() {
  return [
    { id: 1, x: 110, y: 110, w: 45, h: 120, hp: 100, origW: 45, origH: 120 },
    { id: 2, x: 645, y: 80, w: 45, h: 120, hp: 100, origW: 45, origH: 120 },
    { id: 3, x: 625, y: 260, w: 55, h: 120, hp: 100, origW: 55, origH: 120 },
    { id: 4, x: 350, y: 360, w: 120, h: 40, hp: 100, origW: 120, origH: 40 },
    { id: 5, x: 380, y: 70, w: 45, h: 30, hp: 100, origW: 45, origH: 30 }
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

  socket.on('playBot', (bet) => {
    bet = Number(bet);
    if (!currentUser || !queues.hasOwnProperty(bet)) return;
    if (currentUser.wallet < bet) {
      socket.emit('info', 'Za mało środków w portfelu!');
      return;
    }
    Object.keys(queues).forEach(k => { if (queues[k]?.id === socket.id) queues[k] = null; });
    startMatch({ id: socket.id, nick: currentUser.nick }, { id: 'BOT_' + socket.id, nick: 'ORION_BOT', isBot: true }, bet);
  });

  socket.on('findMatch', (bet) => {
    bet = Number(bet);
    if (!currentUser || !queues.hasOwnProperty(bet)) return;
    if (currentUser.wallet < bet) {
      socket.emit('info', 'Za mało środków w portfelu!');
      return;
    }
    Object.keys(queues).forEach(k => { if (queues[k]?.id === socket.id) queues[k] = null; });

    const waiting = queues[bet];
    if (waiting && waiting.id !== socket.id && users[waiting.nick]?.wallet >= bet) {
      queues[bet] = null;
      startMatch(waiting, { id: socket.id, nick: currentUser.nick }, bet);
    } else {
      queues[bet] = { id: socket.id, nick: currentUser.nick };
      socket.emit('waiting', bet);
    }
  });

  // Sterowanie dotykowe (cel/kierunek ruchu na planszy lub joystick)
  socket.on('moveTarget', (pos) => {
    const match = Object.values(matches).find(m => m.p1.id === socket.id || m.p2.id === socket.id);
    if (!match) return;
    const player = match.p1.id === socket.id ? match.p1 : match.p2;
    player.targetPos = pos;
  });

  socket.on('shoot', () => {
    const match = Object.values(matches).find(m => m.p1.id === socket.id || m.p2.id === socket.id);
    if (!match) return;
    const player = match.p1.id === socket.id ? match.p1 : match.p2;
    fireBullet(match, player);
  });

  socket.on('shield', () => {
    const match = Object.values(matches).find(m => m.p1.id === socket.id || m.p2.id === socket.id);
    if (!match) return;
    const player = match.p1.id === socket.id ? match.p1 : match.p2;
    activateShield(player);
  });

  socket.on('disconnect', () => {
    Object.keys(queues).forEach(k => { if (queues[k]?.id === socket.id) queues[k] = null; });
    const matchId = Object.keys(matches).find(id => matches[id].p1.id === socket.id || matches[id].p2.id === socket.id);
    if (matchId) {
      const m = matches[matchId];
      const winner = m.p1.id === socket.id ? m.p2 : m.p1;
      endMatch(matchId, winner.nick);
    }
  });
});

function fireBullet(match, player) {
  const now = Date.now();
  if (player.ammo > 0 && now - player.lastShot >= 1000) {
    player.ammo--;
    player.shotsFired++;
    player.lastShot = now;
    match.bullets.push({
      owner: player.id,
      color: player.color,
      x: player.x + Math.cos(player.angle) * 24,
      y: player.y + Math.sin(player.angle) * 24,
      vx: Math.cos(player.angle) * 9,
      vy: Math.sin(player.angle) * 9
    });
  }
}

function activateShield(player) {
  const now = Date.now();
  if (player.shieldsLeft > 0 && player.shieldHits === 0 && now >= player.shieldCooldownEnd) {
    player.shieldsLeft--;
    player.shieldHits = 3;
  }
}

function startMatch(p1Info, p2Info, bet) {
  if (users[p1Info.nick]) users[p1Info.nick].wallet -= bet;
  if (!p2Info.isBot && users[p2Info.nick]) users[p2Info.nick].wallet -= bet;

  const matchId = p1Info.id + '_' + p2Info.id;
  const match = {
    id: matchId, bet, startTime: Date.now(), lastRedBallTime: 0,
    obstacles: createObstacles(), bullets: [], redBalls: [],
    p1: {
      id: p1Info.id, nick: p1Info.nick, side: 'left', color: '#2ecc71', isBot: false,
      x: 240, y: 240, angle: 0, hp: 70, ammo: 70, shotsFired: 0, lastShot: 0,
      shieldsLeft: 3, shieldHits: 0, shieldCooldownEnd: 0,
      ammoPack: null, lastAmmoSpawn: 0, targetPos: null
    },
    p2: {
      id: p2Info.id, nick: p2Info.nick, side: 'right', color: '#ff477e', isBot: !!p2Info.isBot,
      x: 560, y: 240, angle: Math.PI, hp: 70, ammo: 70, shotsFired: 0, lastShot: 0,
      shieldsLeft: 3, shieldHits: 0, shieldCooldownEnd: 0,
      ammoPack: null, lastAmmoSpawn: 0, targetPos: null, lastAiChange: 0
    }
  };

  matches[matchId] = match;
  io.to(p1Info.id).emit('matchStart', { side: 'left', opponent: p2Info.nick, bet });
  if (!p2Info.isBot) io.to(p2Info.id).emit('matchStart', { side: 'right', opponent: p1Info.nick, bet });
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
  if (!m.p2.isBot) io.to(m.p2.id).emit('matchEnd', { winner: winnerNick, userData: users[m.p2.nick] });
}

setInterval(() => {
  const now = Date.now();
  Object.values(matches).forEach(m => {
    const elapsedSec = (now - m.startTime) / 1000;

    // Sztuczna Inteligencja Bota (obraca się w stronę gracza, strzela i zbiera swoje paczki)
    if (m.p2.isBot) {
      const bot = m.p2;
      const target = m.p1;
      if (now - bot.lastAiChange > 1100) {
        bot.lastAiChange = now;
        if (bot.ammoPack) {
          bot.targetPos = { x: bot.ammoPack.x, y: bot.ammoPack.y };
        } else {
          bot.targetPos = {
            x: Math.max(60, Math.min(MAP_W - 60, target.x + (Math.random() - 0.5) * 320)),
            y: Math.max(60, Math.min(MAP_H - 60, target.y + (Math.random() - 0.5) * 260))
          };
        }
      }
      // Celowanie bota w stronę gracza
      bot.angle = Math.atan2(target.y - bot.y, target.x - bot.x);
      fireBullet(m, bot);

      const incoming = m.bullets.some(b => b.owner === target.id && Math.hypot(b.x - bot.x, b.y - bot.y) < 130);
      if (incoming && bot.hp < 55) activateShield(bot);
    }

    // Czerwone kule: pierwsza po 3 min (180s), kolejne co 1 min (60s), max 3
    if (elapsedSec >= 180 && m.redBalls.length < 3) {
      if (m.redBalls.length === 0 || now - m.lastRedBallTime >= 60000) {
        m.lastRedBallTime = now;
        m.redBalls.push({
          x: MAP_W / 2, y: MAP_H / 2,
          vx: (Math.random() > 0.5 ? 1 : -1) * 1.6,
          vy: (Math.random() > 0.5 ? 1 : -1) * 1.6
        });
      }
    }

    m.redBalls.forEach(b => {
      b.x += b.vx; b.y += b.vy;
      if (b.x < 16 || b.x > MAP_W - 16) b.vx *= -1;
      if (b.y < 16 || b.y > MAP_H - 16) b.vy *= -1;
    });

    // Ruch graczy (360 stopni w stronę wskazanego punktu lub kierunku)
    [m.p1, m.p2].forEach(p => {
      const enemy = p.id === m.p1.id ? m.p2 : m.p1;
      if (p.targetPos) {
        const dx = p.targetPos.x - p.x;
        const dy = p.targetPos.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 6) {
          p.angle = Math.atan2(dy, dx);
          const speed = 4.2;
          const nx = Math.max(22, Math.min(MAP_W - 22, p.x + Math.cos(p.angle) * speed));
          const ny = Math.max(22, Math.min(MAP_H - 22, p.y + Math.sin(p.angle) * speed));
          const hitObs = m.obstacles.some(o => o.hp > 0 && nx + 16 > o.x && nx - 16 < o.x + o.w && ny + 16 > o.y && ny - 16 < o.y + o.h);
          if (!hitObs) { p.x = nx; p.y = ny; }
        } else {
          p.targetPos = null;
        }
      } else if (!p.isBot) {
        // Automatyczne celowanie statku w stronę wroga, gdy gracz stoi w miejscu
        p.angle = Math.atan2(enemy.y - p.y, enemy.x - p.x);
      }

      // Własna amunicja +3 (po oddaniu 50 strzałów, nie częściej niż co 20s)
      if (p.shotsFired >= 50 && !p.ammoPack && now - p.lastAmmoSpawn >= 20000) {
        p.lastAmmoSpawn = now;
        p.ammoPack = {
          x: Math.floor(Math.random() * (MAP_W - 120)) + 60,
          y: Math.floor(Math.random() * (MAP_H - 120)) + 60
        };
      }

      if (p.ammoPack && Math.hypot(p.x - p.ammoPack.x, p.y - p.ammoPack.y) < 28) {
        p.ammo += 3; p.ammoPack = null; p.lastAmmoSpawn = now;
      }

      m.redBalls.forEach(b => {
        if (Math.hypot(p.x - b.x, p.y - b.y) < 24) {
          p.hp -= 1; b.x = MAP_W / 2; b.y = MAP_H / 2;
        }
      });
    });

    // Pociski  
    m.bullets = m.bullets.filter(b => {
      b.x += b.vx; b.y += b.vy;
      if (b.x < 0 || b.x > MAP_W || b.y < 0 || b.y > MAP_H) return false;

      for (let o of m.obstacles) {
        if (o.hp > 0 && b.x > o.x && b.x < o.x + o.w && b.y > o.y && b.y < o.y + o.h) {
          o.hp = Math.max(0, o.hp - 20);
          const scale = o.hp / 100;
          const oldW = o.w, oldH = o.h;
          o.w = o.origW * scale;
          o.h = o.origH * scale;
          o.x += (oldW - o.w) / 2;
          o.y += (oldH - o.h) / 2;
          return false;
        }
      }

      const target = b.owner === m.p1.id ? m.p2 : m.p1;
      if (Math.hypot(b.x - target.x, b.y - target.y) < 20) {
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
    if (!m.p2.isBot) io.to(m.p2.id).emit('state', state);
  });
}, 1000 / 30);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Serwer ENFRIN działa na porcie ' + PORT));

