import { describe, expect, it, vi } from "vite-plus/test";

import {
  createIsolateTokenCipherCache,
  TokenCipher,
  TokenCiphertextError,
  TokenCipherUnavailableError,
} from "../src";

const currentKey = "0123456789abcdef0123456789abcdef";
const oldKey = "abcdef0123456789abcdef0123456789";
const currentCiphertext =
  "meltiply:v2:primary:AAECAwQFBgcICQoLXZfUCrB8t96FqB7VFKGNMefcRDGv564aUK8jGEE6";

const currentCipher = () => new TokenCipher(currentKey);

describe("TokenCipher", () => {
  it.each(["provider-token", "tök🚀", ""])("round-trips a token: %j", async (plaintext) => {
    const cipher = currentCipher();
    const sealed = await cipher.encrypt(plaintext);
    expect(sealed).toMatch(/^meltiply:v2:primary:[A-Za-z0-9_-]+$/);
    await expect(cipher.decrypt(sealed)).resolves.toBe(plaintext);
  });

  it("does not reuse a nonce for the same token", async () => {
    const cipher = currentCipher();
    const first = await cipher.encrypt("provider-token");
    const second = await cipher.encrypt("provider-token");
    expect(second).not.toBe(first);
  });

  it("reads an existing primary ciphertext", async () => {
    await expect(currentCipher().decrypt(currentCiphertext)).resolves.toBe("provider-token");
  });

  it("accepts base64 key material", async () => {
    const cipher = new TokenCipher("MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=");
    await expect(cipher.decrypt(currentCiphertext)).resolves.toBe("provider-token");
  });

  it("passes through an unprefixed fixture token", async () => {
    await expect(currentCipher().decrypt("plaintext-token")).resolves.toBe("plaintext-token");
  });

  it.each([
    "meltiply:v1:old-ciphertext",
    "meltiply:v3:unknown-ciphertext",
    currentCiphertext.replace(":primary:", ":secondary:"),
    "meltiply:v2::AAAA",
    "meltiply:v2:primary",
    "meltiply:v2:primary:",
    `${currentCiphertext}:extra`,
    "meltiply:v2:primary:invalid-payload-base64!",
    "meltiply:v2:primary:AAECAwQFBgcICQoL",
    `${currentCiphertext.slice(0, -1)}7`,
  ])("rejects an unsupported or invalid ciphertext: %s", async (value) => {
    await expect(currentCipher().decrypt(value)).rejects.toBeInstanceOf(TokenCiphertextError);
  });

  it("imports the key once across writes and reads", async () => {
    const importKey = vi.spyOn(crypto.subtle, "importKey");
    try {
      const cipher = currentCipher();
      const encrypted = await cipher.encrypt("provider-token");
      await Promise.all([cipher.decrypt(encrypted), cipher.decrypt(encrypted)]);
      expect(importKey).toHaveBeenCalledOnce();
    } finally {
      importKey.mockRestore();
    }
  });
});

describe("createIsolateTokenCipherCache", () => {
  it.each([
    ["no key binding", {}, "Token encryption is unavailable."],
    [
      "an unusable key binding",
      { TOKEN_ENCRYPTION_KEY: "too-short" },
      "token key material must decode to 32 bytes",
    ],
  ])("%s", (_example, env, message) => {
    const resolve = createIsolateTokenCipherCache();

    expect(() => resolve(env)).toThrow(new TokenCipherUnavailableError(message));
  });

  it("the same key twice", () => {
    const resolve = createIsolateTokenCipherCache();

    const first = resolve({ TOKEN_ENCRYPTION_KEY: currentKey });

    expect(resolve({ TOKEN_ENCRYPTION_KEY: currentKey })).toBe(first);
  });

  it("a changed key replaces the previous cipher", async () => {
    const resolve = createIsolateTokenCipherCache();
    const original = resolve({ TOKEN_ENCRYPTION_KEY: currentKey });
    const replacement = resolve({ TOKEN_ENCRYPTION_KEY: oldKey });

    const sealed = await replacement.encrypt("provider-token");
    await expect(replacement.decrypt(sealed)).resolves.toBe("provider-token");
    await expect(original.decrypt(sealed)).rejects.toBeInstanceOf(TokenCiphertextError);
  });
});
