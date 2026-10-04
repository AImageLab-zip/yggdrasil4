import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { patientDateShift, randomDateShift, shiftDA, shiftDT } from "../src/dates.ts";
import { importUidKey } from "../src/uid.ts";
import { SECRET, uidKey } from "./helpers.ts";

describe("shiftDA", () => {
  it("moves dates by whole days across months, years and leap days", () => {
    expect(shiftDA("20200301", -1)).toBe("20200229");
    expect(shiftDA("20210101", -1)).toBe("20201231");
    expect(shiftDA("20200102", 365)).toBe("20210101");
    expect(shiftDA("2020.01.02", -2)).toBe("20191231");
  });

  it("rejects invalid dates and ranges", () => {
    for (const value of ["20230230", "2020010", "20201301", "20200101-20200201", "Doe", ""]) {
      expect(shiftDA(value, -1), value).toBeUndefined();
    }
    expect(shiftDA("10000101", -1)).toBeUndefined();
  });
});

describe("shiftDT", () => {
  it("moves the date and keeps time, fraction and offset", () => {
    expect(shiftDT("20200301101010.123456+0100", -1)).toBe("20200229101010.123456+0100");
    expect(shiftDT("20200301-0500", -1)).toBe("20200229-0500");
    expect(shiftDT("2020030110", 1)).toBe("2020030210");
  });

  it("keeps the precision of a year or a month", () => {
    expect(shiftDT("2020", -1)).toBe("2019");
    expect(shiftDT("202003", -1)).toBe("202002");
  });

  it("rejects invalid date-times", () => {
    for (const value of ["20200230", "2020013", "20200101101", "20200101-20200201", "x"]) {
      expect(shiftDT(value, -1), value).toBeUndefined();
    }
  });
});

describe("randomDateShift", () => {
  it("is between 1 and 3652 days into the past", () => {
    for (let i = 0; i < 1000; i++) {
      const shift = randomDateShift();
      expect(Number.isInteger(shift) && shift <= -1 && shift >= -3652).toBe(true);
    }
  });
});

describe("patientDateShift", () => {
  const patient = "01928c4e-7d1a-7c3b-9f2e-1a2b3c4d5e6f";

  it("is the HMAC of the patient ID, between 1 and 3652 days back", async () => {
    const mac = createHmac("sha256", SECRET).update(`date-shift:${patient}`, "utf8").digest();
    const shift = await patientDateShift(uidKey, patient);
    expect(shift).toBe(-((mac.readUInt32BE(0) % 3652) + 1));
    expect(shift).toBeLessThanOrEqual(-1);
    expect(shift).toBeGreaterThanOrEqual(-3652);
  });

  it("is the same for every uploader and differs between patients", async () => {
    const again = await importUidKey(new Uint8Array(SECRET));
    expect(await patientDateShift(again, patient)).toBe(await patientDateShift(uidKey, patient));
    const shifts = new Set<number>();
    for (let n = 0; n < 20; n++) {
      shifts.add(await patientDateShift(again, `01928c4e-7d1a-7c3b-9f2e-1a2b3c4d5e${n + 10}`));
    }
    expect(shifts.size).toBeGreaterThan(15);
  });
});
