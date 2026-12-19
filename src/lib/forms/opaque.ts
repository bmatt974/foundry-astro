/**
 * The signed strings of a form (form token, timing stamp, sealed
 * wording, receipt) as one opaque value.
 *
 * They all read `{body}.{64 hex characters of HMAC}`. Printed as they
 * are, the body shows the same first characters on every website. The
 * opaque form is the signature's bytes, then the body combined with
 * them: nothing constant is left at the front, and each theme writes
 * the bytes in an alphabet of its own (`form-dialect.ts`).
 *
 * This hides nothing and proves nothing: whether a value is genuine is
 * still decided on the signature, by whoever holds the secret.
 */

const SIGNATURE_BYTES = 32;

export interface Alphabet {
    write(bytes: Uint8Array): string;
    /** Null when the text is not written in this alphabet. */
    read(text: string): Uint8Array | null;
}

function toBase64(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
}

function fromBase64(text: string): Uint8Array | null {
    try {
        return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
    } catch {
        return null;
    }
}

export const hexAlphabet: Alphabet = {
    write: (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    read: (text) => (/^(?:[a-f0-9]{2})+$/.test(text) ? Uint8Array.from(text.match(/../g)!, (pair) => parseInt(pair, 16)) : null),
};

export const base64Alphabet: Alphabet = {
    write: toBase64,
    read: (text) => (/^[A-Za-z0-9+/]+={0,2}$/.test(text) ? fromBase64(text) : null),
};

export const base64UrlAlphabet: Alphabet = {
    write: (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    read: (text) => (/^[A-Za-z0-9_-]+$/.test(text) ? fromBase64(text.replace(/-/g, '+').replace(/_/g, '/')) : null),
};

function combine(bytes: Uint8Array, key: Uint8Array): Uint8Array {
    return bytes.map((byte, index) => byte ^ key[index % key.length]);
}

/** Null when the string is not `{body}.{signature}`. */
export function toOpaque(signed: string, alphabet: Alphabet): string | null {
    const match = /^([\s\S]+)\.([a-f0-9]{64})$/.exec(signed);
    if (!match) {
        return null;
    }
    const signature = hexAlphabet.read(match[2])!;
    const body = combine(new TextEncoder().encode(match[1]), signature);
    const bytes = new Uint8Array(SIGNATURE_BYTES + body.length);
    bytes.set(signature);
    bytes.set(body, SIGNATURE_BYTES);

    return alphabet.write(bytes);
}

/** The signed string back; null when the text cannot be one. */
export function fromOpaque(text: string, alphabet: Alphabet): string | null {
    const bytes = alphabet.read(text);
    if (bytes === null || bytes.length <= SIGNATURE_BYTES) {
        return null;
    }
    const signature = bytes.slice(0, SIGNATURE_BYTES);
    try {
        const body = new TextDecoder('utf-8', { fatal: true }).decode(combine(bytes.slice(SIGNATURE_BYTES), signature));
        return `${body}.${hexAlphabet.write(signature)}`;
    } catch {
        return null;
    }
}
