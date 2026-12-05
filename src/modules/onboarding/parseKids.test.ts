import { describe, it, expect } from "vitest";
import { parseKids, splitKidNames } from "./parseKids";

describe("splitKidNames", () => {
  it("keeps names that contain 'and' in one piece", () => {
    expect(splitKidNames("Alexander")).toEqual(["Alexander"]);
    expect(splitKidNames("Sandy and Brandon")).toEqual(["Sandy", "Brandon"]);
    expect(splitKidNames("Andrea, Alexander & Miranda")).toEqual(["Andrea", "Alexander", "Miranda"]);
  });

  it("splits on commas, & and the whole word 'and', in any case", () => {
    expect(splitKidNames("Emma 8, Jake 5")).toEqual(["Emma 8", "Jake 5"]);
    expect(splitKidNames("Emma AND Jake")).toEqual(["Emma", "Jake"]);
    expect(splitKidNames("Emma&Jake")).toEqual(["Emma", "Jake"]);
  });

  it("trims and drops empty entries", () => {
    expect(splitKidNames(" Emma ,, and  Jake , ")).toEqual(["Emma", "Jake"]);
    expect(splitKidNames("")).toEqual([]);
  });
});

describe("parseKids", () => {
  it("reads names with ages", () => {
    expect(parseKids("Emma 8, Jake 5").map(k => [k.name, k.age])).toEqual([["Emma", 8], ["Jake", 5]]);
    expect(parseKids("Alexander is 6 years old and Mia (3)").map(k => [k.name, k.age])).toEqual([["Alexander", 6], ["Mia", 3]]);
  });

  it("leaves the age unknown when none was given (never invents one)", () => {
    const kids = parseKids("Alexander and Sandy");
    expect(kids.map(k => k.name)).toEqual(["Alexander", "Sandy"]);
    expect(kids.every(k => k.age === undefined && !("age" in k))).toBe(true);
  });

  it("returns nobody for 'no kids' answers and for an age with no name", () => {
    for (const a of ["no kids", "No", "none", "No children", "we have no kids yet", ""]) expect(parseKids(a)).toEqual([]);
    expect(parseKids("8")).toEqual([]);
  });

  it("does not treat a name that starts with 'No' as a no", () => {
    expect(parseKids("Noah 4, Nora").map(k => k.name)).toEqual(["Noah", "Nora"]);
  });
});
