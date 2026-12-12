import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawnStreaming: vi.fn() }));
vi.mock("@/ipc/utils/spawn_streaming", () => ({
  spawnStreaming: mocks.spawnStreaming,
}));

import { DyadErrorKind } from "@/errors/dyad_error";
import {
  addSubstratReleaseAgeExcludes,
  assertSubstratNodeVersion,
  getSubstratDevEnv,
  isSubstratApiFailure,
  parseSubstratReadyUrl,
} from "./runtime";

describe("isSubstratApiFailure", () => {
  it("spots concurrently reporting the API's failure", () => {
    expect(
      isSubstratApiFailure("[api] pnpm run server exited with code 1\n"),
    ).toBe(true);
  });

  it("ignores a clean exit and the issuer", () => {
    expect(isSubstratApiFailure("pnpm run server exited with code 0")).toBe(
      false,
    );
    expect(isSubstratApiFailure("pnpm run issuer exited with code 1")).toBe(
      false,
    );
    expect(isSubstratApiFailure("[api] error: substrat serve refused: …")).toBe(
      false,
    );
  });
});

describe("parseSubstratReadyUrl", () => {
  it("reads the API port from substrat serve's ready line", () => {
    expect(
      parseSubstratReadyUrl(
        "[api] demo: entry on :32101, in workerd — seated 4 persona(s)\n",
      ),
    ).toBe("http://localhost:32101");
  });

  it("ignores the issuer's banner and other localhost URLs", () => {
    expect(
      parseSubstratReadyUrl("[issuer] dev issuer on http://localhost:52351"),
    ).toBeUndefined();
    expect(
      parseSubstratReadyUrl("sign-in: http://localhost:52351"),
    ).toBeUndefined();
  });
});

describe("getSubstratDevEnv", () => {
  it("hands both ports to the dev script through the environment", () => {
    expect(getSubstratDevEnv({ apiPort: 32101, issuerPort: 52351 })).toEqual({
      PORT: "32101",
      ISSUER_PORT: "52351",
      pnpm_config_pm_on_fail: "ignore",
    });
  });
});

describe("addSubstratReleaseAgeExcludes", () => {
  it("adds the list when there is none", () => {
    expect(
      addSubstratReleaseAgeExcludes(
        "packages:\n  - .\nminimumReleaseAge: 1440\n",
      ),
    ).toBe(
      'packages:\n  - .\nminimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - "@substrat-run/*"\n  - "create-substrat"\n',
    );
  });

  it("writes a file that had no content", () => {
    expect(addSubstratReleaseAgeExcludes("")).toBe(
      'minimumReleaseAgeExclude:\n  - "@substrat-run/*"\n  - "create-substrat"\n',
    );
  });

  it("extends an existing list without touching its entries or later keys", () => {
    const content =
      "minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - left-pad\n  - '@substrat-run/*'\nallowBuilds:\n  esbuild: false\n";
    expect(addSubstratReleaseAgeExcludes(content)).toBe(
      "minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - left-pad\n  - '@substrat-run/*'\n  - \"create-substrat\"\nallowBuilds:\n  esbuild: false\n",
    );
  });

  it("is idempotent", () => {
    const once = addSubstratReleaseAgeExcludes("minimumReleaseAge: 1440\n");
    expect(addSubstratReleaseAgeExcludes(once)).toBe(once);
  });
});

describe("assertSubstratNodeVersion", () => {
  beforeEach(() => mocks.spawnStreaming.mockReset());

  const probe = (stdout: string, code = 0) =>
    mocks.spawnStreaming.mockResolvedValue({
      code,
      stdout,
      stderr: "",
      aborted: false,
      timedOut: false,
    });

  it("accepts Node 22.19 and newer", async () => {
    probe("v22.19.0\n");
    await expect(
      assertSubstratNodeVersion({ cwd: "/app", env: {} }),
    ).resolves.toBeUndefined();
    probe("v24.18.0\n");
    await expect(
      assertSubstratNodeVersion({ cwd: "/app", env: {} }),
    ).resolves.toBeUndefined();
  });

  it("refuses an older Node with a precondition error naming both versions", async () => {
    probe("v20.11.1\n");
    await expect(
      assertSubstratNodeVersion({ cwd: "/app", env: {} }),
    ).rejects.toMatchObject({
      kind: DyadErrorKind.Precondition,
      message: expect.stringMatching(/22\.19\.0 or newer.*20\.11\.1/),
    });
  });

  it("explains a missing Node", async () => {
    mocks.spawnStreaming.mockImplementationOnce(async () => {
      throw new Error("spawn node ENOENT");
    });
    await expect(
      assertSubstratNodeVersion({ cwd: "/app", env: {} }),
    ).rejects.toMatchObject({ kind: DyadErrorKind.Precondition });
  });

  it("probes Node with the environment the app will run with", async () => {
    probe("v24.18.0\n");
    const env = { PATH: "/managed/node/bin" };
    await assertSubstratNodeVersion({ cwd: "/app", env });
    expect(mocks.spawnStreaming).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "node",
        args: ["--version"],
        cwd: "/app",
        env,
      }),
    );
  });
});
