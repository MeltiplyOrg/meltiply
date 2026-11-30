import base from "../../.dependency-cruiser.mjs";

export default {
  ...base,
  options: { ...base.options, webpackConfig: { fileName: "lint/audit/resolve-public.mjs" } },
};
