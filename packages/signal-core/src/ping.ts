export const SIGNAL_VERSION = "0.1.0";

export interface PingInfo {
  message: "pong";
  serverVersion: string;
  nodeVersion: string;
}

/** Build the deterministic payload returned by the signal_ping tool. */
export function buildPingInfo(serverVersion: string, nodeVersion: string): PingInfo {
  return {
    message: "pong",
    serverVersion,
    nodeVersion
  };
}