import { describe, expect, it } from "vitest";
import { expandPatchSearchTerms } from "../src/utils/search-ui.js";

describe("patch search aliases", () => {
  it("expands stage language into useful patch search terms", () => {
    expect(expandPatchSearchTerms("warm")).toEqual(["warm", "mellow", "soft", "rhodes", "electric piano"]);
    expect(expandPatchSearchTerms("RNB")).toContain("electric piano");
    expect(expandPatchSearchTerms("worship")).toContain("choir");
    expect(expandPatchSearchTerms("A017")).toEqual(["a017"]);
    expect(expandPatchSearchTerms("")).toEqual([]);
  });
});
