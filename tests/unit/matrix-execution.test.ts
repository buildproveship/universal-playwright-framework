// Test classification: unit
// Review status: Not Reviewed
// Evidence: synthetic
// Scope: Exercises BPSRUN-109 matrix profile expansion, Playwright context option mapping, offline/CDP network emulation, honest CDP fallback, and result tagging.
import { describe, expect, it } from "vitest";
import {
  applyNetworkProfile,
  buildMatrixProfiles,
  NETWORK_PRESETS,
  tagResultWithMatrixProfile,
  toPlaywrightContextOptions,
} from "../../src/matrix/v1";

describe("BPSRUN-109 network, geolocation, timezone, and locale matrix", () => {
  it("expands bounded Cartesian matrix profiles and enforces maxProfiles", () => {
    const profiles = buildMatrixProfiles({
      network: ["slow-3g", "offline"],
      geolocation: [{ label: "tokyo", latitude: 35.6762, longitude: 139.6503 }],
      timezone: ["Asia/Tokyo", "UTC"],
      locale: ["ja-JP"],
    });
    expect(profiles).toHaveLength(4);
    expect(profiles[0].profileId).toBe(
      "net=slow-3g|geo=tokyo%4035.6762%2C139.6503|tz=Asia%2FTokyo|loc=ja-JP",
    );
    expect(profiles[2].network).toEqual(NETWORK_PRESETS.offline);

    expect(() =>
      buildMatrixProfiles({
        network: ["offline", "slow-3g", "4g"],
        timezone: ["UTC", "America/New_York"],
        maxProfiles: 4,
      }),
    ).toThrow(RangeError);
  });

  it("maps profiles to Playwright BrowserContextOptions and applies offline/CDP throttling", async () => {
    const [slow3g, offline] = buildMatrixProfiles({
      network: ["slow-3g", "offline"],
      geolocation: [{ latitude: 51.5074, longitude: -0.1278, accuracy: 20 }],
      timezone: ["Europe/London"],
      locale: ["en-GB"],
    });

    const opts = toPlaywrightContextOptions(offline);
    expect(opts).toEqual({
      geolocation: { latitude: 51.5074, longitude: -0.1278, accuracy: 20 },
      permissions: ["geolocation"],
      timezoneId: "Europe/London",
      locale: "en-GB",
      offline: true,
    });

    const calls: { method: string; params?: Record<string, unknown> }[] = [];
    let offlineSet = false;
    const context = {
      setOffline: (value: boolean) => {
        offlineSet = value;
        return Promise.resolve();
      },
      newCDPSession: () =>
        Promise.resolve({
          send: (method: string, params?: Record<string, unknown>) => {
            calls.push({ method, params });
            return Promise.resolve();
          },
        }),
    };

    const cdpRes = await applyNetworkProfile(context, {}, slow3g);
    expect(cdpRes).toEqual({ applied: true, mode: "cdp" });
    expect(calls[1].params).toEqual({
      offline: false,
      latency: NETWORK_PRESETS["slow-3g"].latencyMs,
      downloadThroughput:
        NETWORK_PRESETS["slow-3g"].downloadThroughputBytesPerSec,
      uploadThroughput: NETWORK_PRESETS["slow-3g"].uploadThroughputBytesPerSec,
    });

    const offRes = await applyNetworkProfile(context, {}, offline);
    expect(offRes).toEqual({ applied: true, mode: "offline" });
    expect(offlineSet).toBe(true);

    const noCdpRes = await applyNetworkProfile(
      { setOffline: () => Promise.resolve() },
      {},
      slow3g,
    );
    expect(noCdpRes.applied).toBe(false);
    expect(noCdpRes.mode).toBe("none");
  });

  it("tags execution results with the active environment profile", () => {
    const [profile] = buildMatrixProfiles({
      network: ["4g"],
      locale: ["fr-FR"],
    });
    const tagged = tagResultWithMatrixProfile(
      { testId: "checkout-1", status: "passed" },
      profile,
      ["@smoke"],
    );
    expect(tagged.environmentProfile.profileId).toBe("net=4g|loc=fr-FR");
    expect(tagged.tags).toEqual(["@smoke", "@profile=net=4g|loc=fr-FR"]);
  });

  it("generates collision-free profileIds even when labels contain delimiters or share names", () => {
    const [withDelimiter] = buildMatrixProfiles({
      geolocation: [{ label: "a|UTC", latitude: 0, longitude: 0 }],
    });
    const [separateFields] = buildMatrixProfiles({
      geolocation: [{ label: "a", latitude: 0, longitude: 0 }],
      timezone: ["UTC"],
    });
    expect(withDelimiter.profileId).not.toBe(separateFields.profileId);

    const sameLabelProfiles = buildMatrixProfiles({
      geolocation: [
        { label: "home", latitude: 10, longitude: 20 },
        { label: "home", latitude: 30, longitude: 40 },
      ],
    });
    expect(sameLabelProfiles[0].profileId).not.toBe(
      sameLabelProfiles[1].profileId,
    );
  });
});
