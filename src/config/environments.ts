import { orderedSecrets } from "../secret-values";
import { z } from "zod";
import type {
  RuntimeSecretProvider,
  RuntimeSecretScope,
  SecretReference,
} from "../input-preparation";

const envNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

const hostPatternSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/);

export const guardedRouteConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    allowedHosts: z.array(hostPatternSchema).max(64).default([]),
  })
  .strict();

export const authConfigSchema = z
  .object({
    mode: z.enum(["env", "provider", "storage-state"]),
    usernameEnvVar: z.string().min(1).max(128).optional(),
    passwordEnvVar: z.string().min(1).max(128).optional(),
    secretReference: z
      .object({
        id: z.string().min(1).max(128),
        revision: z.string().min(1).max(128).optional(),
      })
      .strict()
      .optional(),
    storageStatePath: z.string().min(1).max(512).optional(),
  })
  .strict();

export const environmentConfigSchema = z
  .object({
    baseUrl: z.url().refine((value) => {
      const parsed = new URL(value);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.username === "" &&
        parsed.password === ""
      );
    }, "Environment baseUrl must be an HTTP(S) URL without embedded credentials"),
    headers: z
      .record(z.string().min(1).max(128), z.string().max(4096))
      .optional(),
    storageStatePath: z.string().min(1).max(512).optional(),
    auth: authConfigSchema.optional(),
    guardedRoute: guardedRouteConfigSchema.optional(),
    workers: z.number().int().min(1).max(32).optional(),
    retries: z.number().int().min(0).max(5).optional(),
    timeoutMs: z.number().int().min(100).max(600_000).optional(),
    environmentVersion: z.string().min(1).max(128).optional(),
  })
  .strict();

export const frameworkConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    defaultEnvironment: envNameSchema.optional(),
    workers: z.number().int().min(1).max(32).default(4),
    retries: z.number().int().min(0).max(5).default(0),
    timeoutMs: z.number().int().min(100).max(600_000).default(30_000),
    environments: z.record(envNameSchema, environmentConfigSchema),
  })
  .strict();

export type FrameworkConfig = z.input<typeof frameworkConfigSchema>;
export type AuthConfig = z.infer<typeof authConfigSchema>;

export interface ResolvedEnvironment {
  readonly environmentName: string;
  readonly baseUrl: string;
  readonly origin: string;
  readonly environmentVersion?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly storageStatePath?: string;
  readonly auth?: AuthConfig;
  readonly guardedRoute: {
    readonly enabled: boolean;
    readonly allowedHosts: readonly string[];
  };
  readonly workers: number;
  readonly retries: number;
  readonly timeoutMs: number;
}

export interface ResolvedCredentials {
  readonly username?: string;
  readonly password?: string;
  readonly storageStatePath?: string;
}

function normalizeHostPattern(entry: string): string {
  const lower = entry.trim().toLowerCase();
  if (lower.endsWith(":80")) {
    return `${lower.slice(0, -3)}:80`;
  }
  return lower;
}

function normalizeUrlHost(parsed: URL): string {
  const hostname = parsed.hostname.toLowerCase();
  if (parsed.port === "") {
    return hostname;
  }
  if (
    (parsed.protocol === "http:" && parsed.port === "80") ||
    (parsed.protocol === "https:" && parsed.port === "443")
  ) {
    return hostname;
  }
  return `${hostname}:${parsed.port}`;
}

export function resolveEnvironmentConfig(
  input: unknown,
  requestedEnvironment?: string,
): ResolvedEnvironment {
  const parsed = frameworkConfigSchema.parse(input);
  const environmentName = requestedEnvironment ?? parsed.defaultEnvironment;
  if (!environmentName) {
    throw new Error(
      "An environment name or defaultEnvironment must be configured",
    );
  }
  if (!Object.hasOwn(parsed.environments, environmentName)) {
    throw new Error(`Unknown environment: ${environmentName}`);
  }
  const envConfig = parsed.environments[environmentName];
  const url = new URL(envConfig.baseUrl);
  const allowedHosts = Array.from(
    new Set([
      normalizeUrlHost(url),
      ...(envConfig.guardedRoute?.allowedHosts ?? []).map(normalizeHostPattern),
    ]),
  );
  return {
    environmentName,
    baseUrl: url.href,
    origin: url.origin,
    ...(envConfig.environmentVersion
      ? { environmentVersion: envConfig.environmentVersion }
      : {}),
    headers: { ...(envConfig.headers ?? {}) },
    ...(envConfig.storageStatePath
      ? { storageStatePath: envConfig.storageStatePath }
      : {}),
    ...(envConfig.auth ? { auth: envConfig.auth } : {}),
    guardedRoute: {
      enabled: envConfig.guardedRoute?.enabled ?? false,
      allowedHosts,
    },
    workers: envConfig.workers ?? parsed.workers,
    retries: envConfig.retries ?? parsed.retries,
    timeoutMs: envConfig.timeoutMs ?? parsed.timeoutMs,
  };
}

export async function resolveAuthCredentials(
  auth: AuthConfig | undefined,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly secretProvider?: RuntimeSecretProvider;
    readonly scope?: RuntimeSecretScope;
  } = {},
): Promise<ResolvedCredentials> {
  if (!auth) return {};
  if (auth.mode === "storage-state") {
    return {
      ...(auth.storageStatePath
        ? { storageStatePath: auth.storageStatePath }
        : {}),
    };
  }
  if (auth.mode === "env") {
    const env = options.env ?? {};
    const username = auth.usernameEnvVar ? env[auth.usernameEnvVar] : undefined;
    const password = auth.passwordEnvVar ? env[auth.passwordEnvVar] : undefined;
    if (auth.usernameEnvVar && !username) {
      throw new Error(
        `Missing configured credential environment variable: ${auth.usernameEnvVar}`,
      );
    }
    if (auth.passwordEnvVar && !password) {
      throw new Error(
        `Missing configured credential environment variable: ${auth.passwordEnvVar}`,
      );
    }
    return {
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      ...(auth.storageStatePath
        ? { storageStatePath: auth.storageStatePath }
        : {}),
    };
  }
  if (!auth.secretReference || !options.secretProvider) {
    throw new Error(
      "Secret provider auth requires both secretReference and secretProvider",
    );
  }
  const baseRef: SecretReference = auth.secretReference;
  const [username, password] = await Promise.all([
    options.secretProvider.resolve(
      { ...baseRef, field: "username" },
      options.scope,
    ),
    options.secretProvider.resolve(
      { ...baseRef, field: "password" },
      options.scope,
    ),
  ]);
  return {
    username,
    password,
    ...(auth.storageStatePath
      ? { storageStatePath: auth.storageStatePath }
      : {}),
  };
}

export function redactSecrets(
  value: string,
  secrets: readonly (string | undefined)[],
): string {
  let output = value;
  for (const secret of orderedSecrets(secrets)) {
    output = output.split(secret).join("[REDACTED]");
  }
  return output;
}

export function isHostAllowed(
  targetUrl: string,
  guardedRoute: ResolvedEnvironment["guardedRoute"],
): { readonly allowed: boolean; readonly host: string } {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { allowed: false, host: "" };
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname === ""
  ) {
    return { allowed: false, host: "" };
  }
  const host = normalizeUrlHost(parsed);
  if (!guardedRoute.enabled) {
    return { allowed: true, host };
  }
  const defaultPort = parsed.protocol === "http:" ? ":80" : ":443";
  const allowed = guardedRoute.allowedHosts.some((entry) => {
    const normalized = entry.toLowerCase();
    const candidate = normalized.endsWith(defaultPort)
      ? normalized.slice(0, -defaultPort.length)
      : normalized;
    return candidate === host;
  });
  return { allowed, host };
}
