import "dotenv/config";
import { LinkConfig } from "@4mica/url";
import * as v from "valibot";

const LOG_LEVELS = ["error", "warn", "info", "http", "debug"] as const;

const numeric = (name: string, min: number, max: number) =>
  v.pipe(
    v.string(),
    v.transform(Number),
    v.number(`${name} must be numeric`),
    v.integer(`${name} must be an integer`),
    v.minValue(min, `${name} must be at least ${min}`),
    v.maxValue(max, `${name} must be at most ${max}`),
  );

const EnvSchema = v.object({
  NODE_ENV: v.picklist(["development", "test", "production"]),
  HOST: v.pipe(v.string(), v.minLength(1)),
  PORT: numeric("PORT", 1, 65535),
  LOG_LEVEL: v.picklist(LOG_LEVELS),
  LOG_DIR: v.pipe(v.string(), v.minLength(1)),
  DATABASE_URL: v.pipe(
    v.string(),
    v.startsWith("postgres", "DATABASE_URL must be a postgres:// URL"),
  ),
  CORS_ORIGINS: v.string(),
  CLERK_PUBLISHABLE_KEY: v.pipe(
    v.string(),
    v.startsWith("pk_", "CLERK_PUBLISHABLE_KEY must start with pk_"),
  ),
  CLERK_SECRET_KEY: v.pipe(
    v.string(),
    v.startsWith("sk_", "CLERK_SECRET_KEY must start with sk_"),
  ),
  CLERK_JWT_KEY: v.string(),
  CLERK_AUTHORIZED_PARTIES: v.string(),
  EMAIL_SERVICE_URL: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.startsWith("http", "EMAIL_SERVICE_URL must be an http(s) URL"),
    ),
  ]),
  PUBLIC_API_URL: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.startsWith("http", "PUBLIC_API_URL must be an http(s) URL"),
    ),
  ]),
  VALKEY_URL: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.startsWith(
        "redis",
        "VALKEY_URL must be a redis:// or rediss:// URL — Valkey speaks the Redis protocol, and ioredis misreads valkey:// as a hostname",
      ),
    ),
  ]),
  UNSUBSCRIBE_SECRET: v.string(),
  PLAYGROUND_URL: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.startsWith("http", "PLAYGROUND_URL must be an http(s) URL"),
    ),
  ]),
  REVALIDATE_SECRET: v.string(),
  CORE_URL: v.union([
    v.literal(""),
    v.pipe(v.string(), v.startsWith("http", "CORE_URL must be an http(s) URL")),
  ]),
  CORE_SIGNER_KEY: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.regex(
        /^0x[0-9a-fA-F]{64}$/,
        "CORE_SIGNER_KEY must be a 0x-prefixed 32-byte hex private key",
      ),
    ),
  ]),
  SANDBOX_CORE_URL: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.startsWith("http", "SANDBOX_CORE_URL must be an http(s) URL"),
    ),
  ]),
  SANDBOX_CORE_SIGNER_KEY: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.regex(
        /^0x[0-9a-fA-F]{64}$/,
        "SANDBOX_CORE_SIGNER_KEY must be a 0x-prefixed 32-byte hex private key",
      ),
    ),
  ]),
  NGROK_API_KEY: v.string(),
  TUNNEL_DOMAIN_SUFFIX: v.union([
    v.literal(""),
    v.pipe(
      v.string(),
      v.regex(
        /^([a-z0-9-]+\.)+[a-z]{2,}$/,
        "TUNNEL_DOMAIN_SUFFIX must be a domain such as ngrok.app",
      ),
    ),
  ]),
  TUNNEL_MAX_ACTIVE: numeric("TUNNEL_MAX_ACTIVE", 1, 50),
  TUNNEL_LEASE_SECONDS: numeric("TUNNEL_LEASE_SECONDS", 15, 600),
  TUNNEL_MAX_SECONDS: numeric("TUNNEL_MAX_SECONDS", 300, 86_400),
  TUNNEL_SWEEP_MS: numeric("TUNNEL_SWEEP_MS", 1_000, 300_000),
  ONBOARDING_TICK_MS: numeric("ONBOARDING_TICK_MS", 10_000, 3_600_000),
  ONBOARDING_BATCH_SIZE: numeric("ONBOARDING_BATCH_SIZE", 1, 500),
  ONBOARDING_STEP_GAP_MS: numeric(
    "ONBOARDING_STEP_GAP_MS",
    60_000,
    2_592_000_000,
  ),
  ONBOARDING_DRIP_EPOCH: v.pipe(
    v.string(),
    v.isoTimestamp("ONBOARDING_DRIP_EPOCH must be an ISO 8601 timestamp"),
  ),
  SHUTDOWN_DRAIN_MS: numeric("SHUTDOWN_DRAIN_MS", 0, 60_000),
  SHUTDOWN_TIMEOUT_MS: numeric("SHUTDOWN_TIMEOUT_MS", 1_000, 120_000),
  RATE_LIMIT_ENABLED: v.picklist(
    ["true", "false"],
    'RATE_LIMIT_ENABLED must be "true" or "false"',
  ),
  RATE_LIMIT_WINDOW_MS: numeric("RATE_LIMIT_WINDOW_MS", 1_000, 3_600_000),
  RATE_LIMIT_IP_MAX: numeric("RATE_LIMIT_IP_MAX", 1, 1_000_000),
  RATE_LIMIT_USER_MAX: numeric("RATE_LIMIT_USER_MAX", 1, 1_000_000),
  RATE_LIMIT_SENSITIVE_MAX: numeric("RATE_LIMIT_SENSITIVE_MAX", 1, 10_000),
  RATE_LIMIT_API_KEY_MAX: numeric("RATE_LIMIT_API_KEY_MAX", 1, 1_000_000),
  TRUST_PROXY_HOPS: numeric("TRUST_PROXY_HOPS", 0, 5),
});

export type Env = v.InferOutput<typeof EnvSchema>;

export const parseEnv = (source: NodeJS.ProcessEnv): Env => {
  const result = v.safeParse(EnvSchema, {
    NODE_ENV: source.NODE_ENV ?? "development",
    HOST: source.HOST ?? "0.0.0.0",
    PORT: source.PORT ?? "4000",
    LOG_LEVEL: source.LOG_LEVEL ?? "info",
    LOG_DIR: source.LOG_DIR ?? "logs",
    DATABASE_URL: source.DATABASE_URL ?? "",
    CORS_ORIGINS: source.CORS_ORIGINS ?? "",
    CLERK_PUBLISHABLE_KEY: source.CLERK_PUBLISHABLE_KEY ?? "",
    CLERK_SECRET_KEY: source.CLERK_SECRET_KEY ?? "",
    CLERK_JWT_KEY: source.CLERK_JWT_KEY ?? "",
    CLERK_AUTHORIZED_PARTIES: source.CLERK_AUTHORIZED_PARTIES ?? "",
    EMAIL_SERVICE_URL: source.EMAIL_SERVICE_URL ?? "",
    PUBLIC_API_URL: source.PUBLIC_API_URL ?? "",
    VALKEY_URL: source.VALKEY_URL ?? "",
    UNSUBSCRIBE_SECRET: source.UNSUBSCRIBE_SECRET ?? "",
    PLAYGROUND_URL: source.PLAYGROUND_URL ?? "",
    REVALIDATE_SECRET: source.REVALIDATE_SECRET ?? "",
    CORE_URL: source.CORE_URL ?? "",
    CORE_SIGNER_KEY: source.CORE_SIGNER_KEY ?? "",
    SANDBOX_CORE_URL: source.SANDBOX_CORE_URL ?? "",
    SANDBOX_CORE_SIGNER_KEY: source.SANDBOX_CORE_SIGNER_KEY ?? "",
    NGROK_API_KEY: source.NGROK_API_KEY ?? "",
    TUNNEL_DOMAIN_SUFFIX: source.TUNNEL_DOMAIN_SUFFIX ?? "ngrok.app",
    TUNNEL_MAX_ACTIVE: source.TUNNEL_MAX_ACTIVE ?? "3",
    TUNNEL_LEASE_SECONDS: source.TUNNEL_LEASE_SECONDS ?? "60",
    TUNNEL_MAX_SECONDS: source.TUNNEL_MAX_SECONDS ?? "28800",
    TUNNEL_SWEEP_MS: source.TUNNEL_SWEEP_MS ?? "15000",
    ONBOARDING_TICK_MS: source.ONBOARDING_TICK_MS ?? "300000",
    ONBOARDING_BATCH_SIZE: source.ONBOARDING_BATCH_SIZE ?? "25",
    ONBOARDING_STEP_GAP_MS: source.ONBOARDING_STEP_GAP_MS ?? "259200000",
    ONBOARDING_DRIP_EPOCH:
      source.ONBOARDING_DRIP_EPOCH ?? "2026-09-15T00:00:00.000Z",
    SHUTDOWN_DRAIN_MS: source.SHUTDOWN_DRAIN_MS ?? "5000",
    SHUTDOWN_TIMEOUT_MS: source.SHUTDOWN_TIMEOUT_MS ?? "20000",
    RATE_LIMIT_ENABLED:
      source.RATE_LIMIT_ENABLED ??
      (source.NODE_ENV === "test" ? "false" : "true"),
    RATE_LIMIT_WINDOW_MS: source.RATE_LIMIT_WINDOW_MS ?? "60000",
    RATE_LIMIT_IP_MAX: source.RATE_LIMIT_IP_MAX ?? "300",
    RATE_LIMIT_USER_MAX: source.RATE_LIMIT_USER_MAX ?? "120",
    RATE_LIMIT_SENSITIVE_MAX: source.RATE_LIMIT_SENSITIVE_MAX ?? "10",
    RATE_LIMIT_API_KEY_MAX: source.RATE_LIMIT_API_KEY_MAX ?? "600",
    TRUST_PROXY_HOPS: source.TRUST_PROXY_HOPS ?? "1",
  });

  if (!result.success) {
    const issues = result.issues
      .map(
        (issue) => `  - ${v.getDotPath(issue) ?? "(root)"}: ${issue.message}`,
      )
      .join("\n");

    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  if (result.output.SHUTDOWN_DRAIN_MS >= result.output.SHUTDOWN_TIMEOUT_MS) {
    throw new Error(
      "Invalid environment configuration:\n  - SHUTDOWN_DRAIN_MS: must be less than SHUTDOWN_TIMEOUT_MS",
    );
  }

  if (
    result.output.VALKEY_URL &&
    result.output.UNSUBSCRIBE_SECRET.length > 0 &&
    result.output.UNSUBSCRIBE_SECRET.length < 32
  ) {
    throw new Error(
      "Invalid environment configuration:\n  - UNSUBSCRIBE_SECRET: must be at least 32 characters",
    );
  }

  if (
    result.output.PLAYGROUND_URL &&
    result.output.REVALIDATE_SECRET.length > 0 &&
    result.output.REVALIDATE_SECRET.length < 32
  ) {
    throw new Error(
      "Invalid environment configuration:\n  - REVALIDATE_SECRET: must be at least 32 characters",
    );
  }

  if (
    result.output.NODE_ENV === "production" &&
    result.output.CLERK_AUTHORIZED_PARTIES.trim() === ""
  ) {
    throw new Error(
      "Invalid environment configuration:\n  - CLERK_AUTHORIZED_PARTIES: must list the dashboard origin(s) in production",
    );
  }

  return result.output;
};

export const productionWarnings = (env: Env): string[] => {
  if (env.NODE_ENV !== "production") {
    return [];
  }

  const warnings: string[] = [];

  if (!env.CLERK_SECRET_KEY.startsWith("sk_live_")) {
    warnings.push("CLERK_SECRET_KEY is not a live key");
  }
  if (env.RATE_LIMIT_ENABLED !== "true") {
    warnings.push("RATE_LIMIT_ENABLED is off");
  }
  if (env.PUBLIC_API_URL === "") {
    warnings.push(
      "PUBLIC_API_URL is unset; emailed links will point at localhost",
    );
  }
  if (env.CORE_URL === "" || env.CORE_SIGNER_KEY === "") {
    warnings.push(
      "CORE_URL or CORE_SIGNER_KEY is unset; reported payments are not verified against 4mica core",
    );
  }
  if (env.NGROK_API_KEY === "") {
    warnings.push("NGROK_API_KEY is unset; `4mica tunnel` is disabled");
  }
  if (env.PLAYGROUND_URL === "" || env.REVALIDATE_SECRET === "") {
    warnings.push(
      "PLAYGROUND_URL or REVALIDATE_SECRET is unset; public profiles refresh on their 60s timer only",
    );
  }
  if (env.TRUST_PROXY_HOPS === 0) {
    warnings.push(
      "TRUST_PROXY_HOPS is 0; behind nginx every client shares one IP",
    );
  }

  return warnings;
};

const env = parseEnv(process.env);

export const config = {
  env,
  isDev: env.NODE_ENV === "development",
  isTest: env.NODE_ENV === "test",
  isProd: env.NODE_ENV === "production",
  extraCorsOrigins: env.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  clerkJwtKey: env.CLERK_JWT_KEY
    ? env.CLERK_JWT_KEY.replace(/\\n/g, "\n")
    : undefined,
  clerkAuthorizedParties: env.CLERK_AUTHORIZED_PARTIES.split(",")
    .map((party) => party.trim())
    .filter(Boolean),
  emailServiceUrl: env.EMAIL_SERVICE_URL || undefined,
  playground:
    env.PLAYGROUND_URL && env.REVALIDATE_SECRET
      ? {
          url: env.PLAYGROUND_URL.replace(/\/+$/, ""),
          secret: env.REVALIDATE_SECRET,
        }
      : undefined,
  publicApiUrl: env.PUBLIC_API_URL || `http://localhost:${env.PORT}`,
  appUrl: new LinkConfig(process.env).appBase,
  shutdown: {
    drainMs: env.SHUTDOWN_DRAIN_MS,
    timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  },
  rateLimit: {
    enabled: env.RATE_LIMIT_ENABLED === "true",
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    ipMax: env.RATE_LIMIT_IP_MAX,
    userMax: env.RATE_LIMIT_USER_MAX,
    sensitiveMax: env.RATE_LIMIT_SENSITIVE_MAX,
    apiKeyMax: env.RATE_LIMIT_API_KEY_MAX,
  },
  trustProxyHops: env.TRUST_PROXY_HOPS,
  core: {
    url: env.CORE_URL || undefined,
    signerKey: (env.CORE_SIGNER_KEY || undefined) as `0x${string}` | undefined,
  },
  tunnels: {
    ngrokApiKey: env.NGROK_API_KEY || undefined,
    domainSuffix: env.TUNNEL_DOMAIN_SUFFIX || "ngrok.app",
    maxActive: env.TUNNEL_MAX_ACTIVE,
    leaseSeconds: env.TUNNEL_LEASE_SECONDS,
    maxSeconds: env.TUNNEL_MAX_SECONDS,
    sweepMs: env.TUNNEL_SWEEP_MS,
  },
  sandboxCore: {
    url: env.SANDBOX_CORE_URL || undefined,
    signerKey: (env.SANDBOX_CORE_SIGNER_KEY || undefined) as
      | `0x${string}`
      | undefined,
  },
  onboarding: {
    valkeyUrl: env.VALKEY_URL || undefined,
    unsubscribeSecret: env.UNSUBSCRIBE_SECRET || undefined,
    enabled: Boolean(env.VALKEY_URL && env.UNSUBSCRIBE_SECRET),
    tickMs: env.ONBOARDING_TICK_MS,
    batchSize: env.ONBOARDING_BATCH_SIZE,
    stepGapMs: env.ONBOARDING_STEP_GAP_MS,
    epoch: new Date(env.ONBOARDING_DRIP_EPOCH),
  },
} as const;
