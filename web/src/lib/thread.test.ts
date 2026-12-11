import { describe, expect, it } from "vitest";
import { threadTitle, threadTopic } from "./thread";

describe("thread dividers", () => {
  it("ignores reply and forward prefixes, repeated, in several languages", () => {
    for (const s of ["Seed round", "Re: Seed round", "RE: re: Seed round", "Fwd: Re: Seed round", "AW: Seed round", "TR : Seed  round", "Re[2]: Seed round"]) expect(threadTopic(s)).toBe("seed round");
  });
  it("a different subject is a different thread", () => {
    expect(threadTopic("Re: Seed round")).not.toBe(threadTopic("Ski trip"));
  });
  it("shows the subject without prefixes", () => {
    expect(threadTitle("Re: Fwd: Seed round")).toBe("Seed round");
    expect(threadTitle("")).toBe("(no subject)");
  });
  it("does not strip words that only start like a prefix", () => {
    expect(threadTopic("Return policy")).toBe("return policy");
    expect(threadTopic("Trial: extended")).toBe("trial: extended");
  });
});
