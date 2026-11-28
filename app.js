function getProxyBase() {
  const hashMatch = (location.hash || "").match(/proxy=([^&]+)/);
  if (hashMatch) window._memProxyBase = decodeURIComponent(hashMatch[1]).trim().replace(/\/+$/, "");
  if (window._memProxyBase) return window._memProxyBase;
  if (!location.hostname.includes("jsdelivr.net") && location.protocol !== "about:" && location.protocol !== "data:") return "";
  let b = "";
  try { b = (localStorage.getItem("arcade_proxy_base") || "").trim().replace(/\/+$/, ""); } catch {}
  if (!b) {
    b = (prompt("Enter your homelab or custom proxy URL (e.g. https://homeassistant.tail...ts.net):") || "").trim().replace(/\/+$/, "");
    if (b) { window._memProxyBase = b; try { localStorage.setItem("arcade_proxy_base", b); } catch {} }
  }
  return b;
}
window.setArcadeProxy = (u) => {
  const clean = String(u || "").trim().replace(/\/+$/, "");
  window._memProxyBase = clean;
  try { localStorage.setItem("arcade_proxy_base", clean); } catch {}
};
async function fetchWithByteProgress(urls, onProgress) {
  const list = Array.isArray(urls) ? urls : [urls];
  const t0 = performance.now();
  let knownTotal = 0;
  let loadedTotal = 0;
  const sizes = new Array(list.length).fill(0);
  await Promise.all(list.map(async (u, idx) => {
    try {
      const h = await fetch(u, { method: "HEAD", cache: "no-store" });
      const sz = Number(h.headers.get("X-Uncompressed-Size") || h.headers.get("Content-Length") || 0);
      if (sz > 0) { sizes[idx] = sz; knownTotal += sz; }
    } catch {}
  }));
  const responses = [];
  for (let i = 0; i < list.length; i++) {
    const url = list[i];
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
    const hdrSize = Number(res.headers.get("X-Uncompressed-Size") || res.headers.get("Content-Length") || 0);
    if (!sizes[i] && hdrSize > 0) { sizes[i] = hdrSize; knownTotal += hdrSize; }
    if (!res.body || !res.body.getReader) {
      const buf = await res.arrayBuffer();
      loadedTotal += buf.byteLength;
      if (!sizes[i]) knownTotal += buf.byteLength;
      const sec = Math.max(0.05, (performance.now() - t0) / 1000);
      onProgress?.({ loaded: loadedTotal, total: Math.max(knownTotal, loadedTotal), pct: Math.min(99, Math.round((loadedTotal / Math.max(knownTotal, loadedTotal, 1)) * 100)), speedBps: loadedTotal / sec });
      responses.push({ url, response: new Response(buf, { status: res.status, statusText: res.statusText, headers: res.headers }) });
      continue;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let fileLoaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      fileLoaded += value.byteLength;
      loadedTotal += value.byteLength;
      const effectiveTotal = knownTotal > 0 ? Math.max(knownTotal, loadedTotal) : 0;
      const pct = effectiveTotal > 0 ? Math.min(99, Math.round((loadedTotal / effectiveTotal) * 100)) : Math.min(95, Math.round(100 * (1 - Math.exp(-loadedTotal / 4194304))));
      const sec = Math.max(0.05, (performance.now() - t0) / 1000);
      onProgress?.({ loaded: loadedTotal, total: effectiveTotal, pct, speedBps: loadedTotal / sec });
    }
    if (!sizes[i]) { sizes[i] = fileLoaded; knownTotal += fileLoaded; }
    responses.push({ url, response: new Response(new Blob(chunks), { status: res.status, statusText: res.statusText, headers: res.headers }) });
  }
  const finalSec = Math.max(0.05, (performance.now() - t0) / 1000);
  onProgress?.({ loaded: loadedTotal, total: Math.max(knownTotal, loadedTotal), pct: 100, speedBps: loadedTotal / finalSec });
  return responses;
}
function formatTransferStats({ loaded, total, pct, speedBps }) {
  const mbLoaded = (loaded / 1048576).toFixed(1);
  const mbTotal = total > 0 ? " / " + (total / 1048576).toFixed(1) + " MB" : " MB";
  const mbps = (speedBps / 1048576).toFixed(1);
  return pct + "% (" + mbLoaded + mbTotal + " • " + mbps + " MB/s)";
}

const DB_NAME = "ArcadeVault";
const DB_VERSION = 3;
const GAMES_STORE = "games";
const SESSION_STORE = "session";
const SECRET_CODE = "231211";
const RUFFLE_HINTS = ["happy-wheels", "bloons-td-5", "breaking-the-bank", "hanger-2", "ragdoll-archers"];
const EMU_EXT_MAP = {
  gba: "gba", gb: "gb", gbc: "gbc", nes: "nes",
  sfc: "snes", smc: "snes", md: "segaMD", gen: "segaMD",
  z64: "n64", n64: "n64", v64: "n64", nds: "nds",
  iso: "psx", bin: "psx", cue: "psx"
};

let calcExpr = "";
let sessionKey = null;
let allGames = [];
let activeFilter = "ALL";
let featuredIdx = 0;
let activeBlobUrl = null;
let activeAbort = null;
let activeToken = 0;
let activeCardRefs = null;
let activeSessionGame = null;
let activeSessionStart = 0;
let lastPanicTap = 0;
let genesisLayout = false;
let ffActive = false;

const isUvProxy = () => Boolean(window.__uv || window.__uv$location || location.pathname.includes("/uv/service/") || location.search.includes("_cpo=") || location.pathname.includes("/_cpo"));
const relUrl = (p) => new URL(String(p || "").replace(/^\/+/g, ""), document.baseURI).href;
if (!isUvProxy() && !location.hostname.includes("jsdelivr.net") && "serviceWorker" in navigator) {
  navigator.serviceWorker.register(relUrl("sw.js")).catch(() => {});
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1) + " " + units[idx];
}

function formatPlaytime(sec) {
  const s = Number(sec || 0);
  if (s < 60) return s > 0 ? s + " SEC PLAYED" : "NEW TO LIBRARY";
  const mins = Math.floor(s / 60);
  if (mins < 60) return mins + " MIN PLAYED";
  return (mins / 60).toFixed(1) + " HRS PLAYED";
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GAMES_STORE)) db.createObjectStore(GAMES_STORE, { keyPath: "gameKey" });
      if (!db.objectStoreNames.contains(SESSION_STORE)) db.createObjectStore(SESSION_STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSession(username, keyHex) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, "readwrite");
    tx.objectStore(SESSION_STORE).put({ id: "active", username, keyHex, savedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadSession() {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, "readonly");
    const req = tx.objectStore(SESSION_STORE).get("active");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function getCachedGameHtml(gameKey) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, "readonly");
    const req = tx.objectStore(GAMES_STORE).get(gameKey);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function cacheGameHtml(gameKey, html) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, "readwrite");
    tx.objectStore(GAMES_STORE).put({ gameKey, html, savedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteCachedGameHtml(gameKey) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, "readwrite");
    tx.objectStore(GAMES_STORE).delete(gameKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearAllIndexedDbGames() {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, "readwrite");
    tx.objectStore(GAMES_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function updateStorageMeter() {
  const el = document.getElementById("storage-meter");
  if (!el) return;
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      el.textContent = "Browser Vault: " + formatBytes(est.usage || 0) + " / " + formatBytes(est.quota || 0);
      return;
    } catch {}
  }
  el.textContent = "Offline IndexedDB + Service Worker ready";
}

async function deriveAesKey(secret, saltHex) {
  const enc = new TextEncoder();
  const salt = new Uint8Array(saltHex.match(/.{1,2}/g).map((b) => parseInt(b, 16)));
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function decryptChallengePayload(secret, challengeKey, saltHex) {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    return decryptChallengeFallback(secret, challengeKey, saltHex);
  }
  const key = await deriveAesKey(secret, saltHex);
  const parts = challengeKey.split(":");
  if (parts.length !== 2) return null;
  const iv = Uint8Array.from(atob(parts[0]), (c) => c.charCodeAt(0));
  const cipher = Uint8Array.from(atob(parts[1]), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  return new TextDecoder().decode(plain);
}


// Pure-JS PBKDF2-HMAC-SHA256 + AES-256-GCM fallback for non-secure HTTP IP origins
function _u32(n) { return n >>> 0; }
function _rotr(x, n) { return _u32((x >>> n) | (x << (32 - n))); }

function _sha256(msgBytes) {
  const K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];
  const bitLen = msgBytes.length * 8;
  const padLen = (((msgBytes.length + 9 + 63) / 64) | 0) * 64;
  const buf = new Uint8Array(padLen);
  buf.set(msgBytes);
  buf[msgBytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padLen - 4, _u32(bitLen), false);

  let H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const W = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = _u32(_rotr(W[i-15], 7) ^ _rotr(W[i-15], 18) ^ (W[i-15] >>> 3));
      const s1 = _u32(_rotr(W[i-2], 17) ^ _rotr(W[i-2], 19) ^ (W[i-2] >>> 10));
      W[i] = _u32(W[i-16] + s0 + W[i-7] + s1);
    }
    let [a,b,c,d,e,f,g,h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = _u32(_rotr(e, 6) ^ _rotr(e, 11) ^ _rotr(e, 25));
      const ch = _u32((e & f) ^ ((~e) & g));
      const t1 = _u32(h + S1 + ch + K[i] + W[i]);
      const S0 = _u32(_rotr(a, 2) ^ _rotr(a, 13) ^ _rotr(a, 22));
      const maj = _u32((a & b) ^ (a & c) ^ (b & c));
      const t2 = _u32(S0 + maj);
      h = g; g = f; f = e; e = _u32(d + t1);
      d = c; c = b; b = a; a = _u32(t1 + t2);
    }
    H = [_u32(H[0]+a),_u32(H[1]+b),_u32(H[2]+c),_u32(H[3]+d),_u32(H[4]+e),_u32(H[5]+f),_u32(H[6]+g),_u32(H[7]+h)];
  }
  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, H[i], false);
  return out;
}

function _hmacSha256(keyBytes, dataBytes) {
  let k = keyBytes;
  if (k.length > 64) k = _sha256(k);
  const ipad = new Uint8Array(64).fill(0x36);
  const opad = new Uint8Array(64).fill(0x5c);
  for (let i = 0; i < k.length; i++) { ipad[i] ^= k[i]; opad[i] ^= k[i]; }
  const inner = new Uint8Array(64 + dataBytes.length);
  inner.set(ipad); inner.set(dataBytes, 64);
  const innerHash = _sha256(inner);
  const outer = new Uint8Array(64 + 32);
  outer.set(opad); outer.set(innerHash, 64);
  return _sha256(outer);
}

function _pbkdf2Sha256(passBytes, saltBytes, iterations, dkLen) {
  const hLen = 32;
  const blocks = Math.ceil(dkLen / hLen);
  const out = new Uint8Array(blocks * hLen);
  for (let block = 1; block <= blocks; block++) {
    const msg = new Uint8Array(saltBytes.length + 4);
    msg.set(saltBytes);
    new DataView(msg.buffer).setUint32(saltBytes.length, block, false);
    let u = _hmacSha256(passBytes, msg);
    const t = new Uint8Array(u);
    for (let iter = 1; iter < iterations; iter++) {
      u = _hmacSha256(passBytes, u);
      for (let i = 0; i < hLen; i++) t[i] ^= u[i];
    }
    out.set(t, (block - 1) * hLen);
  }
  return out.slice(0, dkLen);
}

function _gfMul(x, y) {
  let z = [0, 0, 0, 0];
  let v = x.slice();
  for (let i = 0; i < 128; i++) {
    const bit = (y[i >> 3] >>> (7 - (i & 7))) & 1;
    if (bit) for (let j = 0; j < 4; j++) z[j] ^= v[j];
    const lsb = v[3] & 1;
    for (let j = 3; j > 0; j--) v[j] = ((v[j] >>> 1) | ((v[j - 1] & 1) << 31)) >>> 0;
    v[0] = (v[0] >>> 1) >>> 0;
    if (lsb) v[0] ^= 0xe1000000;
  }
  return _wordsToBytes(z);
}

function _bytesToWords(b) {
  const w = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) w[i] = ((b[i*4]<<24)|(b[i*4+1]<<16)|(b[i*4+2]<<8)|b[i*4+3]) >>> 0;
  return w;
}

function _wordsToBytes(w) {
  const b = new Uint8Array(16);
  for (let i = 0; i < 4; i++) { b[i*4]=(w[i]>>>24)&0xff; b[i*4+1]=(w[i]>>>16)&0xff; b[i*4+2]=(w[i]>>>8)&0xff; b[i*4+3]=w[i]&0xff; }
  return b;
}

function _ghash(H, ctBytes) {
  let y = new Uint8Array(16);
  const hWords = _bytesToWords(H);
  const blocks = Math.ceil(ctBytes.length / 16);
  for (let i = 0; i < blocks; i++) {
    const blk = new Uint8Array(16);
    blk.set(ctBytes.subarray(i * 16, Math.min(ctBytes.length, (i + 1) * 16)));
    for (let j = 0; j < 16; j++) y[j] ^= blk[j];
    y = _gfMul(hWords, y);
  }
  const lenBlk = new Uint8Array(16);
  const dv = new DataView(lenBlk.buffer);
  dv.setBigUint64(8, BigInt(ctBytes.length * 8), false);
  for (let j = 0; j < 16; j++) y[j] ^= lenBlk[j];
  return _gfMul(hWords, y);
}

// AES-256 CTR block cipher helper (using WebCrypto if present, else pure-JS AES-256)
const _SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
]);
const _RCON = [0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36];
function _xtime(a) { return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff; }
function _mul(a, b) {
  let res = 0, aa = a, bb = b;
  while (bb > 0) { if (bb & 1) res ^= aa; aa = _xtime(aa); bb >>>= 1; }
  return res;
}
function _expandKey256(key) {
  const w = new Uint8Array(240);
  w.set(key);
  let rconIdx = 0;
  for (let i = 32; i < 240; i += 4) {
    let t = [w[i-4], w[i-3], w[i-2], w[i-1]];
    if (i % 32 === 0) {
      t = [_SBOX[t[1]] ^ _RCON[rconIdx++], _SBOX[t[2]], _SBOX[t[3]], _SBOX[t[0]]];
    } else if (i % 32 === 16) {
      t = [_SBOX[t[0]], _SBOX[t[1]], _SBOX[t[2]], _SBOX[t[3]]];
    }
    for (let j = 0; j < 4; j++) w[i + j] = w[i - 32 + j] ^ t[j];
  }
  return w;
}
function _aes256EncryptBlock(inBlk, rk) {
  const s = new Uint8Array(inBlk);
  const addRoundKey = (rnd) => {
    const off = rnd * 16;
    for (let i = 0; i < 16; i++) s[i] ^= rk[off + i];
  };
  addRoundKey(0);
  for (let rnd = 1; rnd <= 14; rnd++) {
    for (let i = 0; i < 16; i++) s[i] = _SBOX[s[i]];
    // shiftRows
    const t1 = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t1;
    const t2a = s[2], t2b = s[6]; s[2] = s[10]; s[6] = s[14]; s[10] = t2a; s[14] = t2b;
    const t3 = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t3;
    if (rnd < 14) {
      for (let c = 0; c < 4; c++) {
        const i = c * 4;
        const a0 = s[i], a1 = s[i+1], a2 = s[i+2], a3 = s[i+3];
        s[i]   = _mul(2,a0) ^ _mul(3,a1) ^ a2 ^ a3;
        s[i+1] = a0 ^ _mul(2,a1) ^ _mul(3,a2) ^ a3;
        s[i+2] = a0 ^ a1 ^ _mul(2,a2) ^ _mul(3,a3);
        s[i+3] = _mul(3,a0) ^ a1 ^ a2 ^ _mul(2,a3);
      }
    }
    addRoundKey(rnd);
  }
  return s;
}
function _inc32(blk) {
  const out = new Uint8Array(blk);
  for (let i = 15; i >= 12; i--) {
    out[i] = (out[i] + 1) & 0xff;
    if (out[i] !== 0) break;
  }
  return out;
}

async function decryptChallengeFallback(secret, challengeKey, saltHex) {
  const parts = String(challengeKey || "").split(":");
  if (parts.length !== 2) throw new Error("BAD_FORMAT");
  const iv = Uint8Array.from(atob(parts[0]), (c) => c.charCodeAt(0));
  const rawCt = Uint8Array.from(atob(parts[1]), (c) => c.charCodeAt(0));
  if (iv.length !== 12 || rawCt.length < 16) throw new Error("BAD_PARAMS");
  const saltBytes = Uint8Array.from(saltHex.match(/.{1,2}/g), (h) => parseInt(h, 16));
  const key = _pbkdf2Sha256(new TextEncoder().encode(secret), saltBytes, 100000, 32);
  const rk = _expandKey256(key);
  const hKey = _aes256EncryptBlock(new Uint8Array(16), rk);
  const j0 = new Uint8Array(16);
  j0.set(iv);
  j0[15] = 1;
  const tag = rawCt.slice(rawCt.length - 16);
  const ct = rawCt.slice(0, rawCt.length - 16);
  const sVal = _ghash(hKey, ct);
  const ek0 = _aes256EncryptBlock(j0, rk);
  for (let i = 0; i < 16; i++) {
    if ((sVal[i] ^ ek0[i]) !== tag[i]) throw new Error("AUTH_FAILED");
  }
  let ctr = _inc32(j0);
  const plain = new Uint8Array(ct.length);
  for (let off = 0; off < ct.length; off += 16) {
    const ks = _aes256EncryptBlock(ctr, rk);
    const n = Math.min(16, ct.length - off);
    for (let i = 0; i < n; i++) plain[off + i] = ct[off + i] ^ ks[i];
    ctr = _inc32(ctr);
  }
  return new TextDecoder().decode(plain);
}


function classifyGame(game) {
  const name = String(game.gameName || "").trim();
  const lower = name.toLowerCase();
  const dbType = String(game.type || "").toUpperCase();
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  if (dbType === "EMU" || EMU_EXT_MAP[ext]) {
    const core = EMU_EXT_MAP[ext] || "gba";
    return { category: "EMU", badge: core.toUpperCase(), url: relUrl("roms/" + name), core };
  }
  const url = (lower.endsWith(".html") || lower.endsWith(".htm")) ? relUrl("games/" + name.replaceAll(" ", "-")) : relUrl("games/" + name.replaceAll(" ", "-") + ".html");
  const isRuffle = dbType === "RUFFLE" || RUFFLE_HINTS.some((h) => lower.includes(h));
  return { category: isRuffle ? "RUFFLE" : "HTML", badge: isRuffle ? "RUFFLE" : "HTML5", url, core: null };
}

async function downloadHtmlWithProgress(url, onProgress, signal) {
  const CHUNK = 2 * 1024 * 1024;
  let offset = 0, total = 0;
  const parts = [];
  while (true) {
    const r = await fetch(url, { cache: "no-store", signal, headers: { Range: "bytes=" + offset + "-" + (offset + CHUNK - 1) } });
    if (r.status === 206) {
      const cr = r.headers.get("Content-Range") || "";
      const m = cr.match(/\/(\d+)/);
      total = Number(r.headers.get("X-Total-Size") || (m ? m[1] : 0));
      const buf = new Uint8Array(await r.arrayBuffer());
      parts.push(buf);
      offset += buf.byteLength;
      const pct = total > 0 ? Math.min(100, Math.round((offset / total) * 100)) : 50;
      onProgress(pct, offset, total, 0);
      if ((total > 0 && offset >= total) || buf.byteLength < CHUNK) {
        const merged = new Uint8Array(offset);
        let pos = 0;        for (const p of parts) { merged.set(p, pos); pos += p.byteLength; }
        return new TextDecoder().decode(merged);
      }
      continue;
    }
    if (!r.ok) throw new Error("HTTP " + r.status);
    const text = await r.text();
    onProgress(100, text.length, text.length, 0);
    return text;
  }
}

function cancelActiveDownload() {
  activeToken++;
  if (activeAbort) {
    try { activeAbort.abort(); } catch {}
    activeAbort = null;
  }
}

function resetActiveCardUi() {
  if (activeCardRefs?.btn) activeCardRefs.btn.disabled = false;
  activeCardRefs?.progWrap?.classList.add("hidden");
  activeCardRefs = null;
}

async function flushActivePlaytime() {
  if (!activeSessionGame || !activeSessionStart) return;
  const elapsed = Math.max(1, Math.round((Date.now() - activeSessionStart) / 1000));
  const target = activeSessionGame;
  activeSessionGame = null;
  activeSessionStart = 0;
  try {
    await fetch(relUrl("api/games/meta"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gameID: target.gameID, gameName: target.gameName, addPlaytimeSec: elapsed })
    });
  } catch {}
}

function closePlayer() {
  cancelActiveDownload();
  flushActivePlaytime();
  const stage = document.getElementById("player-stage");
  const frame = document.getElementById("game-frame");
  if (frame) {
    frame.removeAttribute("srcdoc");
    frame.src = "about:blank";
  }
  stage?.classList.add("hidden");
  resetActiveCardUi();
}

function triggerPanicMode() {
  closePlayer();
  window.syncSaves?.(true, true);
  document.getElementById("arcade-hub")?.classList.add("hidden");
  document.getElementById("auth-modal")?.classList.add("hidden");
  document.getElementById("calc-shell")?.classList.remove("hidden");
}

function handlePanicKey(key) {
  if (key === "Escape" || key === "`") {
    const hub = document.getElementById("arcade-hub");
    if (hub && !hub.classList.contains("hidden")) triggerPanicMode();
  }
}

window.addEventListener("message", (e) => {
  if (e.data && e.data.type === "ARCADE_PANIC_KEY") triggerPanicMode();
});

function setTouchOverlayVisible(show) {
  const ov = document.getElementById("touch-overlay");
  const btn = document.getElementById("toggle-touchpad-btn");
  if (!ov) return;
  ov.classList.toggle("hidden", !show);
  btn?.classList.toggle("active", show);
}

function toggleEmuButtons(isEmu) {
  ["emu-ff-btn", "emu-save-btn", "emu-load-btn"].forEach((id) => {
    document.getElementById(id)?.classList.toggle("hidden", !isEmu);
  });
}

async function launchGameInLocalIframe(game, cardRefs = null) {
  const stage = document.getElementById("player-stage");
  const frame = document.getElementById("game-frame");
  const titleEl = document.getElementById("player-title");
  const statusEl = document.getElementById("player-status");
  const progWrap = document.getElementById("player-progress-wrap");
  const progFill = document.getElementById("player-progress-fill");
  const progText = document.getElementById("player-progress-text");
  if (!stage || !frame) return;

  await flushActivePlaytime();
  cancelActiveDownload();
  const token = activeToken;
  const controller = new AbortController();
  activeAbort = controller;
  activeCardRefs = cardRefs;
  activeSessionGame = game;
  activeSessionStart = Date.now();
  ffActive = false;

  const gameKey = String(game.gameName || game.gameID);
  const info = classifyGame(game);
  const isTouchDevice = ("ontouchstart" in window) || (navigator.maxTouchPoints > 0);
  const hasGamepad = Boolean(navigator.getGamepads && Array.from(navigator.getGamepads()).some(Boolean));

  frame.removeAttribute("srcdoc");
  frame.src = "about:blank";
  frame.dataset.directUrl = info.url;
  stage.classList.remove("hidden");
  stage.scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (titleEl) titleEl.textContent = gameKey;
  if (progFill) progFill.style.width = "0%";
  if (cardRefs?.btn) cardRefs.btn.disabled = true;

  fetch(relUrl("api/games/request"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gameID: game.gameID, gameName: game.gameName })
  }).catch(() => {});

  if (info.category === "EMU") {
    progWrap?.classList.add("hidden");
    setTouchOverlayVisible(false);
    toggleEmuButtons(true);
    const emuSrc = relUrl("emulator/player.html") + "?rom=" + encodeURIComponent(info.url) + "&core=" + encodeURIComponent(info.core) + "&name=" + encodeURIComponent(gameKey);
    frame.src = emuSrc;
    if (statusEl) statusEl.textContent = "Running " + info.badge + " core (DualSense & touch ready)";
    activeAbort = null;
    resetActiveCardUi();
    updateStorageMeter();
    return;
  }

  toggleEmuButtons(false);
  setTouchOverlayVisible(isTouchDevice && !hasGamepad);
  if (statusEl) statusEl.textContent = "Checking browser vault...";
  let cached = await getCachedGameHtml(gameKey);
  if (token !== activeToken) return;

  if (!cached || !cached.html) {
    if (statusEl) statusEl.textContent = "Caching to browser vault...";
    progWrap?.classList.remove("hidden");
    cardRefs?.progWrap?.classList.remove("hidden");

    const updateProgress = (pct, received, total, waitSec = 0) => {
      if (token !== activeToken) return;
      const label = received === 0 && waitSec > 0        ? "Proxy buffering... " + waitSec + "s"        : (total > 0 ? pct + "% (" + formatBytes(received) + " / " + formatBytes(total) + ")" : pct + "% (" + formatBytes(received) + ")");
      if (progFill) progFill.style.width = pct + "%";
      if (progText) progText.textContent = label;
      if (cardRefs?.progFill) cardRefs.progFill.style.width = pct + "%";
      if (cardRefs?.progText) cardRefs.progText.textContent = label;
    };

    try {
      const htmlText = await downloadHtmlWithProgress(info.url, updateProgress, controller.signal);
      if (token !== activeToken) return;
      await cacheGameHtml(gameKey, htmlText);
      if (token !== activeToken) return;
      cached = { html: htmlText, savedAt: Date.now() };
    } catch (err) {
      if (err?.name === "AbortError" || token !== activeToken) return;
      if (statusEl) statusEl.textContent = "Failed to fetch " + info.url + " (" + err.message + ")";
      resetActiveCardUi();
      return;
    }
  } else {
    progWrap?.classList.add("hidden");
  }

  if (token !== activeToken) return;
  const baseTag = "<base href=" + JSON.stringify(new URL(info.url, location.href).href) + ">";
  const finalHtml = /<head[^>]*>/i.test(cached.html) ? cached.html.replace(/<head[^>]*>/i, (m) => m + baseTag) : baseTag + cached.html;
  frame.removeAttribute("src");
  frame.srcdoc = finalHtml;
  if (statusEl) statusEl.textContent = "Running locally in iframe (offline cached)";
  activeAbort = null;
  resetActiveCardUi();
  renderGamesList();
  updateStorageMeter();
}

async function toggleFavoriteGame(game) {
  const next = game.favorite ? 0 : 1;
  game.favorite = next;
  renderCarousel();
  renderGamesList();
  try {
    await fetch(relUrl("api/games/meta"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gameID: game.gameID, gameName: game.gameName, favorite: Boolean(next) })
    });
  } catch {}
}

function selectFeaturedIndex(idx) {
  if (!allGames.length) return;
  featuredIdx = ((idx % allGames.length) + allGames.length) % allGames.length;
  const g = allGames[featuredIdx];
  const info = classifyGame(g);
  const titleEl = document.getElementById("bpm-hero-title");
  const telEl = document.getElementById("bpm-hero-telemetry");
  const favBtn = document.getElementById("bpm-hero-fav");
  const bg = document.getElementById("bpm-ambient-bg");
  if (titleEl) titleEl.textContent = String(g.gameName || g.gameID);
  if (telEl) telEl.textContent = "▶ " + formatPlaytime(g.playtimeSec) + "  •  " + info.badge.toUpperCase() + "  •  PLAYS: " + (g.numOfRequest || 0);
  if (favBtn) {
    favBtn.classList.toggle("active", Boolean(g.favorite));
    favBtn.textContent = g.favorite ? "★ Favorited" : "☆ Favorite";
  }
  if (bg) {
    const hue = Array.from(String(g.gameName || "")).reduce((a, c, i) => a + c.charCodeAt(0) * (i + 1), 0) % 360;
    bg.style.background = "radial-gradient(circle at 26% 20%, hsla(" + hue + ", 75%, 38%, 0.34) 0%, rgba(15, 22, 33, 0.95) 52%, #0b0f15 100%)";
  }
  document.querySelectorAll(".bpm-capsule").forEach((el, i) => {
    const active = i === featuredIdx;
    el.classList.toggle("active", active);
    const img = el.querySelector("img");
    if (img) img.src = active ? (g.heroUrl || g.coverUrl || "") : (allGames[i].coverUrl || "");
    if (active) el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  });
}

function renderCarousel() {
  const rail = document.getElementById("bpm-carousel");
  if (!rail) return;
  rail.innerHTML = "";
  const featured = allGames.slice(0, 12);
  featured.forEach((g, idx) => {
    const info = classifyGame(g);
    const card = document.createElement("div");
    card.className = "bpm-capsule" + (idx === featuredIdx ? " active" : "");
    card.tabIndex = 0;

    const img = document.createElement("img");
    img.src = idx === featuredIdx ? (g.heroUrl || g.coverUrl || "") : (g.coverUrl || "");
    img.alt = String(g.gameName || "Game");
    img.loading = "lazy";

    const ribbon = document.createElement("div");
    ribbon.className = "bpm-ribbon" + (info.category === "EMU" ? " emu" : "");
    ribbon.textContent = g.favorite ? "FAVORITE" : info.category === "EMU" ? "EMULATED" : "HTML5";

    const glyph = document.createElement("span");
    glyph.className = "bpm-glyph";
    glyph.textContent = info.badge;

    const overlay = document.createElement("div");
    overlay.className = "bpm-capsule-overlay";
    const t = document.createElement("div");
    t.className = "bpm-capsule-title";
    t.textContent = String(g.gameName || g.gameID);
    overlay.append(t);

    card.append(img, ribbon, glyph, overlay);
    card.addEventListener("click", () => {
      if (featuredIdx === idx) launchGameInLocalIframe(g);
      else selectFeaturedIndex(idx);
    });
    rail.append(card);
  });
  if (featured.length) selectFeaturedIndex(Math.min(featuredIdx, featured.length - 1));
}

let activeGenre = "ALL";
function classifyGenre(game) {
  const raw = String(game.genre || "").trim().toUpperCase();
  if (["PLATFORMER","ACTION","ARCADE","STRATEGY","ADVENTURE"].includes(raw)) return raw;
  const n = String(game.gameName || game.gameID || "").toLowerCase();
  if (/sonic|mario|platform|jump/.test(n)) return "PLATFORMER";
  if (/ragdoll|happy-wheels|hanger|fight|shoot|archers/.test(n)) return "ACTION";
  if (/geometry|temple|run|dash|flappy|pac|tetris/.test(n)) return "ARCADE";
  if (/bloons|td|bitlife|sim|tycoon|chess|puzzle/.test(n)) return "STRATEGY";
  if (/bank|henry|escape|quest|rpg|zelda|pokemon/.test(n)) return "ADVENTURE";
  return "ARCADE";
}
function syncGenreTabs() {
  const counts = { ALL: allGames.length, PLATFORMER: 0, ACTION: 0, ARCADE: 0, STRATEGY: 0, ADVENTURE: 0 };
  for (const g of allGames) { const k = classifyGenre(g); counts[k] = (counts[k] || 0) + 1; }
  document.querySelectorAll(".genre-count").forEach((el) => { el.textContent = String(counts[el.dataset.count] ?? 0); });
  document.querySelectorAll(".genre-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.genre === activeGenre);
    if (!btn.dataset.bound) {
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => { activeGenre = btn.dataset.genre || "ALL"; syncGenreTabs(); renderGamesList(); });
    }
  });
}

async function renderGamesList() {
  const list = document.getElementById("games-list");
  if (!list) return;
  const query = (document.getElementById("game-search")?.value || "").trim().toLowerCase();
  list.innerHTML = "";

  for (const g of allGames) {
    const gameKey = String(g.gameName || g.gameID);
    const info = classifyGame(g);
    const cached = await getCachedGameHtml(gameKey);
    const isCached = Boolean(cached && cached.html);

    if (query && !gameKey.toLowerCase().includes(query)) continue;
    if (activeFilter === "CACHED" && !isCached) continue;
    if (activeFilter === "FAV" && !g.favorite) continue;
    if (!["ALL", "CACHED", "FAV"].includes(activeFilter) && info.category !== activeFilter) continue;
    if (activeGenre !== "ALL" && classifyGenre(g) !== activeGenre) continue;

    const card = document.createElement("div");
    card.className = "bpm-shelf-card";

    const art = document.createElement("div");
    art.className = "bpm-shelf-art";
    const img = document.createElement("img");
    img.src = g.heroUrl || g.coverUrl || "";
    img.alt = gameKey;
    img.loading = "lazy";
    const tag = document.createElement("span");
    tag.className = "bpm-shelf-tag";
    tag.textContent = isCached ? "SAVED OFFLINE" : info.badge.toUpperCase();
    art.append(img, tag);
    art.onclick = () => launchGameInLocalIframe(g);

    const body = document.createElement("div");
    body.className = "bpm-shelf-body";
    const sub = document.createElement("p");
    sub.className = "bpm-shelf-sub";
    sub.textContent = formatPlaytime(g.playtimeSec) + " • PLAYS: " + (g.numOfRequest ?? 0);
    const title = document.createElement("h3");
    title.className = "bpm-shelf-title";
    title.textContent = gameKey;

    const cardProgWrap = document.createElement("div");
    cardProgWrap.className = "card-progress hidden";
    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = "progress-fill";
    track.append(fill);
    const pText = document.createElement("span");
    pText.className = "progress-text";
    pText.textContent = "0%";
    cardProgWrap.append(track, pText);

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const btn = document.createElement("button");
    btn.className = "play-btn";
    btn.textContent = isCached ? "Play Offline" : "Download";
    btn.onclick = () => launchGameInLocalIframe(g, { btn, progWrap: cardProgWrap, progFill: fill, progText: pText });

    const favBtn = document.createElement("button");
    favBtn.className = "icon-mini-btn" + (g.favorite ? " fav-on" : "");
    favBtn.type = "button";
    favBtn.textContent = g.favorite ? "★" : "☆";
    favBtn.title = "Favorite";
    favBtn.onclick = () => toggleFavoriteGame(g);
    actions.append(btn, favBtn);

    if (isCached) {
      const delBtn = document.createElement("button");
      delBtn.className = "del-cache-btn";
      delBtn.type = "button";
      delBtn.textContent = "Del";
      delBtn.onclick = async () => {
        await deleteCachedGameHtml(gameKey);
        if (document.getElementById("player-title")?.textContent === gameKey) closePlayer();
        syncGenreTabs();
  await renderGamesList();
        updateStorageMeter();
      };
      actions.append(delBtn);
    }

    body.append(sub, title, cardProgWrap, actions);
    card.append(art, body);
    list.append(card);
  }
}

async function loadGames() {
  const res = await fetch(relUrl("api/games")).then(r => r.ok ? r : fetch(relUrl("games.json")));
  const data = await res.json();
  allGames = data.games || [];
  if (typeof syncGenreTabs === "function") syncGenreTabs();
  const sub = document.getElementById("hub-subtitle");
  if (sub) sub.textContent = allGames.length + " TITLES";
  renderCarousel();
  await renderGamesList();
  updateStorageMeter();
}

function openArcadeHub() {
  document.getElementById("calc-shell")?.classList.add("hidden");
  document.getElementById("auth-modal")?.classList.add("hidden");
  document.getElementById("arcade-hub")?.classList.remove("hidden");
  loadGames();
  window.loadUserSettings?.();
  window.syncSaves?.(true, false);
}

function applyCalcToken(token, display) {
  if (!display) return;
  if (token === "C") {
    calcExpr = "";
    display.textContent = "0";
  } else if (token === "BACK") {
    calcExpr = calcExpr.slice(0, -1);
    display.textContent = calcExpr || "0";
  } else if (token === "=") {
    if (calcExpr === SECRET_CODE || calcExpr === "1337") {
      calcExpr = "";
      display.textContent = "0";
      const modal = document.getElementById("auth-modal");
      modal?.classList.remove("hidden");
      setTimeout(() => document.getElementById("auth-user")?.focus(), 0);
      return;
    }
    try {
      const safe = calcExpr.replace(/[^0-9+*/().\s-]/g, "");
      const val = Function("return (" + safe + ")")();
      calcExpr = String(val);
      display.textContent = calcExpr;
    } catch {
      calcExpr = "";
      display.textContent = "Error";
    }
  } else if (token) {
    calcExpr += token;
    display.textContent = calcExpr;
  }
}

function initCalculator() {
  const display = document.getElementById("calc-display");
  document.querySelectorAll(".calc-grid button").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.blur();
      applyCalcToken(btn.dataset.key, display);
    });
  });
  window.addEventListener("keydown", (e) => {
    const authModal = document.getElementById("auth-modal");
    if (authModal && !authModal.classList.contains("hidden")) {
      if (e.key === "Escape") authModal.classList.add("hidden");
      return;
    }
    const calcShell = document.getElementById("calc-shell");
    const calcTab = document.getElementById("tab-calc");
    if (!calcShell || calcShell.classList.contains("hidden")) return;
    if (!calcTab || calcTab.classList.contains("hidden")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[0-9.+*/()-]$/.test(e.key)) {
      applyCalcToken(e.key, display);
    } else if (e.key === "Enter" || e.key === "=") {
      e.preventDefault();
      applyCalcToken("=", display);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      applyCalcToken("BACK", display);
    } else if (e.key === "Escape" || e.key === "Delete" || e.key.toLowerCase() === "c") {
      applyCalcToken("C", display);
    }
  });
}

function initAuth() {
  const form = document.getElementById("auth-form");
  const status = document.getElementById("auth-status");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("auth-user").value.trim();
    const passphrase = document.getElementById("auth-pass").value;
    status.textContent = "Verifying...";
    try {
      let chRes = await fetch(relUrl("api/challenge"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username })
      }).catch(() => null);
      if (!chRes || !chRes.ok) {
        chRes = await fetch(relUrl("api/challenge") + "?username=" + encodeURIComponent(username), { cache: "no-store" });
      }
      const rawText = await chRes.text();
      let ch = {};
      try { ch = rawText ? JSON.parse(rawText) : {}; } catch { throw new Error("Server returned non-JSON (" + chRes.status + ")"); }
      if (!chRes.ok) throw new Error(ch.error || ("HTTP " + chRes.status));
      const verified = ch.salt && ch.challengekey
        ? await decryptChallengePayload(passphrase, ch.challengekey, ch.salt)
        : ch.challengekey;
      if (!verified) throw new Error("Invalid passphrase");
      sessionKey = verified;
      await saveSession(username, verified);
      status.textContent = "";
      openArcadeHub();
    } catch (err) {
      status.textContent = err?.message === "AUTH_FAILED" ? "Invalid passphrase" : (err?.message || "Invalid passphrase");
    }
  });
}

const SQL_DB = {
  Pupil: [
    { pupilID: "P01", name: "Ryan Ali", house: "Lomond", prelimMark: 88 },
    { pupilID: "P02", name: "Callum Reid", house: "Nevis", prelimMark: 74 },
    { pupilID: "P03", name: "Aisha Khan", house: "Lomond", prelimMark: 92 },
    { pupilID: "P04", name: "Lewis MacLeod", house: "Katrine", prelimMark: 61 },
    { pupilID: "P05", name: "Sophie Kerr", house: "Nevis", prelimMark: 79 }
  ],
  Subject: [
    { subjectCode: "C716", title: "Computing Science", level: "National 5", pupilID: "P01" },
    { subjectCode: "C710", title: "Business Management", level: "National 5", pupilID: "P01" },
    { subjectCode: "C716", title: "Computing Science", level: "National 5", pupilID: "P02" },
    { subjectCode: "C747", title: "Mathematics", level: "National 4", pupilID: "P04" },
    { subjectCode: "C716", title: "Computing Science", level: "National 5", pupilID: "P03" }
  ]
};

function runNat5Sql(rawSql) {
  const outEl = document.getElementById("sql-output");
  const stEl = document.getElementById("sql-status");
  if (!outEl) return;
  const q = rawSql.trim().replace(/;$/, "");
  let rows = [];
  if (/Subject/i.test(q) && /Pupil/i.test(q)) {
    for (const p of SQL_DB.Pupil) {
      for (const s of SQL_DB.Subject) {
        if (p.pupilID === s.pupilID) rows.push({ name: p.name, house: p.house, prelimMark: p.prelimMark, title: s.title, level: s.level });
      }
    }
    if (/National 5/i.test(q)) rows = rows.filter((r) => r.level === "National 5");
  } else if (/GROUP BY house/i.test(q)) {
    const groups = {};
    SQL_DB.Pupil.forEach((p) => {
      groups[p.house] = groups[p.house] || { house: p.house, pupils: 0, sum: 0 };
      groups[p.house].pupils++;
      groups[p.house].sum += p.prelimMark;
    });
    rows = Object.values(groups).map((g) => ({ house: g.house, pupils: g.pupils, avgMark: (g.sum / g.pupils).toFixed(1) }));
  } else {
    rows = [...SQL_DB.Pupil];
    const m = q.match(/prelimMark\s*>=\s*(\d+)/i);
    if (m) rows = rows.filter((r) => r.prelimMark >= Number(m[1]));
    if (/ORDER BY prelimMark DESC/i.test(q)) rows.sort((a, b) => b.prelimMark - a.prelimMark);
  }
  if (!rows.length) {
    outEl.innerHTML = "<p class='study-sub'>0 rows returned.</p>";
    if (stEl) stEl.textContent = "0 rows";
    return;
  }
  const cols = Object.keys(rows[0]);
  outEl.innerHTML = "<table class='sql-table'><thead><tr>" + cols.map((c) => "<th>" + c + "</th>").join("") + "</tr></thead><tbody>" +
    rows.map((r) => "<tr>" + cols.map((c) => "<td>" + r[c] + "</td>").join("") + "</tr>").join("") + "</tbody></table>";
  if (stEl) stEl.textContent = rows.length + " row(s) returned";
}

const MATHS_QUIZZES = [
  { title: "1. Fractions & Percentages", questions: [
    { q: "Increase £80 by 15%.", opts: ["£92", "£95", "£88", "£12"], ans: 0, exp: "15% of 80 = 12; 80 + 12 = £92." },
    { q: "What is 3/5 as a percentage?", opts: ["35%", "60%", "65%", "30%"], ans: 1, exp: "3 ÷ 5 = 0.6 = 60%." }
  ]},
  { title: "2. Linear Equations", questions: [
    { q: "Solve: 3x + 7 = 22", opts: ["x = 4", "x = 5", "x = 9.6", "x = 15"], ans: 1, exp: "3x = 15, so x = 5." },
    { q: "Expand: 4(2a - 3)", opts: ["8a - 3", "6a - 12", "8a - 12", "8a + 12"], ans: 2, exp: "4 × 2a = 8a and 4 × (-3) = -12." }
  ]},
  { title: "3. Pythagoras & Trig", questions: [
    { q: "Right triangle legs are 6 cm and 8 cm. Hypotenuse?", opts: ["10 cm", "14 cm", "48 cm", "100 cm"], ans: 0, exp: "√(36 + 64) = 10 cm." }
  ]}
];

function initStudyTools() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.add("hidden"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.tab)?.classList.remove("hidden");
    });
  });

  document.querySelectorAll(".sql-preset").forEach((b) => {
    b.addEventListener("click", () => {
      const inp = document.getElementById("sql-input");
      if (inp) inp.value = b.dataset.sql;
      runNat5Sql(b.dataset.sql);
    });
  });
  document.getElementById("sql-run-btn")?.addEventListener("click", () => runNat5Sql(document.getElementById("sql-input")?.value || ""));
  runNat5Sql(document.getElementById("sql-input")?.value || "");

  const scores = [64, 82, 45, 91, 78];
  let traceIdx = 0;
  let traceTotal = 0;
  const traceRows = [];
  const renderTrace = () => {
    const out = document.getElementById("trace-output");
    if (!out) return;
    out.innerHTML = "<table class='sql-table'><thead><tr><th>Step</th><th>index</th><th>scores(index)</th><th>Condition (>=70)</th><th>total</th></tr></thead><tbody>" +
      traceRows.map((r) => "<tr><td>" + r.step + "</td><td>" + r.idx + "</td><td>" + r.val + "</td><td>" + r.cond + "</td><td>" + r.tot + "</td></tr>").join("") + "</tbody></table>";
  };
  document.getElementById("trace-step-btn")?.addEventListener("click", () => {
    if (traceIdx >= scores.length) return;
    const val = scores[traceIdx];
    const cond = val >= 70;
    if (cond) traceTotal += val;
    traceRows.push({ step: traceIdx + 1, idx: traceIdx, val, cond: cond ? "TRUE" : "FALSE", tot: traceTotal });
    traceIdx++;
    renderTrace();
  });
  document.getElementById("trace-reset-btn")?.addEventListener("click", () => {
    traceIdx = 0; traceTotal = 0; traceRows.length = 0; renderTrace();
  });
  renderTrace();

  const calcMtg = () => {
    const price = Number(document.getElementById("mtg-price")?.value || 0);
    const deposit = Number(document.getElementById("mtg-deposit")?.value || 0);
    const rate = Number(document.getElementById("mtg-rate")?.value || 0);
    const years = Number(document.getElementById("mtg-years")?.value || 1);
    const principal = Math.max(0, price - deposit);
    const n = Math.max(1, years * 12);
    const r = rate / 100 / 12;
    const monthly = r === 0 ? principal / n : (principal * r) / (1 - Math.pow(1 + r, -n));
    const total = monthly * n;
    const interest = Math.max(0, total - principal);
    const fmt = (v) => "£" + v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (document.getElementById("mtg-monthly")) document.getElementById("mtg-monthly").textContent = fmt(monthly);
    if (document.getElementById("mtg-total")) document.getElementById("mtg-total").textContent = fmt(total);
    if (document.getElementById("mtg-interest")) document.getElementById("mtg-interest").textContent = fmt(interest);
  };
  document.getElementById("mtg-calc-btn")?.addEventListener("click", calcMtg);
  calcMtg();

  const decIn = document.getElementById("conv-dec");
  const binIn = document.getElementById("conv-bin");
  const hexIn = document.getElementById("conv-hex");
  const bitsEl = document.getElementById("conv-bits");
  const syncBase = (val, source) => {
    if (!Number.isFinite(val) || val < 0) return;
    const n = Math.floor(val);
    const binStr = n.toString(2);
    if (source !== "dec" && decIn) decIn.value = String(n);
    if (source !== "bin" && binIn) binIn.value = binStr.padStart(Math.max(8, Math.ceil(binStr.length / 4) * 4), "0");
    if (source !== "hex" && hexIn) hexIn.value = n.toString(16).toUpperCase();
    if (bitsEl) bitsEl.textContent = "Bit length: " + binStr.length + " bits (" + Math.ceil(binStr.length / 8) + " byte" + (binStr.length > 8 ? "s" : "") + ")";
  };
  decIn?.addEventListener("input", () => syncBase(parseInt(decIn.value.trim(), 10), "dec"));
  binIn?.addEventListener("input", () => syncBase(parseInt(binIn.value.replace(/[^01]/g, ""), 2), "bin"));
  hexIn?.addEventListener("input", () => syncBase(parseInt(hexIn.value.replace(/[^0-9a-fA-F]/g, ""), 16), "hex"));

  const topicBar = document.getElementById("quiz-topic-bar");
  const qList = document.getElementById("quiz-questions");
  const scoreBadge = document.getElementById("quiz-score-badge");
  let currentTopicIdx = 0, correctCount = 0, answeredCount = 0;
  const renderTopic = (idx) => {
    currentTopicIdx = idx;
    if (!topicBar || !qList) return;
    topicBar.querySelectorAll(".topic-pill").forEach((p, i) => p.classList.toggle("active", i === idx));
    qList.innerHTML = "";
    MATHS_QUIZZES[idx].questions.forEach((item, qi) => {
      const box = document.createElement("div");
      box.className = "quiz-item";
      const qTitle = document.createElement("p");
      qTitle.className = "quiz-q";
      qTitle.textContent = (qi + 1) + ". " + item.q;
      const optsWrap = document.createElement("div");
      optsWrap.className = "quiz-opts";
      const expEl = document.createElement("p");
      expEl.className = "quiz-exp hidden";
      expEl.textContent = "Working: " + item.exp;
      let done = false;
      item.opts.forEach((optText, oi) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "quiz-opt";
        b.textContent = optText;
        b.onclick = () => {
          if (done) return;
          done = true; answeredCount++;
          if (oi === item.ans) { correctCount++; b.classList.add("correct"); }
          else { b.classList.add("wrong"); optsWrap.children[item.ans]?.classList.add("correct"); }
          expEl.classList.remove("hidden");
          if (scoreBadge) scoreBadge.textContent = "Score: " + correctCount + " / " + answeredCount;
        };
        optsWrap.append(b);
      });
      box.append(qTitle, optsWrap, expEl);
      qList.append(box);
    });
  };
  if (topicBar) {
    topicBar.innerHTML = "";
    MATHS_QUIZZES.forEach((quiz, idx) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "topic-pill" + (idx === 0 ? " active" : "");
      pill.textContent = quiz.title;
      pill.onclick = () => renderTopic(idx);
      topicBar.append(pill);
    });
    renderTopic(0);
  }
  document.getElementById("quiz-retry-btn")?.addEventListener("click", () => renderTopic(currentTopicIdx));
  document.getElementById("lock-hub-btn")?.addEventListener("click", triggerPanicMode);
}

function initVirtualTouchpad() {
  const CODE_TO_KEY = {
    ArrowUp: ["ArrowUp", 38], ArrowDown: ["ArrowDown", 40], ArrowLeft: ["ArrowLeft", 37], ArrowRight: ["ArrowRight", 39],
    KeyW: ["w", 87], KeyA: ["a", 65], KeyS: ["s", 83], KeyD: ["d", 68],
    Space: [" ", 32], KeyZ: ["z", 90], KeyX: ["x", 88], KeyC: ["c", 67], KeyR: ["r", 82],
    ShiftLeft: ["Shift", 16], Enter: ["Enter", 13]
  };
  const sendKey = (code, type) => {
    const frame = document.getElementById("game-frame");
    const [key, keyCode] = CODE_TO_KEY[code] || [code, 0];
    const targets = [];
    try {
      if (frame?.contentWindow) {
        targets.push(frame.contentWindow);
        // Also send postMessage for emulated player frames
        frame.contentWindow.postMessage({ type: "SIMULATE_KEY", eventType: type, key, code, keyCode }, "*");
      }
      if (frame?.contentDocument) targets.push(frame.contentDocument);
    } catch {}
    targets.push(document, window);
    const calcVisible = !document.getElementById("calc-shell")?.classList.contains("hidden");
    const playerVisible = !document.getElementById("player-stage")?.classList.contains("hidden");
    if (!calcVisible && playerVisible) {
      try { frame?.contentWindow?.focus(); } catch {}
    }
    for (const t of targets) {
      try { t.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true })); } catch {}
    }
  };
  const bindCluster = () => {
    document.querySelectorAll(".t-btn").forEach((btn) => {
      const codes = (btn.dataset.keys || "").split(",").filter(Boolean);
      btn.onpointerdown = (e) => { e.preventDefault(); btn.classList.add("pressed"); codes.forEach((c) => sendKey(c, "keydown")); };
      const rel = (e) => { e.preventDefault(); btn.classList.remove("pressed"); codes.forEach((c) => sendKey(c, "keyup")); };
      btn.onpointerup = rel; btn.onpointercancel = rel; btn.onpointerleave = rel;
    });
  };
  bindCluster();

  document.getElementById("toggle-touchpad-btn")?.addEventListener("click", () => {
    const ov = document.getElementById("touch-overlay");
    setTouchOverlayVisible(ov?.classList.contains("hidden"));
  });

  document.getElementById("tp-layout-btn")?.addEventListener("click", () => {
    genesisLayout = !genesisLayout;
    const ac = document.getElementById("action-cluster");
    const btn = document.getElementById("tp-layout-btn");
    if (ac) {
      ac.classList.toggle("genesis-6", genesisLayout);
      ac.innerHTML = "";
      const defs = genesisLayout
        ? [["X", "KeyZ", ""], ["Y", "KeyX", ""], ["Z", "KeyC", ""], ["A", "KeyA", ""], ["B", "KeyS", ""], ["C", "KeyD", ""]]
        : [["R", "KeyR", "act-r"], ["X", "KeyX,Enter", "act-x"], ["B", "KeyZ,ShiftLeft", "act-b"], ["A", "Space", "act-a"]];
      for (const [label, keys, cls] of defs) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = ("t-btn " + cls).trim();
        b.dataset.keys = keys;
        b.textContent = label;
        ac.append(b);
      }
      bindCluster();
    }
    if (btn) btn.textContent = genesisLayout ? "Pad: 6-Btn" : "Pad: Standard";
  });

  window.addEventListener("gamepadconnected", () => setTouchOverlayVisible(false));
}

function initSavesAndControls() {
  const updateClock = () => {
    const el = document.getElementById("bpm-clock");
    if (!el) return;
    const now = new Date();
    el.textContent = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  };
  updateClock();
  setInterval(updateClock, 15000);

  document.getElementById("bpm-options-btn")?.addEventListener("click", () => {
    document.getElementById("bpm-vault-drawer")?.classList.toggle("hidden");
  });
  document.getElementById("bpm-menu-trigger")?.addEventListener("click", () => {
    document.getElementById("bpm-vault-drawer")?.classList.toggle("hidden");
  });
  document.getElementById("bpm-hero-play")?.addEventListener("click", () => {
    if (allGames[featuredIdx]) launchGameInLocalIframe(allGames[featuredIdx]);
  });
  document.getElementById("bpm-hero-fav")?.addEventListener("click", () => {
    if (allGames[featuredIdx]) toggleFavoriteGame(allGames[featuredIdx]);
  });

  document.getElementById("emu-ff-btn")?.addEventListener("click", () => {
    ffActive = !ffActive;
    document.getElementById("emu-ff-btn")?.classList.toggle("active", ffActive);
    document.getElementById("game-frame")?.contentWindow?.postMessage({ ejsCmd: "ff" }, "*");
  });
  document.getElementById("emu-save-btn")?.addEventListener("click", () => {
    document.getElementById("game-frame")?.contentWindow?.postMessage({ ejsCmd: "save" }, "*");
  });
  document.getElementById("emu-load-btn")?.addEventListener("click", () => {
    document.getElementById("game-frame")?.contentWindow?.postMessage({ ejsCmd: "load" }, "*");
  });

  document.getElementById("close-player")?.addEventListener("click", closePlayer);
  document.getElementById("panic-player-btn")?.addEventListener("click", triggerPanicMode);
  document.getElementById("fullscreen-player")?.addEventListener("click", () => {
    const wrap = document.querySelector(".frame-wrapper");
    (wrap?.requestFullscreen || document.getElementById("game-frame")?.requestFullscreen)?.call(wrap || document.getElementById("game-frame"));
  });
  document.getElementById("direct-player")?.addEventListener("click", () => {
    const f = document.getElementById("game-frame");
    if (f?.dataset.directUrl) {
      f.removeAttribute("srcdoc");
      f.src = f.dataset.directUrl;
      document.getElementById("player-status").textContent = "Running in Direct Mode";
    }
  });
  document.getElementById("game-frame")?.addEventListener("load", () => {
    const f = document.getElementById("game-frame");
    try {
      f?.contentWindow?.focus();
      f?.contentWindow?.addEventListener("keydown", (e) => handlePanicKey(e.key));
    } catch {}
  });
  document.getElementById("game-search")?.addEventListener("input", () => renderGamesList());
  syncProxyPanel();
  document.getElementById("proxy-go-btn")?.addEventListener("click", () => openProxiedUrl());
  document.getElementById("hub-proxy-btn")?.addEventListener("click", () => { const p = document.getElementById("proxy-launcher"); if (!p) return; const nowOpen = p.classList.contains("hidden"); p.classList.toggle("hidden", !nowOpen); p.dataset.open = nowOpen ? "1" : ""; const baseInput = document.getElementById("proxy-base-input"); if (nowOpen && baseInput && !baseInput.value) baseInput.value = localStorage.getItem("arcade_uv_base") || new URL("uv/service/", document.baseURI).pathname; if (nowOpen) document.getElementById("proxy-url-input")?.focus(); });
  document.getElementById("hub-home-btn")?.addEventListener("click", () => { const h = document.getElementById("hub-home-view"); showHomeView(h ? h.classList.contains("hidden") : true); });
  document.getElementById("hub-home-browse-btn")?.addEventListener("click", () => showHomeView(false));
  document.getElementById("proxy-url-input")?.addEventListener("keydown", (e) => { if (e.key === "Enter") openProxiedUrl(); });
  document.getElementById("random-game-btn")?.addEventListener("click", () => {
    if (!Array.isArray(allGames) || !allGames.length) return;
    const pick = allGames[Math.floor(Math.random() * allGames.length)];
    if (pick) launchGameInLocalIframe(pick);
  });

  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      activeFilter = pill.dataset.filter || "ALL";
      syncProxyPanel();
      renderGamesList();
    });
  });

  document.querySelector(".bpm-topbar")?.addEventListener("click", () => {
    const now = Date.now();
    if (now - lastPanicTap < 420) {
      lastPanicTap = 0;
      triggerPanicMode();
    } else {
      lastPanicTap = now;
    }
  });

  window.addEventListener("keydown", (e) => {
    const hub = document.getElementById("arcade-hub");
    if (!hub || hub.classList.contains("hidden")) return;
    if (e.key === "Escape" || e.key === "`") { e.preventDefault(); triggerPanicMode(); return; }
    
    // Do not hijack keys if a game is actively running in player stage
    const playerActive = !document.getElementById("player-stage")?.classList.contains("hidden");
    if (playerActive) return;

    if (document.activeElement?.tagName === "INPUT") return;
    if (e.key === "/") { e.preventDefault(); document.getElementById("game-search")?.focus(); }
    else if (e.key === "ArrowRight") selectFeaturedIndex(featuredIdx + 1);
    else if (e.key === "ArrowLeft") selectFeaturedIndex(featuredIdx - 1);
    else if (e.key === "Enter") {
      if (allGames[featuredIdx]) launchGameInLocalIframe(allGames[featuredIdx]);
    }
  });

  document.getElementById("clear-all-cache-btn")?.addEventListener("click", async () => {
    closePlayer();
    await clearAllIndexedDbGames();
    if (navigator.serviceWorker?.controller) navigator.serviceWorker.controller.postMessage({ type: "CLEAR_ALL_CACHES" });
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    await renderGamesList();
    await updateStorageMeter();
  });

  const collectSaveData = () => {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      data[k] = localStorage.getItem(k);
    }
    return { exportedAt: new Date().toISOString(), localStorage: data };
  };

  const applySaveData = (obj) => {
    const entries = obj?.localStorage || {};
    Object.entries(entries).forEach(([k, v]) => {
      if (typeof v === "string") localStorage.setItem(k, v);
    });
  };

  document.getElementById("export-saves-btn")?.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(collectSaveData(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "arcade-saves-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
  });

  document.getElementById("import-saves-btn")?.addEventListener("click", () => document.getElementById("import-saves-file")?.click());
  document.getElementById("import-saves-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    applySaveData(JSON.parse(text));
    alert("Saves imported! Reload your game to apply.");
  });

  window.syncSaves = async (silent = false, keepalive = false) => {
    const badge = document.getElementById("cloud-sync-badge");
    if (!silent && badge) badge.textContent = "Syncing...";
    try {
      const sess = await loadSession();
      const user = sess?.username || "bloxy";
      const res = await fetch(relUrl("api/saves"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive,
        body: JSON.stringify({ username: user, payload: collectSaveData() })
      });
      if (!res.ok) throw new Error("Sync failed");
      const out = await res.json();
      if (out.payload) applySaveData(out.payload);
      if (badge) badge.textContent = "Synced to Homelab";
    } catch {
      if (badge) badge.textContent = "Local Vault Only";
    }
  };

  document.getElementById("sync-saves-btn")?.addEventListener("click", () => window.syncSaves(false, false));
  document.getElementById("force-pull-btn")?.addEventListener("click", async () => {
    const badge = document.getElementById("cloud-sync-badge");
    if (badge) badge.textContent = "Pulling...";
    try {
      const sess = await loadSession();
      const user = sess?.username || "bloxy";
      const res = await fetch(relUrl("api/saves"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: user, payload: null })
      });
      const out = await res.json();
      if (out.payload) applySaveData(out.payload);
      if (badge) badge.textContent = "Pulled Latest Save";
    } catch {
      if (badge) badge.textContent = "Pull Unavailable";
    }
  });
}

window.addEventListener("DOMContentLoaded", async () => {
  initCalculator();
  initAuth();
  initStudyTools();
  initVirtualTouchpad();
  initSavesAndControls();
  const existing = await loadSession();
  if (existing && existing.keyHex) {
    sessionKey = existing.keyHex;
    openArcadeHub();
  }
});

document.addEventListener("visibilitychange", () => { if (document.hidden && sessionKey) window.syncSaves?.(true, true); });


async function renderHomeScreen() {
  const wrap = document.getElementById("home-featured-list");
  if (!wrap) return;
  wrap.innerHTML = "";
  const picks = (Array.isArray(allGames) ? allGames : []).slice(0, 6);
  for (const g of picks) {
    const name = String(g.gameName || g.gameID);
    const card = document.createElement("div");
    card.className = "bpm-shelf-card";
    const body = document.createElement("div");
    body.className = "bpm-shelf-body";
    const sub = document.createElement("p");
    sub.className = "bpm-shelf-sub";
    sub.textContent = formatPlaytime(g.playtimeSec) + " • PLAYS: " + (g.numOfRequest ?? 0);
    const title = document.createElement("h3");
    title.className = "bpm-shelf-title";
    title.textContent = name;
    const btn = document.createElement("button");
    btn.className = "play-btn";
    btn.type = "button";
    btn.textContent = "Launch";
    btn.onclick = () => launchGameInLocalIframe(g);
    body.append(sub, title, btn);
    const art = document.createElement("div");
    art.className = "bpm-shelf-art";
    const img = document.createElement("img");
    img.src = g.heroUrl || g.coverUrl || "";
    img.alt = name;
    img.loading = "lazy";
    art.append(img);
    card.append(body, art);
    wrap.append(card);
  }
}
function showHomeView(show) {
  const homeSec = document.getElementById("hub-home-view");
  if (!homeSec) return;
  homeSec.classList.toggle("hidden", !show);
  if (show) renderHomeScreen();
}
async function ensureUvReady() {
  if (!window.BareMux) {
    await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "/baremux/index.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  if (!window.__arcadeBareConn) {
    const conn = new window.BareMux.BareMuxConnection(relUrl("baremux/worker.js"));
    await conn.setTransport(relUrl("baremod/index.mjs"), [relUrl("bare/")]);
    window.__arcadeBareConn = conn;
  }
  if (!window.Ultraviolet) {
    await new Promise((res, rej) => { const s = document.createElement("script"); s.src = relUrl("uv/uv.bundle.js"); s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  if (!window.__uv$config) {
    await new Promise((res, rej) => { const s = document.createElement("script"); s.src = relUrl("uv/uv.config.js"); s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  if (!("serviceWorker" in navigator)) {
    throw new Error("ServiceWorker unavailable (requires HTTPS/Tailscale Funnel or localhost)");
  }
  const reg = await navigator.serviceWorker.register(relUrl("uv/sw.js"), { scope: new URL("uv/service/", document.baseURI).pathname });
  await reg.update();
  const sw = reg.installing || reg.waiting || reg.active;
  if (sw && sw.state !== "activated") {
    await new Promise((res) => {
      const onChange = () => { if (sw.state === "activated") { sw.removeEventListener("statechange", onChange); res(); } };
      sw.addEventListener("statechange", onChange);
    });
  }
}
async function openProxiedUrl(rawTarget, rawBase) {
  const baseInput = document.getElementById("proxy-base-input");
  const urlInput = document.getElementById("proxy-url-input");
  const base = String(rawBase || baseInput?.value || localStorage.getItem("arcade_uv_base") || new URL("uv/service/", document.baseURI).pathname).trim();
  let target = String(rawTarget || urlInput?.value || "").trim();
  if (!target) return;
  if (!/^https?:\/\//i.test(target)) {
    if (/^[^\s]+\.[^\s]+$/.test(target)) {
      target = "https://" + target;
    } else {
      target = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(target);
    }
  }
  localStorage.setItem("arcade_uv_base", base);
  const stage = document.getElementById("player-stage");
  const frame = document.getElementById("game-frame");
  const titleEl = document.getElementById("player-title");
  const statusEl = document.getElementById("player-status");
  if (!stage || !frame) return;
  stage.classList.remove("hidden");
  if (titleEl) titleEl.textContent = "Proxy: " + target;
  if (statusEl) statusEl.textContent = "Starting Ultraviolet...";
  try {
    let proxied;
    if (base === "/uv/service/" || base === "/uv/service") {
      await ensureUvReady();
      proxied = window.__uv$config.prefix + window.__uv$config.encodeUrl(target);
    } else {
      const sep = base.endsWith("/") || base.includes("=") || base.includes("?") ? "" : "/";
      proxied = base.includes("{url}") ? base.replace("{url}", encodeURIComponent(target)) : (base + sep + encodeURIComponent(target));
    }
    if (statusEl) statusEl.textContent = "Loading via Ultraviolet...";
    frame.onload = () => { if (statusEl) statusEl.textContent = "Loaded"; };
    frame.src = proxied;
  } catch (err) {
    if (statusEl) statusEl.textContent = "Proxy error: " + (err?.message || err);
  }
}
function syncProxyPanel() {
  const panel = document.getElementById("proxy-launcher");
  if (!panel) return;
  panel.classList.toggle("hidden", !panel.dataset.open);
  const baseInput = document.getElementById("proxy-base-input");
  if (baseInput && !baseInput.value) baseInput.value = localStorage.getItem("arcade_uv_base") || new URL("uv/service/", document.baseURI).pathname;
}

document.addEventListener("DOMContentLoaded", () => {
  const sidebar = document.getElementById("genre-sidebar");
  sidebar?.addEventListener("click", (e) => {
    const btn = e.target.closest(".genre-tab");
    if (!btn) return;
    activeGenre = btn.dataset.genre || "ALL";
    syncGenreTabs();
    renderGamesList();
  });
  const openBtn = document.getElementById("open-settings-btn");
  const closeBtn = document.getElementById("close-settings-btn");
  const modal = document.getElementById("settings-modal");
  openBtn?.addEventListener("click", () => modal?.classList.remove("hidden"));
  closeBtn?.addEventListener("click", () => modal?.classList.add("hidden"));
  modal?.addEventListener("click", (e) => { if (e.target === modal) modal.classList.add("hidden"); });
});
