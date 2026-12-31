import { useAzureMonitor } from "@azure/monitor-opentelemetry";

// Imported first, so the libraries it watches are patched before anything loads them.
if (process.env.APPLICATIONINSIGHTS_CONNECTION_STRING) useAzureMonitor({ samplingRatio: Number(process.env.TELEMETRY_SAMPLE ?? 0.2) });
