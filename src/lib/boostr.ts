// Video rooms: <room server>/join/<room>, by default https://boostr.globalboost.ai/join/<room>.
//
// This module turns whatever people type or paste (a name, a BSTY address, a payment
// link, a room link) into a clean, URL-safe room name. The backend
// (src-tauri/src/commands/boostr.rs and rooms.rs) accepts only clean names and builds the
// link itself. Both sides are tested against src/lib/boostr-vectors.json.
import { decodeAddress } from './bsty/address';
import { PARAMS, type Network } from './bsty/params';

export const DEFAULT_ROOM_SERVER = 'https://boostr.globalboost.ai';
export const BOOSTR_JOIN_BASE = `${DEFAULT_ROOM_SERVER}/join/`;
export const MAX_ROOM_LEN = 80;

export type RoomResult = { ok: true; room: string; address: boolean } | { ok: false; error: string };

const NETWORKS = Object.keys(PARAMS) as Network[];

/** The address in its usual form (bech32 in lower case), or null if it is not a BSTY address. */
function asAddress(s: string): string | null {
  for (const n of NETWORKS) {
    try {
      const d = decodeAddress(s, PARAMS[n]);
      return d.witnessVersion !== undefined ? s.toLowerCase() : s;
    } catch {
      /* not an address on this network */
    }
  }
  return null;
}

/** Host (and port) of a room server address, or null. */
function serverHost(server: string | undefined): string | null {
  if (!server) return null;
  try {
    return new URL(server).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Clean up a room name, an address, a globalboost: payment link or a room link.
 * `server` is the room server from Settings: links to it are understood like Boostr links.
 */
export function cleanRoomName(input: string, server?: string): RoomResult {
  let s = input.trim();
  // A pasted Boostr link: keep the room part.
  s = s.replace(/^(https?:\/\/)?(www\.)?boostr\.live\/(join\/)?/i, '');
  // A pasted link to the room server from Settings: the same, and such a link may carry a
  // query (?name=...) after the room, which is not part of the room name.
  const host = serverHost(server);
  if (host && host !== 'boostr.live') {
    const lower = s.toLowerCase().replace(/^https?:\/\//, '');
    if (lower.startsWith(`${host}/`)) {
      s = s.replace(/^https?:\/\//i, '').slice(host.length + 1).replace(/^join\//i, '').split(/[?#]/)[0];
    }
  }
  // A payment link: keep the address.
  const pay = /^globalboost:([^?]+)/i.exec(s);
  if (pay) s = pay[1];

  // Addresses are used exactly, so everyone who has the address reaches the same room.
  const address = asAddress(s);
  if (address) return { ok: true, room: address, address: true };

  const room = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // é becomes e
    .replace(/['‘’"`´]/g, '') // Bruce's becomes Bruces
    .replace(/[^A-Za-z0-9_-]+/g, '-') // spaces and anything else become a dash
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  if (!room) return { ok: false, error: 'Type a room name with at least one letter or number.' };
  if (room.length > MAX_ROOM_LEN) return { ok: false, error: `Room names can be up to ${MAX_ROOM_LEN} characters.` };
  return { ok: true, room, address: false };
}

/** The link people open in a browser. `server` is the room server from Settings. */
export function roomUrl(room: string, server: string = DEFAULT_ROOM_SERVER): string {
  return `${server.replace(/\/+$/, '')}/join/${room}`;
}

// No 0/o, 1/l/i: easy to read aloud and type.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A hard-to-guess room name such as boost-k3v9q2m7xatpw4n8c2hs (about 99 bits of randomness). */
export function randomRoomName(length = 20): string {
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length))) {
      // Skip values that would make some letters more likely than others.
      if (b < 248 && out.length < length) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return `boost-${out}`;
}
