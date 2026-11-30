import { describe, it } from "node:test";

import { RuleTester } from "vite-plus/lint/plugins-dev";

RuleTester.describe = (text, method) => {
  void describe(text, method);
};
RuleTester.it = (name, method) => {
  void it(name, method);
};

export { RuleTester };
