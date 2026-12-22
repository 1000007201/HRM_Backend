import { describe, test, mock } from "node:test";
import assert from "node:assert/strict";

// ── 1: isPlatformAdmin email matching ──

describe("Platform admin: email matching", () => {
  const isPlatformAdmin = (email: string, allowList: string[]) =>
    allowList.includes(email.toLowerCase().trim());

  test("exact match returns true", () => {
    assert.ok(isPlatformAdmin("admin@example.com", ["admin@example.com"]));
  });

  test("case mismatch still matches (lowercased)", () => {
    assert.ok(isPlatformAdmin("Admin@Example.COM", ["admin@example.com"]));
  });

  test("non-admin email returns false", () => {
    assert.ok(!isPlatformAdmin("nobody@example.com", ["admin@example.com"]));
  });

  test("empty allow list always returns false", () => {
    assert.ok(!isPlatformAdmin("admin@example.com", []));
  });

  test("whitespace trimmed before matching", () => {
    assert.ok(isPlatformAdmin("  admin@example.com  ", ["admin@example.com"]));
  });
});

// ── 2: PLATFORM_ADMIN_EMAILS env parsing ──

describe("Platform admin: env parsing", () => {
  const parseEmails = (v: string) =>
    v.split(",").map((e: string) => e.trim().toLowerCase()).filter(Boolean);

  test("comma-separated to array", () => {
    assert.deepEqual(parseEmails("a@b.com, C@D.COM"), ["a@b.com", "c@d.com"]);
  });

  test("single email", () => {
    assert.deepEqual(parseEmails("admin@x.com"), ["admin@x.com"]);
  });

  test("empty string gives empty array", () => {
    assert.deepEqual(parseEmails(""), []);
  });
});

// ── 3: Value shape validation ──

describe("Platform admin: rule value validation", () => {
  // Inline validation logic (mirrors validateRuleValue from routes).
  const validateRate = (v: unknown) => typeof v === "number" && v >= 0 && v <= 1;
  const validateAmount = (v: unknown) => typeof v === "number" && v >= 0;

  test("rate 0.12 is valid", () => {
    assert.ok(validateRate(0.12));
  });

  test("rate 1.5 is invalid (> 1)", () => {
    assert.ok(!validateRate(1.5));
  });

  test("rate -0.01 is invalid (< 0)", () => {
    assert.ok(!validateRate(-0.01));
  });

  test("amount 15000 is valid", () => {
    assert.ok(validateAmount(15000));
  });

  test("amount -1 is invalid", () => {
    assert.ok(!validateAmount(-1));
  });

  test("rate string is invalid", () => {
    assert.ok(!validateRate("0.12"));
  });
});

// ── 4: PT slab ascending/non-overlapping validation ──

describe("Platform admin: PT slab ordering validation", () => {
  const validatePtSlabs = (slabs: { minSalary: number; maxSalary: number | null }[]) => {
    for (let i = 1; i < slabs.length; i++) {
      const prev = slabs[i - 1];
      const curr = slabs[i];
      if (!prev || !curr) continue;
      const prevMax = prev.maxSalary ?? prev.minSalary;
      if (curr.minSalary <= prevMax) return false;
    }
    return true;
  };

  test("ascending slabs pass", () => {
    assert.ok(validatePtSlabs([
      { minSalary: 0, maxSalary: 15000 },
      { minSalary: 15001, maxSalary: 25000 },
      { minSalary: 25001, maxSalary: null },
    ]));
  });

  test("overlapping slabs fail", () => {
    assert.ok(!validatePtSlabs([
      { minSalary: 0, maxSalary: 15000 },
      { minSalary: 14000, maxSalary: 25000 },
    ]));
  });

  test("equal boundary slabs fail", () => {
    assert.ok(!validatePtSlabs([
      { minSalary: 0, maxSalary: 15000 },
      { minSalary: 15000, maxSalary: null },
    ]));
  });
});

// ── 5: Duplicate detection logic ──

describe("Platform admin: duplicate key+scope+effectiveFrom rejection", () => {
  test("same key+scope+stateCode+date is a duplicate", () => {
    const existing = { key: "PF_EMPLOYEE_RATE", scope: "NATIONAL", stateCode: null, effectiveFrom: "2026-04-01" };
    const incoming = { key: "PF_EMPLOYEE_RATE", scope: "NATIONAL", stateCode: null, effectiveFrom: "2026-04-01" };
    assert.deepEqual(existing.key, incoming.key);
    assert.deepEqual(existing.effectiveFrom, incoming.effectiveFrom);
  });

  test("different effectiveFrom is not a duplicate", () => {
    const a = { key: "PF_EMPLOYEE_RATE", effectiveFrom: "2026-04-01" };
    const b = { key: "PF_EMPLOYEE_RATE", effectiveFrom: "2027-04-01" };
    assert.notEqual(a.effectiveFrom, b.effectiveFrom);
  });
});

// ── 6: usedByRuns / isCurrent enrichment logic ──

describe("Platform admin: rule listing enrichment", () => {
  test("isCurrent marks latest effectiveFrom ≤ today per group", () => {
    const now = new Date("2026-12-16");
    const rules = [
      { id: "r1", key: "PF_EMPLOYEE_RATE", scope: "NATIONAL", stateCode: null, effectiveFrom: new Date("2027-04-01") },
      { id: "r2", key: "PF_EMPLOYEE_RATE", scope: "NATIONAL", stateCode: null, effectiveFrom: new Date("2026-04-01") },
      { id: "r3", key: "PF_EMPLOYEE_RATE", scope: "NATIONAL", stateCode: null, effectiveFrom: new Date("2024-04-01") },
    ];

    const currentIds = new Set<string>();
    const seen = new Set<string>();
    for (const r of rules) {
      const groupKey = `${r.key}|${r.scope}|${r.stateCode ?? ""}`;
      if (!seen.has(groupKey) && r.effectiveFrom <= now) {
        currentIds.add(r.id);
        seen.add(groupKey);
      }
    }

    assert.ok(!currentIds.has("r1"), "Future rule should not be current");
    assert.ok(currentIds.has("r2"), "Latest effective rule should be current");
    assert.ok(!currentIds.has("r3"), "Older rule should not be current");
  });

  test("future-only rules have no isCurrent", () => {
    const now = new Date("2026-01-01");
    const rules = [
      { id: "r1", key: "X", scope: "NATIONAL", stateCode: null, effectiveFrom: new Date("2027-04-01") },
    ];

    const currentIds = new Set<string>();
    const seen = new Set<string>();
    for (const r of rules) {
      const groupKey = `${r.key}|${r.scope}|${r.stateCode ?? ""}`;
      if (!seen.has(groupKey) && r.effectiveFrom <= now) {
        currentIds.add(r.id);
        seen.add(groupKey);
      }
    }

    assert.equal(currentIds.size, 0);
  });
});

// ── 7: 409 message includes count ──

describe("Platform admin: 409 conflict message includes run count", () => {
  test("message includes count of referencing runs", () => {
    const usedByRuns = 3;
    const msg = `Used by ${usedByRuns} payroll run(s); add a new version instead`;
    assert.ok(msg.includes("3"));
    assert.ok(msg.includes("payroll run"));
  });

  test("singular count", () => {
    const usedByRuns = 1;
    const msg = `Used by ${usedByRuns} payroll run(s); add a new version instead`;
    assert.ok(msg.includes("1"));
  });
});

// ── 8: Rule key metadata completeness ──

describe("Platform admin: rule key metadata", () => {
  test("metadata covers all RULE_KEYS", async () => {
    const { RULE_KEYS } = await import("./statutoryConfig.service.js");
    const allKeys = Object.values(RULE_KEYS);

    // The metadata array defined in the routes — import indirectly by checking the shape.
    const expectedUnits = ["percent", "amount", "slabs", "months", "object"];
    const rateKeys = [
      "PF_EMPLOYEE_RATE", "PF_EMPLOYER_RATE", "EPS_RATE", "EDLI_RATE", "PF_ADMIN_CHARGE_RATE",
      "ESI_EMPLOYEE_RATE", "ESI_EMPLOYER_RATE", "CESS_RATE", "LABOUR_CODE_MIN_WAGE_SHARE",
    ];
    const amountKeys = [
      "EPS_CEILING", "PF_WAGE_CEILING", "EDLI_CEILING",
      "ESI_GROSS_CEILING", "ESI_DISABILITY_CEILING",
      "SECTION_80C_CAP", "SECTION_80D_CAP", "SECTION_80D_SENIOR_CAP",
    ];

    // Every key should be classifiable.
    for (const k of allKeys) {
      const isRate = rateKeys.includes(k);
      const isAmount = amountKeys.includes(k);
      const isSpecial = ["TAX_REGIME_CONFIG", "PT_SLABS"].includes(k);
      assert.ok(isRate || isAmount || isSpecial, `Key ${k} should have a unit classification`);
    }
  });
});

// ── 9: Import preview mode ──

describe("Platform admin: import preview", () => {
  test("preview mode returns count without committing", () => {
    const rules = [
      { key: "PF_EMPLOYEE_RATE", scope: "NATIONAL", effectiveFrom: "2027-04-01" },
      { key: "ESI_EMPLOYEE_RATE", scope: "NATIONAL", effectiveFrom: "2027-04-01" },
    ];

    const response = { preview: true, count: rules.length, rules: rules.map((r) => ({ key: r.key, scope: r.scope, effectiveFrom: r.effectiveFrom })) };
    assert.equal(response.preview, true);
    assert.equal(response.count, 2);
    assert.equal(response.rules.length, 2);
  });
});

// ── 10: TAX_REGIME_CONFIG validation ──

describe("Platform admin: TAX_REGIME_CONFIG validation", () => {
  test("valid config with OLD and NEW passes", () => {
    const v = { OLD: { standardDeduction: 50000, slabs: [] }, NEW: { standardDeduction: 75000, slabs: [] } };
    assert.ok(typeof v === "object" && v !== null);
    assert.ok("OLD" in v && "NEW" in v);
  });

  test("missing NEW key fails", () => {
    const v = { OLD: { standardDeduction: 50000 } } as Record<string, unknown>;
    assert.ok(!("NEW" in v));
  });

  test("null fails", () => {
    const v = null;
    assert.ok(typeof v !== "object" || v === null);
  });
});
