import { describe, expect, it } from "vitest";
import {
  approvalFlags,
  segments,
  substratApprovalRefusal,
  substratCalls,
} from "./approval_guard";

describe("segments", () => {
  it("splits at shell separators and joins quoted words", () => {
    expect(
      segments(
        `cd app && substrat plan --why "two words" | tee out; echo 'a b'`,
      ),
    ).toEqual([
      ["cd", "app"],
      ["substrat", "plan", "--why", "two words"],
      ["tee", "out"],
      ["echo", "a b"],
    ]);
  });

  it("keeps escaped characters inside a word", () => {
    expect(segments(`substrat plan --why a\\ b`)).toEqual([
      ["substrat", "plan", "--why", "a b"],
    ]);
  });
});

describe("substratCalls", () => {
  it.each([
    ["substrat plan", ["substrat"]],
    ["npx substrat plan", ["npx", "substrat"]],
    ["pnpm exec substrat plan", ["pnpm", "exec", "substrat"]],
    [
      "pnpm dlx @substrat-run/cli@0.89 plan",
      ["pnpm", "dlx", "@substrat-run/cli@0.89"],
    ],
    [
      "env FOO=1 ./node_modules/.bin/substrat plan",
      ["env", "FOO=1", "./node_modules/.bin/substrat"],
    ],
  ])("finds the CLI in %s", (command, launcher) => {
    expect(substratCalls(command)).toEqual([{ launcher, args: ["plan"] }]);
  });

  it("ignores a mention that isn't a call", () => {
    expect(substratCalls(`echo "substrat plan --approve x"`)).toEqual([]);
    expect(
      substratCalls(`git commit -m "run substrat plan --approve"`),
    ).toEqual([]);
  });
});

describe("approvalFlags", () => {
  it("names --approve only on plan, and every --ack-* flag", () => {
    expect(approvalFlags(["plan", "--approve", "abc"])).toEqual(["--approve"]);
    expect(approvalFlags(["plan", "--approve=abc"])).toEqual(["--approve"]);
    expect(approvalFlags(["push", "--approve"])).toEqual([]);
    expect(
      approvalFlags([
        "promote",
        "demo",
        "--ack-migrations",
        "--ack-permissions=yes",
        "--ack-migrations",
      ]),
    ).toEqual(["--ack-migrations", "--ack-permissions"]);
  });
});

describe("substratApprovalRefusal", () => {
  it.each([
    "substrat plan --approve 27d2a52cfc3e --by me --why ok",
    "npx substrat plan --base refs/substrat/approved --approve 27d2a52cfc3e",
    "pnpm exec substrat promote demo --ack-migrations",
    "cd app && pnpm exec substrat plan --approve=abc",
    "pnpm install && substrat promote demo --version v1 --ack-permissions",
  ])("refuses %s", (command) => {
    expect(substratApprovalRefusal(command)).toMatch(
      /is the user's approval, not yours/,
    );
  });

  it("names every approval flag in one refusal", () => {
    expect(
      substratApprovalRefusal(
        "substrat promote demo --ack-migrations --ack-permissions",
      ),
    ).toMatch(/^--ack-migrations, --ack-permissions are the user's approval/);
  });

  it.each([
    "substrat plan",
    "pnpm exec substrat plan --base refs/substrat/approved",
    "pnpm exec substrat surface",
    "echo '--approve'",
    "git commit -m 'substrat plan --approve'",
    "grep -- --ack-migrations README.md",
  ])("lets %s through", (command) => {
    expect(substratApprovalRefusal(command)).toBeUndefined();
  });
});
