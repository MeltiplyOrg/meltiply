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
  manifest: Schema.Record(Schema.String, Schema.Unknown),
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
  const assetPaths = new Map<string, readonly string[]>();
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
        return succeed({ id: name, tags: upload.tags, etag: name });
      },
    ],
    [
      "POST /assets-upload-session",
      async ({ name, request }) => {
        const { manifest } = Schema.decodeUnknownSync(AssetsUploadSession)(await request.json());
        assetPaths.set(name, Object.keys(manifest));
        return succeed({ jwt: "completion-token", buckets: [] });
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

  const respond = async (request: Request) => {
    const { pathname } = new URL(request.url);
    const [, name, route = ""] = scriptRoutePattern.exec(pathname) ?? [];
    if (name && !workerNamePattern.test(name)) {
      return fail(400, 10016, `Invalid Worker name ${name}`);
    }
    const handler = name ? routes.get(`${request.method} ${route}`) : undefined;
    if (name && handler) return handler({ name, request });
    if (pathname.endsWith("/workers/scripts")) {
      return succeed([...uploads].map(([id, { tags }]) => ({ id, tag: id, tags })));
    }
    if (pathname.endsWith("/workers/subdomain")) return succeed({ subdomain: "stand-in" });
    unhandled.push(`${request.method} ${pathname}`);
    return fail(501, 0, "The Cloudflare stand-in does not implement this route");
  };

  const fetch: typeof globalThis.fetch = Object.assign(
    (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
      respond(new Request(input, init)),
    { preconnect: () => {} },
  );

  return { fetch, uploads, assetPaths, subdomains, unhandled };
}
