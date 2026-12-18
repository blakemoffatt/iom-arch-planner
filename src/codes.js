// Text codes for moving all app data between devices (paste into a doc, paste back).
// ARCH1: + base64url(gzip(JSON)). ARCH0: + base64url(JSON) where gzip streams are missing.

const b64 = {
  encode(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(text) {
    const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};

async function pipe(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

export async function makeCode(data) {
  const json = new TextEncoder().encode(JSON.stringify(data));
  if (typeof CompressionStream === 'function') {
    return 'ARCH1:' + b64.encode(await pipe(json, new CompressionStream('gzip')));
  }
  return 'ARCH0:' + b64.encode(json);
}

/**
 * Reads pasted text: an ARCH code, or raw JSON (our own data or an Arch optimizer export).
 * Returns { kind: 'planner' | 'optimizer', data }.
 */
export async function readText(text) {
  const t = text.trim().replace(/\s+/g, '');
  let data;
  if (/^ARCH[01]:/.test(t)) {
    const bytes = b64.decode(t.slice(6));
    const raw = t[4] === '1' ? await pipe(bytes, new DecompressionStream('gzip')) : bytes;
    data = JSON.parse(new TextDecoder().decode(raw));
  } else {
    try { data = JSON.parse(text); } catch { throw new Error("That isn't an Arch Planner code or a JSON file."); }
  }
  if (data && data.app === 'arch-planner') return { kind: 'planner', data };
  if (data && Array.isArray(data.profiles)) return { kind: 'optimizer', data };
  throw new Error("That isn't an Arch Planner code or an Arch optimizer export.");
}
