import { expect, test } from "bun:test";
import { splitOwners } from "./owners.ts";

test("counts each distinct owner once, splitting only at commas", () => {
  for (const name of ["Sam", "Sales and Rentals", "R&D", "IT/Support", "Lee-Smith Jo", "A; B"]) {
    expect(splitOwners(name)).toEqual([name]);
  }
  expect(splitOwners("Sam, Ana")).toEqual(["Sam", "Ana"]);
  expect(splitOwners(" Sam , , Ana, Sam, sam ")).toEqual(["Sam", "Ana", "sam"]);
  for (const empty of [",", " ", null, undefined]) expect(splitOwners(empty)).toEqual([]);
});
