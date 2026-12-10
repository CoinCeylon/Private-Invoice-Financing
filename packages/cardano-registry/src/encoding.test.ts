import assert from "node:assert/strict";
import { test } from "node:test";
import { cst } from "@meshsdk/core";
import { decodeDatum, encodeDatum, encodeRegister, encodeSpend } from "./encoding.js";

const available = {
  invoiceKey: "11".repeat(32), commitment: "22".repeat(32),
  supplier: "aa".repeat(28), buyer: "bb".repeat(28),
  lender: null, state: "Available" as const, version: 0,
};
const lender = "cc".repeat(28);

test("datum constructor, field order and decoded bytes match the reviewed blueprint", () => {
  const cbor = encodeDatum(available);
  assert.equal(cbor, "d8799f5820" + available.invoiceKey + "5820" + available.commitment +
    "581c" + available.supplier + "581c" + available.buyer + "d87a80d8798000ff");
  assert.deepEqual(decodeDatum(cbor), available);
  for (const [index, state] of ["Available", "Pledged", "Defaulted", "Closed", "Cancelled"].entries()) {
    const datum = { ...available, state: state as typeof available.state, lender: index >= 1 && index <= 3 ? lender : null };
    assert.deepEqual(decodeDatum(encodeDatum(datum)), datum);
  }
  assert.equal(encodeRegister(available), "d8799f" + cbor + "ff");
});

test("all redeemers use the expected constructors and byte strings", () => {
  const actions = [
    encodeSpend("amend", "33".repeat(32)), encodeSpend("pledge", lender),
    encodeSpend("markDefaulted"), encodeSpend("close"), encodeSpend("cancel"),
  ];
  for (const [index, cbor] of actions.entries()) {
    const data = cst.deserializePlutusData(cbor).asConstrPlutusData();
    assert.equal(data?.getAlternative(), BigInt(index));
    assert.equal(data?.getData().getLength(), index < 2 ? 1 : 0);
  }
  assert.equal(actions[0], "d8799f5820" + "33".repeat(32) + "ff");
  assert.equal(actions[1], "d87a9f581c" + lender + "ff");
});

test("malformed datum and public hex fail closed", () => {
  for (const malformed of ["0x" + available.invoiceKey, "aa".repeat(32).toUpperCase(), "11", "gg".repeat(32)]) {
    assert.throws(() => encodeDatum({ ...available, invoiceKey: malformed }));
  }
  assert.throws(() => encodeSpend("pledge", "cc"));
  assert.throws(() => decodeDatum(encodeDatum(available).replace("d8799f", "d87a9f")));
  assert.throws(() => decodeDatum(encodeDatum(available).replace(/00ff$/, "1b0020000000000000ff")));
  assert.throws(() => encodeDatum({ ...available, version: Number.MAX_SAFE_INTEGER + 1 }));
});
