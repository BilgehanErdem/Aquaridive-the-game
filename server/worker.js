// AquaDive multiplayer server: lobbies with an optional password.
// Players only share where they are (no chat). Cloudflare Worker + Durable Objects.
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
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'Access-Control-Allow-Methods': 'GET' } });
    if (u.pathname === '/lobbies') { const r = env.REG.get(env.REG.idFromName('reg')); const res = await r.fetch('https://reg/list'); return new Response(await res.text(), { headers: { ...cors, 'Content-Type': 'application/json' } }); }
    if (u.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426, headers: cors });
      const lobby = cleanLobby(u.searchParams.get('lobby'));
      const o = env.LOBBY.get(env.LOBBY.idFromName(lobby));
      const q = new URL('https://lobby/ws'); q.searchParams.set('lobby', lobby); q.searchParams.set('n', u.searchParams.get('n') || ''); q.searchParams.set('pw', (u.searchParams.get('pw') || '').slice(0, 32));
      return o.fetch(new Request(q, req));
    }
    return new Response('AquaDive multiplayer server', { headers: cors });
  }
};

export class Lobby {
  constructor(state, env) { this.env = env; this.p = new Map(); this.pw = null; this.name = DEF; this.next = 1; }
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
    const me = { id: 'p' + (this.next++), n: cleanName(u.searchParams.get('n')), st: null, last: 0, cnt: 0, win: 0 };
    this.p.set(ws, me);
    this.send(ws, { t: 'hi', id: me.id, lobby: this.name, locked: !!this.pw, players: [...this.p.values()].filter(x => x !== me).map(x => ({ id: x.id, n: x.n, st: x.st })) });
    this.all({ t: 'j', id: me.id, n: me.n }, ws);
    this.report();
    ws.addEventListener('message', ev => {
      const now = Date.now(); if (now - me.win > 1000) { me.win = now; me.cnt = 0; } if (++me.cnt > 20) return;
      if (typeof ev.data !== 'string' || ev.data.length > 400) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m && m.t === 's' && m.st) { const s = m.st; me.st = { a: num(s.a, 0, 50) | 0, x: num(s.x, -1e4, 1e4), y: num(s.y, -1e6, 50), z: num(s.z, -1e4, 1e4), r: num(s.r, -100, 100), b: s.b ? 1 : 0 }; this.all({ t: 's', id: me.id, st: me.st }, ws); }
    });
    const bye = () => { if (!this.p.has(ws)) return; this.p.delete(ws); this.all({ t: 'l', id: me.id }); if (!this.p.size) this.pw = null; this.report(); };
    ws.addEventListener('close', bye); ws.addEventListener('error', bye);
    return new Response(null, { status: 101, webSocket: c });
  }
}

export class Registry {
  constructor(state) { this.l = new Map(); }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/set') { const m = await req.json(); if (m.count > 0) this.l.set(m.name, { name: m.name, count: m.count, locked: !!m.locked, t: Date.now() }); else this.l.delete(m.name); return new Response('ok'); }
    const now = Date.now(); const out = [...this.l.values()].filter(x => now - x.t < 6 * 3600e3).sort((a, b) => b.count - a.count).slice(0, 30).map(({ name, count, locked }) => ({ name, count, locked }));
    if (!out.some(x => x.name === DEF)) out.unshift({ name: DEF, count: 0, locked: false });
    return new Response(JSON.stringify(out));
  }
}
