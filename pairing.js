/* Pairing secret and message protection for the phone remote.
   The relay is public, so the code is a 128-bit secret and everything sent
   is AES-GCM encrypted, which also rejects forged or changed messages. */

'use strict';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 26; // 31 possible characters each: just over 128 bits

function makePairingCode() {
  const limit = 256 - (256 % CODE_CHARS.length); // bytes above it would favour some characters
  let code = '';
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < limit) code += CODE_CHARS[byte % CODE_CHARS.length];
  }
  return code;
}

function formatPairingCode(code) { return code.replace(/(.{4})(?=.)/g, '$1 '); }

/* Accepts spaces and lower case. Returns '' when it is not a complete code. */
function normalizePairingCode(text) {
  const code = (text || '').toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH && [...code].every(c => CODE_CHARS.includes(c)) ? code : '';
}

/* The relay only sees the room name, which does not reveal the code or the key. */
async function openPairingChannel(code) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const secret = await crypto.subtle.importKey('raw', enc.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const hkdf = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) });
  const roomBits = await crypto.subtle.deriveBits(hkdf('cueprompt room'), secret, 128);
  const room = Array.from(new Uint8Array(roomBits), b => b.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.deriveKey(hkdf('cueprompt key'), secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

  const sender = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
  const lastSeen = new Map(); // sender -> highest message number, so a recorded message cannot be replayed
  let count = 0;

  return {
    cmdTopic: `cueprompt/${room}/cmd`,
    stateTopic: `cueprompt/${room}/state`,

    /* The topic is authenticated too: a message only works where it was sent. */
    async seal(topic, body) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = enc.encode(JSON.stringify({ from: sender, n: ++count, body }));
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(topic) }, key, data);
      const out = new Uint8Array(12 + sealed.byteLength);
      out.set(iv);
      out.set(new Uint8Array(sealed), 12);
      return out;
    },

    /* Returns null for anything forged, changed, replayed or unreadable. */
    async open(topic, payload) {
      try {
        const bytes = new Uint8Array(payload);
        const plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(topic) }, key, bytes.slice(12));
        const { from, n, body } = JSON.parse(dec.decode(plain));
        if (n <= (lastSeen.get(from) || 0)) return null;
        lastSeen.set(from, n);
        return body;
      } catch { return null; }
    },
  };
}

/* Runs async jobs one after the other, so messages keep their order. */
function inOrder() {
  let last = Promise.resolve();
  return (job) => { last = last.then(job).catch(() => {}); return last; };
}
