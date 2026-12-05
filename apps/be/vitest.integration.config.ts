import { configDefaults, defineConfig } from "vitest/config";
import base from "./vitest.config";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["src/**/*.integration.test.ts"],
    exclude: configDefaults.exclude,
    env: { ...base.test?.env, DATABASE_URL: url },
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
