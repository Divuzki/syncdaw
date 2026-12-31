import { useAzureMonitor } from "@azure/monitor-opentelemetry";

/** These addresses contain secrets (invite links, Google's one-time codes), so monitoring never sees them. */
const PRIVATE = /^\/(join|api\/invites|api\/auth\/google)\//;

// Imported first, so the libraries it watches are patched before anything loads them.
if (process.env.APPLICATIONINSIGHTS_CONNECTION_STRING)
  useAzureMonitor({
    samplingRatio: Number(process.env.TELEMETRY_SAMPLE ?? 0.2),
    instrumentationOptions: { http: { enabled: true, ignoreIncomingRequestHook: (req: { url?: string }) => PRIVATE.test(req.url ?? "") } as never },
  });
