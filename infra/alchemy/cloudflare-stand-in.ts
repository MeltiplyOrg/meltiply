import * as Schema from "effect/Schema";

const workerNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const scriptRoutePattern = /\/workers\/scripts\/([^/]+)(\/[^/]+)?$/;

const Subdomain = Schema.Struct({ enabled: Schema.Boolean, previews_enabled: Schema.Boolean });

const WorkerUpload = Schema.StructWithRest(
  Schema.Struct({
    bindings: Schema.Array(Schema.Record(Schema.String, Schema.String)),
    tags: Schema.Array(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const AssetsUploadSession = Schema.Struct({
  manifest: Schema.Record(Schema.String, Schema.Struct({ hash: Schema.String })),
});

type ScriptRequest = { readonly name: string; readonly request: Request };

type Handler = (script: ScriptRequest) => Promise<Response> | Response;

const succeed = (result: unknown) =>
  Response.json({ success: true, errors: [], messages: [], result });

const fail = (status: number, code: number, message: string) =>
  Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  );

export function cloudflareStandIn() {
  const uploads = new Map<string, typeof WorkerUpload.Type>();
  const uploadedNames: string[] = [];
  const manifests = new Map<string, (typeof AssetsUploadSession.Type)["manifest"]>();
  const assetContents = new Map<string, string>();
  const subdomains = new Map<string, typeof Subdomain.Type>();
  const unhandled: string[] = [];

  const routes = new Map<string, Handler>([
    [
      "PUT ",
      async ({ name, request }) => {
        const metadata = (await request.formData()).get("metadata");
        const upload = Schema.decodeUnknownSync(Schema.fromJsonString(WorkerUpload))(
          typeof metadata === "string" ? metadata : await new Response(metadata).text(),
        );
        uploads.set(name, upload);
        uploadedNames.push(name);
        return succeed({ id: name, tags: upload.tags, etag: name });
      },
    ],
    [
      "POST /assets-upload-session",
      async ({ name, request }) => {
        const { manifest } = Schema.decodeUnknownSync(AssetsUploadSession)(await request.json());
        manifests.set(name, manifest);
        const missing = Object.values(manifest)
          .map(({ hash }) => hash)
          .filter((hash) => !assetContents.has(hash));
        return succeed(
          missing.length > 0
            ? { jwt: "upload-token", buckets: [missing] }
            : { jwt: "completion-token", buckets: [] },
        );
      },
    ],
    [
      "GET /settings",
      ({ name }) => {
        const upload = uploads.get(name);
        return upload ? succeed(upload) : fail(404, 10007, "This Worker does not exist");
      },
    ],
    [
      "GET /subdomain",
      ({ name }) => succeed(subdomains.get(name) ?? { enabled: false, previews_enabled: false }),
    ],
    [
      "POST /subdomain",
      async ({ name, request }) => {
        const subdomain = Schema.decodeUnknownSync(Subdomain)(await request.json());
        subdomains.set(name, subdomain);
        return succeed(subdomain);
      },
    ],
    ["GET /deployments", () => succeed({ deployments: [] })],
  ]);

  const decodeBase64Utf8 = (value: string) => {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  };

  type AssetFormData = {
    readonly entries: () => IterableIterator<
      readonly [string, string | { text(): Promise<string> }]
    >;
  };

  const isAssetFormData = (value: unknown): value is AssetFormData => value instanceof FormData;

  const storeAssets = async (request: Request) => {
    const form: unknown = await request.formData();
    if (!isAssetFormData(form)) throw new TypeError("asset upload must be form data");
    for (const [hash, content] of form.entries()) {
      const base64 = typeof content === "string" ? content : await content.text();
      assetContents.set(hash, decodeBase64Utf8(base64));
    }
    return succeed({ jwt: "completion-token" });
  };

  const respond = async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/access/policies") || pathname.endsWith("/access/apps")) {
      return succeed([]);
    }
    const zonePhase = /\/zones\/([a-f0-9]{32})\/rulesets\/phases\/([^/]+)(?:\/entrypoint)?$/.exec(
      pathname,
    );
    if (zonePhase) {
      const phase = zonePhase[2];
      return succeed({
        id: `ruleset-${phase}`,
        kind: "zone",
        name: "zone",
        phase,
        description: "",
        rules: [],
        last_updated: "2026-01-01T00:00:00Z",
        version: "1",
      });
    }
    const zone = /\/zones\/([a-f0-9]{32})$/.exec(pathname);
    if (zone) {
      return succeed({
        id: zone[1],
        name: "meltiply.com",
        account: { id: process.env.CLOUDFLARE_ACCOUNT_ID ?? "0".repeat(32), name: "Meltiply" },
        type: "full",
        status: "active",
        paused: false,
        activated_on: "2026-01-01T00:00:00Z",
        created_on: "2026-01-01T00:00:00Z",
        development_mode: 0,
        meta: {},
        modified_on: "2026-01-01T00:00:00Z",
        name_servers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
        original_dnshost: "meltiply.com",
        original_name_servers: ["dns1.example.com", "dns2.example.com"],
        original_registrar: "example registrar",
        owner: {},
        plan: {},
      });
    }
    const [, name, route = ""] = scriptRoutePattern.exec(pathname) ?? [];
    if (name && !workerNamePattern.test(name)) {
      return fail(400, 10016, `Invalid Worker name ${name}`);
    }
    const handler = name ? routes.get(`${request.method} ${route}`) : undefined;
    if (name && handler) return handler({ name, request });
    if (pathname.endsWith("/workers/scripts")) {
      return succeed([...uploads].map(([id, { tags }]) => ({ id, tag: `${id}-tag`, tags })));
    }
    if (pathname.endsWith("/workers/assets/upload")) return storeAssets(request);
    if (pathname.endsWith("/workers/subdomain")) return succeed({ subdomain: "stand-in" });
    unhandled.push(`${request.method} ${pathname}`);
    return fail(501, 0, "The Cloudflare stand-in does not implement this route");
  };

  const fetch: typeof globalThis.fetch = Object.assign(
    (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
      respond(new Request(input, init)),
    { preconnect: () => {} },
  );

  const assets = (name: string) =>
    new Map(
      Object.entries(manifests.get(name) ?? {}).map(([path, { hash }]) => [
        path,
        assetContents.get(hash) ?? "",
      ]),
    );

  return { fetch, uploads, uploadedNames, assets, subdomains, unhandled };
}
