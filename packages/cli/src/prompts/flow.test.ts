import { expect, it } from "vitest";
import { type PartialInit, runInitFlow } from "./flow.js";

const answered: PartialInit = {
  type: "seller",
  packageManager: "npm",
  install: false,
  run: false,
  openDashboard: false,
};

it.each([
  ['my "best" api', "my-best-api"],
  ["../elsewhere", "elsewhere"],
  ["my-api", "my-api"],
])("makes --name %j a package name, like the prompt does", async (name, safe) => {
  const options = await runInitFlow({ ...answered, name }, "npm");
  expect(options).toMatchObject({ name: safe, dir: safe });
});

it("leaves a directory given on its own as it is", async () => {
  const options = await runInitFlow(
    { ...answered, name: "My API", dir: "../My API" },
    "npm",
  );
  expect(options).toMatchObject({ name: "my-api", dir: "../My API" });
});
