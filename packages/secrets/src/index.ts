import { errorMessage } from "@meltiply/domain";

const base64PaddingPattern = /=+$/;

const ciphertextPrefix = "meltiply:";
const currentPrefix = `${ciphertextPrefix}v2:primary:`;
const nonceLength = 12;
type Bytes = Uint8Array<ArrayBuffer>;

/** A stored token ciphertext is malformed, unsupported, or fails AES-GCM authentication. */
export class TokenCiphertextError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "TokenCiphertextError";
  }
}

/** `TOKEN_ENCRYPTION_KEY` is missing or does not decode to a 256-bit key. */
export class TokenCipherUnavailableError extends Error {
  constructor(message = "Token encryption is unavailable.") {
    super(message);
    this.name = "TokenCipherUnavailableError";
  }
}

function decodeBase64(value: string): Bytes | undefined {
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function decodeKey(value: string): Bytes {
  const trimmed = value.trim();
  const encoded = decodeBase64(trimmed);
  if (encoded?.byteLength === 32) return encoded;
  const raw = new TextEncoder().encode(trimmed);
  if (raw.byteLength === 32) return raw;
  throw new TypeError("token key material must decode to 32 bytes");
}

function encodeBase64Url(value: Bytes): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(base64PaddingPattern, "");
}

async function decryptPayload(key: Promise<CryptoKey>, encoded: string): Promise<string> {
  const payload = decodeBase64(encoded);
  if (!payload || payload.byteLength <= nonceLength) {
    throw new TokenCiphertextError("token ciphertext is invalid");
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      { iv: payload.slice(0, nonceLength), name: "AES-GCM" },
      await key,
      payload.slice(nonceLength),
    );
    return new TextDecoder().decode(plaintext);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "OperationError") {
      throw new TokenCiphertextError("token ciphertext is invalid");
    }
    throw cause;
  }
}

/**
 * AES-256-GCM token cipher with one configured key. Writes `meltiply:v2:primary:<base64url(nonce ‖ ciphertext)>`.
 * Reads that format and passes through unprefixed local fixture values.
 */
export class TokenCipher {
  readonly #key: Promise<CryptoKey>;

  constructor(material: string) {
    this.#key = crypto.subtle.importKey("raw", decodeKey(material), "AES-GCM", false, [
      "decrypt",
      "encrypt",
    ]);
  }

  async encrypt(plaintext: string): Promise<string> {
    const nonce = crypto.getRandomValues(new Uint8Array(nonceLength));
    const ciphertext = await crypto.subtle.encrypt(
      { iv: nonce, name: "AES-GCM" },
      await this.#key,
      new TextEncoder().encode(plaintext),
    );
    const payload = new Uint8Array(nonce.byteLength + ciphertext.byteLength);
    payload.set(nonce);
    payload.set(new Uint8Array(ciphertext), nonce.byteLength);
    return `${currentPrefix}${encodeBase64Url(payload)}`;
  }

  /** Throws `TokenCiphertextError` for unsupported or undecryptable ciphertext. */
  async decrypt(value: string): Promise<string> {
    if (value.startsWith(currentPrefix)) {
      return decryptPayload(this.#key, value.slice(currentPrefix.length));
    }
    if (value.startsWith(ciphertextPrefix)) {
      throw new TokenCiphertextError("token ciphertext format is unsupported");
    }
    return value;
  }
}

/**
 * Isolate-scoped resolver that caches one single-key cipher per `TOKEN_ENCRYPTION_KEY` value and
 * throws `TokenCipherUnavailableError` when the binding is absent or malformed.
 */
export function createIsolateTokenCipherCache(): (env: {
  readonly TOKEN_ENCRYPTION_KEY?: string;
}) => TokenCipher {
  let cachedCipher: TokenCipher | undefined;
  let cachedKey: string | undefined;

  return (env) => {
    const key = env.TOKEN_ENCRYPTION_KEY;
    if (!key) {
      throw new TokenCipherUnavailableError();
    }
    if (!cachedCipher || cachedKey !== key) {
      try {
        cachedCipher = new TokenCipher(key);
      } catch (cause) {
        throw new TokenCipherUnavailableError(
          errorMessage(cause, "Token encryption is unavailable."),
        );
      }
      cachedKey = key;
    }
    return cachedCipher;
  };
}
