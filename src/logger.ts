export type LogLevel = "info" | "debug";

let currentLogLevel: LogLevel = "info";

export function setLogLevel(level: LogLevel): void {
  currentLogLevel = level;
}

export function debugLog(message: string, details?: Record<string, unknown>): void {
  if (currentLogLevel !== "debug") return;
  console.error(`${message}${details ? ` ${JSON.stringify(details)}` : ""}`);
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}