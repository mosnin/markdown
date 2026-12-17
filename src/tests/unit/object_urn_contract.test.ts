import { expect, it } from "vitest";
import { OBJECT_URN_PATTERN as identifier } from "@/lib/contracts/object_urn";
import { OBJECT_URN_PATTERN as exported } from "@/lib/admetos/objects";
import { BeliefInput } from "@/lib/ledger/drift";

it("shares the same object identifier at the adapter and ledger boundaries", () => {
  expect(exported).toBe(identifier);
  const belief = { kind: "tool_result", ref: "fixture", content: "fixture" };
  for (const [urn, accepted] of [
    ["urn:admetos:poggle:note:note_01", true],
    ["urn:admetos:other:note:note.01", true],
    ["urn:admetos:poggle:note:", false],
    ["urn:admetos:poggle:note:two words", false],
    ["urn:admetos:poggle:note:" + "z".repeat(129), false],
    ["note:1", false],
  ] as const) {
    expect(identifier.test(urn)).toBe(accepted);
    expect(BeliefInput.safeParse({ ...belief, urn }).success).toBe(accepted);
  }
});
