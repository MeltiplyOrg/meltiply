import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  AssetPolicyError,
  isAcceptedMediaType,
  mediaUploadExtension,
  mediaUploadMaximum,
  validateUpload,
} from "../src/asset-policy";

const MIB = 1024 * 1024;

interface Rule {
  readonly assetType: "image" | "video";
  readonly extensions: readonly string[];
  readonly maximum: number;
}

const RULES = {
  "image/gif": { assetType: "image", extensions: ["gif"], maximum: 25 * MIB },
  "image/jpeg": { assetType: "image", extensions: ["jpg", "jpeg"], maximum: 25 * MIB },
  "image/png": { assetType: "image", extensions: ["png"], maximum: 25 * MIB },
  "image/webp": { assetType: "image", extensions: ["webp"], maximum: 25 * MIB },
  "video/mp4": { assetType: "video", extensions: ["mp4"], maximum: 500 * MIB },
  "video/quicktime": { assetType: "video", extensions: ["mov"], maximum: 500 * MIB },
} as const satisfies Record<string, Rule>;

const ACCEPTED = new Set(Object.keys(RULES));

function isUnsafeFilename(filename: string): boolean {
  if (filename === "." || filename === "..") return true;
  for (let index = 0; index < filename.length; index += 1) {
    const code = filename.charCodeAt(index);
    const char = filename[index];
    if (char === "/" || char === "\\" || code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

type Outcome =
  | { readonly ok: true; readonly value: ReturnType<typeof validateUpload> }
  | { readonly ok: false; readonly code: string; readonly message: string };

function oracle(input: {
  assetType: string;
  contentType: string;
  fileSize: number;
  filename: string;
}): Outcome {
  const filename = input.filename.trim();
  if (!filename || filename.length > 255 || isUnsafeFilename(filename)) {
    return {
      code: "invalid_filename",
      message: "filename must be a safe single path segment of at most 255 characters",
      ok: false,
    };
  }
  if (!Number.isSafeInteger(input.fileSize) || input.fileSize < 1) {
    return {
      code: "validation_error",
      message: "file_size must be a positive safe integer",
      ok: false,
    };
  }
  const contentType = (input.contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (!ACCEPTED.has(contentType)) {
    return {
      code: "unsupported_media_type",
      message: "content_type is not supported",
      ok: false,
    };
  }
  const rule = RULES[contentType as keyof typeof RULES];
  if (input.assetType !== rule.assetType) {
    return {
      code: "unsupported_media_type",
      message: "asset_type does not match content_type",
      ok: false,
    };
  }
  const dot = filename.lastIndexOf(".");
  const extension = dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
  if (!rule.extensions.some((accepted) => accepted === extension)) {
    return {
      code: "unsupported_media_type",
      message: "filename extension does not match content_type",
      ok: false,
    };
  }
  if (input.fileSize > rule.maximum) {
    return {
      code: "payload_too_large",
      message: `${rule.assetType} uploads cannot exceed ${rule.maximum} bytes`,
      ok: false,
    };
  }
  return {
    ok: true,
    value: {
      assetType: rule.assetType,
      contentType: contentType as keyof typeof RULES,
      fileSize: input.fileSize,
      filename,
    },
  };
}

function outcomeOf(input: Parameters<typeof validateUpload>[0]): Outcome {
  try {
    return { ok: true, value: validateUpload(input) };
  } catch (error) {
    if (error instanceof AssetPolicyError) {
      return { code: error.code, message: error.message, ok: false };
    }
    return { code: "wrong-error", message: String(error), ok: false };
  }
}

const contentTypeArbitrary = fc.oneof(
  fc.constantFrom(
    "image/gif",
    "image/jpeg",
    "image/png",
    "image/webp",
    "video/mp4",
    "video/quicktime",
    "toString",
    "constructor",
    "__proto__",
    "hasOwnProperty",
    "valueOf",
    "video/webm",
    "image/jpg",
    "",
    "IMAGE/JPEG",
    "image/jpeg;charset=binary",
    " image/png ",
    "image/jpeg ",
  ),
  fc.string({ maxLength: 24 }),
);
const filenameArbitrary = fc.oneof(
  fc.string({ maxLength: 24 }),
  fc.constantFrom(
    "a.jpg",
    "a.jpeg",
    "a.png",
    "a.gif",
    "a.webp",
    "a.mp4",
    "a.mov",
    "a.exe",
    "A.JPG",
    ".jpg",
    "noext",
    "..",
    ".",
    "a/b.jpg",
    "a\\b.jpg",
    "",
    "   ",
    "  a.png  ",
    `${"a".repeat(252)}.jpg`,
    "café.jpg",
  ),
);
const fileSizeArbitrary = fc.oneof(
  fc.integer({ min: -5, max: 600_000_000 }),
  fc.constantFrom(
    0,
    1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER,
    25 * MIB,
    25 * MIB + 1,
    500 * MIB,
    500 * MIB + 1,
  ),
);

describe("validateUpload properties", () => {
  it("matches the policy oracle for any content type, filename, asset type, and size", () => {
    fc.assert(
      fc.property(
        contentTypeArbitrary,
        filenameArbitrary,
        fc.constantFrom("image", "video", "", "IMAGE", " image"),
        fileSizeArbitrary,
        (contentType, filename, assetType, fileSize) => {
          const input = { assetType, contentType, fileSize, filename };
          expect(outcomeOf(input)).toEqual(oracle(input));
        },
      ),
      { numRuns: 300, seed: 20261209 },
    );
  });

  it("membership helpers accept exactly the own media keys, never prototype keys", () => {
    fc.assert(
      fc.property(contentTypeArbitrary, (contentType) => {
        const rule = ACCEPTED.has(contentType)
          ? RULES[contentType as keyof typeof RULES]
          : undefined;
        expect({
          accepted: isAcceptedMediaType(contentType),
          extension: mediaUploadExtension(contentType),
          maximum: mediaUploadMaximum(contentType),
        }).toEqual({
          accepted: rule !== undefined,
          extension: rule?.extensions[0] ?? null,
          maximum: rule?.maximum ?? null,
        });
      }),
      { numRuns: 300, seed: 20261209 },
    );
  });
});
