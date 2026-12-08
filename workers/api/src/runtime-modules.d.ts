declare module "cloudflare:workers" {}
// @cloudflare/workers-types declares Buffer as any; the first ambient declaration wins.
declare var Buffer: BufferConstructor;
