import { resolve } from "node:path";

export default {
  resolve: { alias: { "@": resolve(import.meta.dirname, "../../frontend/public/src") } },
};
