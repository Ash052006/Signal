import { describe, expect, it } from "vitest";
import { SIGNAL_VERSION, buildPingInfo } from "../src/ping.js";

describe("buildPingInfo", () => {
  it("returns pong with both versions", () => {
    expect(buildPingInfo("1.2.3", "v20.11.0")).toEqual({
      message: "pong",
      serverVersion: "1.2.3",
      nodeVersion: "v20.11.0"
    });
  });

  it("exposes the package version", () => {
    expect(SIGNAL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});