// AquaDive multiplayer server: lobbies with an optional password.
// Players share where they are (no chat). Private lobbies also share one pot of team coins. Cloudflare Worker + Durable Objects.
const MAXP = 16, DEF = 'ocean';
const BAD = ['fuck','shit','bitch','dick','cock','pussy','cunt','nigg','fag','sex','porn','penis','vagina','boob','slut','whore','rape','nazi','hitler'];
const cleanName = v => { let n = String(v || '').replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, 16); const l = n.toLowerCase().replace(/ /g, ''); if (!n || BAD.some(b => l.includes(b))) n = 'Diver'; return n; };
const cleanLobby = v => { let n = String(v || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().replace(/ +/g, ' ').slice(0, 20); const l = n.replace(/ /g, ''); if (!n || BAD.some(b => l.includes(b))) n = DEF; return n; };
const num = (v, lo, hi) => { v = +v; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 100) / 100)) : 0; };
const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
async function sha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST' } });
    if (u.pathname === '/lobbies') { const r = env.REG.get(env.REG.idFromName('reg')); const res = await r.fetch('https://reg/list'); return new Response(await res.text(), { headers: { ...cors, 'Content-Type': 'application/json' } }); }
    if (u.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426, headers: cors });
      const lobby = cleanLobby(u.searchParams.get('lobby'));
      const o = env.LOBBY.get(env.LOBBY.idFromName(lobby));
      const q = new URL('https://lobby/ws'); q.searchParams.set('lobby', lobby); q.searchParams.set('n', u.searchParams.get('n') || ''); q.searchParams.set('pw', (u.searchParams.get('pw') || '').slice(0, 32)); q.searchParams.set('c', u.searchParams.get('c') || '0');
      return o.fetch(new Request(q, req));
    }
    if (u.pathname === '/feedback' && req.method === 'POST') {
      // Feedback from the game's 💬 button, kept in a list the owner reads at /inbox?key=...
      let m = {}; try { m = JSON.parse((await req.text()).slice(0, 6000)); } catch (e) {}
      const t = String(m.t || '').trim().slice(0, 1500); if (!t) return new Response('empty', { status: 400, headers: cors });
      const ip = await sha((req.headers.get('CF-Connecting-IP') || '') + 'fb');
      const r = env.REG.get(env.REG.idFromName('reg'));
      const res = await r.fetch('https://reg/fb', { method: 'POST', body: JSON.stringify({ ip: ip.slice(0, 16), k: String(m.k || '').slice(0, 20), n: String(m.n || '').slice(0, 20), t, i: String(m.i || '').slice(0, 600), at: Date.now() }) });
      return new Response(res.ok ? 'ok' : 'slow down', { status: res.status, headers: cors });
    }
    if (u.pathname === '/inbox') {
      if (!env.INBOX_KEY || u.searchParams.get('key') !== env.INBOX_KEY) return new Response('Not found', { status: 404 });
      const r = env.REG.get(env.REG.idFromName('reg')); const list = await (await r.fetch('https://reg/fbl')).json();
      const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      const rows = list.map(f => `<div class="f"><b>${esc(f.k)}</b> ${f.n ? 'from <b>' + esc(f.n) + '</b>' : ''} <small>${new Date(f.at).toLocaleString('en-CA', { timeZone: 'America/Toronto' })}</small><p>${esc(f.t)}</p><small>${esc(f.i)}</small></div>`).join('') || '<p>No feedback yet.</p>';
      return new Response(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AquaDive feedback</title><style>body{font:16px system-ui;background:#0b2236;color:#fff;max-width:760px;margin:20px auto;padding:0 12px}.f{background:#16405e;border-radius:12px;padding:12px;margin:10px 0}p{white-space:pre-wrap;font-size:18px}small{opacity:.7}</style><h1>💬 AquaDive feedback (${list.length})</h1>${rows}`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    if (u.pathname === '/' || u.pathname === '/play') {
      // The game itself, straight from the newest version on GitHub.
      const r = await fetch('https://raw.githubusercontent.com/BilgehanErdem/Aquaridive-the-game/main/index.html', { cf: { cacheTtl: 60 } });
      if (!r.ok) return new Response('The game could not load. Try again in a minute.', { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      return new Response(r.body, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' } });
    }
    return new Response('AquaDive multiplayer server', { headers: cors });
  }
};

export class Lobby {
  constructor(state, env) { this.state = state; this.env = env; this.coins = null; this.ck = ''; this.p = new Map(); this.pw = null; this.name = DEF; this.next = 1; }
  async report() { try { const r = this.env.REG.get(this.env.REG.idFromName('reg')); await r.fetch('https://reg/set', { method: 'POST', body: JSON.stringify({ name: this.name, count: this.p.size, locked: !!this.pw }) }); } catch (e) {} }
  send(ws, m) { try { ws.send(JSON.stringify(m)); } catch (e) {} }
  all(m, except) { const s = JSON.stringify(m); for (const [ws] of this.p) if (ws !== except) { try { ws.send(s); } catch (e) {} } }
  async fetch(req) {
    const u = new URL(req.url); this.name = u.searchParams.get('lobby') || DEF;
    const pair = new WebSocketPair(); const [c, ws] = Object.values(pair); ws.accept();
    const pw = u.searchParams.get('pw') || '';
    if (this.p.size === 0) this.pw = (pw && this.name !== DEF) ? await sha(this.name + '|' + pw) : null;
    if (this.pw && (await sha(this.name + '|' + pw)) !== this.pw) { this.send(ws, { t: 'err', e: 'pw' }); ws.close(4001, 'pw'); return new Response(null, { status: 101, webSocket: c }); }
    if (this.p.size >= MAXP) { this.send(ws, { t: 'err', e: 'full' }); ws.close(4002, 'full'); return new Response(null, { status: 101, webSocket: c }); }
    if (this.name !== DEF) {
      const ck = 'c:' + (this.pw || 'open');
      if (this.coins === null || this.ck !== ck) { this.ck = ck; let v = await this.state.storage.get(ck); if (typeof v !== 'number' || !Number.isFinite(v)) { v = Math.max(0, +u.searchParams.get('c') || 0); if (!Number.isFinite(v)) v = 0; await this.state.storage.put(ck, v); } this.coins = v; }
    }
    const me = { id: 'p' + (this.next++), n: cleanName(u.searchParams.get('n')), st: null, last: 0, cnt: 0, win: 0 };
    this.p.set(ws, me);
    this.send(ws, { t: 'hi', id: me.id, lobby: this.name, locked: !!this.pw, players: [...this.p.values()].filter(x => x !== me).map(x => ({ id: x.id, n: x.n, st: x.st })) });
    if (this.coins !== null && this.name !== DEF) this.send(ws, { t: 'c', v: this.coins });
    this.all({ t: 'j', id: me.id, n: me.n }, ws);
    this.report();
    ws.addEventListener('message', ev => {
      const now = Date.now(); if (now - me.win > 1000) { me.win = now; me.cnt = 0; } if (++me.cnt > 40) return;
      if (typeof ev.data !== 'string' || ev.data.length > 8000) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m && m.t !== 'f' && ev.data.length > 400) return;
      if (m && m.t === 's' && m.st) { const s = m.st; me.st = { a: num(s.a, 0, 50) | 0, x: num(s.x, -1e4, 1e4), y: num(s.y, -1e6, 50), z: num(s.z, -1e4, 1e4), r: num(s.r, -100, 100), b: s.b ? 1 : 0, k: String(s.k || '').replace(/[^a-z0-9]/g, '').slice(0, 12) }; this.all({ t: 's', id: me.id, st: me.st }, ws); }
      else if (m && m.t === 'f' && m.fx && typeof m.fx === 'object' && this.name !== DEF) { this.all({ t: 'f', id: me.id, fx: m.fx }, ws); }
      else if (m && m.t === 'c' && this.coins !== null && this.name !== DEF) { const d = +m.d; if (!Number.isFinite(d) || d === 0) return; this.coins = Math.max(0, this.coins + d); if (!Number.isFinite(this.coins)) this.coins = 0; this.state.storage.put(this.ck, this.coins); this.all({ t: 'c', v: this.coins }); }
    });
    const bye = () => { if (!this.p.has(ws)) return; this.p.delete(ws); this.all({ t: 'l', id: me.id }); if (!this.p.size) { this.pw = null; this.coins = null; } this.report(); };
    ws.addEventListener('close', bye); ws.addEventListener('error', bye);
    return new Response(null, { status: 101, webSocket: c });
  }
}

export class Registry {
  constructor(state) { this.state = state; this.l = new Map(); this.rate = new Map(); }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/fb') {
      const m = await req.json(), now = Date.now(); const h = (this.rate.get(m.ip) || []).filter(t => now - t < 600e3);
      if (h.length >= 5) return new Response('slow down', { status: 429 }); h.push(now); this.rate.set(m.ip, h);
      delete m.ip; const list = (await this.state.storage.get('fb')) || []; list.unshift(m); await this.state.storage.put('fb', list.slice(0, 300)); return new Response('ok');
    }
    if (u.pathname === '/fbl') return new Response(JSON.stringify((await this.state.storage.get('fb')) || []));
    if (u.pathname === '/set') { const m = await req.json(); if (m.count > 0) this.l.set(m.name, { name: m.name, count: m.count, locked: !!m.locked, t: Date.now() }); else this.l.delete(m.name); return new Response('ok'); }
    const now = Date.now(); const out = [...this.l.values()].filter(x => now - x.t < 6 * 3600e3).sort((a, b) => b.count - a.count).slice(0, 30).map(({ name, count, locked }) => ({ name, count, locked }));
    if (!out.some(x => x.name === DEF)) out.unshift({ name: DEF, count: 0, locked: false });
    return new Response(JSON.stringify(out));
  }
}
