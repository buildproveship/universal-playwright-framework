import type { SourceTestsV2ImportPayload } from "../inventory/export-v2";
import type { LocalRunRecord } from "../local-report/html";
import {
  flushSpoolEntries,
  sendWithRetry,
  writeSpoolEntry,
  type PortalTransport,
} from "./spool";

export type { PortalTransport };

export interface ConnectorConfig {
  readonly enabled: boolean;
  readonly endpoint?: string;
  readonly token?: string;
  readonly projectId?: string;
  readonly spoolDir?: string;
  readonly transport?: PortalTransport;
}

export interface ReviewAwareRunResult {
  readonly testId: string;
  readonly testRevision: string;
  readonly status: string;
  readonly reviewStatus: "approved" | "unreviewed";
  readonly acceptedForRelease: boolean;
}

export interface SubmissionOutcome {
  readonly enabled: boolean;
  readonly delivered: boolean;
  readonly spooled: boolean;
  readonly spoolPath?: string;
  readonly reason?: string;
}

export function readConnectorConfig(
  env: Readonly<Record<string, string | undefined>>,
): ConnectorConfig {
  const endpoint = env.BPS_PORTAL_ENDPOINT?.trim();
  const token = env.BPS_PORTAL_TOKEN?.trim();
  const projectId = env.BPS_PROJECT_ID?.trim();
  const spoolDir = env.BPS_SPOOL_DIR?.trim();
  if (!endpoint || !token) {
    return { enabled: false };
  }
  return {
    enabled: true,
    endpoint,
    token,
    ...(projectId ? { projectId } : {}),
    ...(spoolDir ? { spoolDir } : {}),
  };
}

export function classifyReviewStates(
  results: readonly {
    readonly testId: string;
    readonly testRevision: string;
    readonly status: string;
  }[],
  approvedRevisions: Readonly<Record<string, string>>,
): ReviewAwareRunResult[] {
  return results.map((item) => {
    const approved =
      Object.prototype.hasOwnProperty.call(approvedRevisions, item.testId) &&
      approvedRevisions[item.testId] === item.testRevision;
    return {
      testId: item.testId,
      testRevision: item.testRevision,
      status: item.status,
      reviewStatus: approved ? "approved" : "unreviewed",
      acceptedForRelease: approved && item.status === "passed",
    };
  });
}

function defaultFetchTransport(): PortalTransport {
  return async ({ url, method, headers, body, signal }) => {
    const res = await fetch(url, { method, headers, body, signal });
    return { ok: res.ok, status: res.status };
  };
}

export function createPortalConnector(config: ConnectorConfig) {
  const active =
    config.enabled &&
    typeof config.endpoint === "string" &&
    config.endpoint.length > 0 &&
    typeof config.token === "string" &&
    config.token.length > 0;
  let endpoint = "";
  let projectPrefix = "";
  if (active) {
    let parsedEndpoint: URL;
    try {
      parsedEndpoint = new URL(config.endpoint ?? "");
    } catch {
      throw new Error("Portal connector endpoint must be a valid URL");
    }
    if (parsedEndpoint.protocol !== "https:" && !config.transport) {
      throw new Error(
        "Portal connector requires an https:// endpoint URL unless a custom transport is supplied",
      );
    }
    endpoint = parsedEndpoint.href.replace(/\/+$/, "");
    if (config.projectId !== undefined) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(config.projectId)) {
        throw new Error(
          "Portal connector projectId must be a valid single path segment identifier",
        );
      }
      projectPrefix = `/projects/${encodeURIComponent(config.projectId)}`;
    }
  }
  const token = config.token ?? "";
  const transport = config.transport ?? defaultFetchTransport();

  async function submit(
    kind: "inventory" | "run-record",
    endpointPath: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<SubmissionOutcome> {
    if (!active) {
      return {
        enabled: false,
        delivered: false,
        spooled: false,
        reason: "Portal connector is disabled",
      };
    }
    try {
      await sendWithRetry(
        transport,
        `${endpoint}${endpointPath}`,
        token,
        payload,
        { retries: 1, signal },
      );
      return { enabled: true, delivered: true, spooled: false };
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Portal delivery failed";
      if (config.spoolDir) {
        const spoolPath = writeSpoolEntry(config.spoolDir, {
          kind,
          endpointPath,
          payload,
        });
        return {
          enabled: true,
          delivered: false,
          spooled: true,
          spoolPath,
          reason,
        };
      }
      return { enabled: true, delivered: false, spooled: false, reason };
    }
  }

  return {
    get enabled(): boolean {
      return active;
    },
    submitInventory(
      inventory: SourceTestsV2ImportPayload,
      signal?: AbortSignal,
    ): Promise<SubmissionOutcome> {
      return submit(
        "inventory",
        `${projectPrefix}/source-tests/v2/import`,
        inventory,
        signal,
      );
    },
    submitRunRecord(
      record: LocalRunRecord,
      options?: {
        readonly approvedRevisions?: Readonly<Record<string, string>>;
        readonly signal?: AbortSignal;
      },
    ): Promise<SubmissionOutcome> {
      const reviewClassification = options?.approvedRevisions
        ? classifyReviewStates(record.results, options.approvedRevisions)
        : record.results.map((item) => ({
            testId: item.testId,
            testRevision: item.testRevision,
            status: item.status,
            reviewStatus: "unreviewed" as const,
            acceptedForRelease: false,
          }));
      return submit(
        "run-record",
        `${projectPrefix}/runs/local-records`,
        { record, reviewClassification },
        options?.signal,
      );
    },
    async flushSpool(signal?: AbortSignal): Promise<{
      readonly flushedCount: number;
      readonly remainingCount: number;
    }> {
      if (!active || !config.spoolDir) {
        return { flushedCount: 0, remainingCount: 0 };
      }
      return flushSpoolEntries({
        spoolDir: config.spoolDir,
        endpoint,
        token,
        transport,
        signal,
      });
    },
  };
}
