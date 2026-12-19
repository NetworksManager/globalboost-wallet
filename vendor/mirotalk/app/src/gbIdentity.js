'use strict';

/**
 * [GlobalBoost] Wallet identity claims, as far as the room server is concerned.
 *
 * A participant who joins from the GlobalBoost Wallet with an invitation shows a claim:
 * the public name of the invitation, the fingerprint of the WebRTC certificate of this
 * visit, and a proof (HMAC) that only someone holding the invitation can compute for that
 * certificate. The host's wallet checks it (crates/bsty-rooms/src/proof.rs in the wallet).
 *
 * The server neither checks nor understands the claim, and cannot forge one. Its whole job
 * is to pass it on unchanged, and to pass on nothing else under that name: exactly three
 * fields with fixed shapes, so the field can never carry text, markup or bulk data.
 */

const ID = /^[0-9a-f]{16}$/;
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const PROOF = /^[0-9a-f]{64}$/;

/**
 * @param {*} value what a client sent as its claim
 * @returns {{id: string, fp: string, proof: string}|null} the claim to relay, or null
 */
function sanitize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const { id, fp, proof } = value;
    if (typeof id !== 'string' || typeof fp !== 'string' || typeof proof !== 'string') return null;
    const fingerprint = fp.toUpperCase();
    if (!ID.test(id) || !FINGERPRINT.test(fingerprint) || !PROOF.test(proof)) return null;
    return { id, fp: fingerprint, proof };
}

module.exports = { sanitize };
