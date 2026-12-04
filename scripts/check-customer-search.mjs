// Checks the shared customer-search rule (src/lib/customerSearch.ts).
// Run: node scripts/check-customer-search.mjs   (Node 22.6+ runs the .ts file directly)
// Made-up demo customers only.
import assert from "node:assert/strict";
import {
  customerMatchesSearch as match,
  searchCustomers,
  normalizeSearchText,
  phoneDigits,
  textMatchesSearch,
} from "../src/lib/customerSearch.ts";

const demo = [
  { id: "1", firstName: "John ", lastName: " Testerson", phone: "(555) 010-1234", email: "john.t@example.com", address: "12 Demo Ln, Sampletown PA" },
  { id: "2", firstName: "Beverly/Wayne", lastName: "Sampleby", phone: "+15550109999", email: "", address: "" },
  { id: "3", firstName: "", lastName: "", company: "Acme Demo Builders", phone: "555-010-7777" },
  { id: "4", firstName: "Siobhán", lastName: "O’Example", phone: null, email: null, address: null },
  { id: "5", firstName: "Johnny", lastName: "Placeholder", phone: "5550105555" },
  { id: "6", firstName: "Mary", lastName: "Mc Fakename", phone: "" },
  { id: "7", name: "Imported Onlyname", phone: "5550100000" },
];
const ids = (q) => searchCustomers(demo, q).map(c => c.id);

// Extra spaces in the stored name, and in the typed text.
assert.ok(match(demo[0], "john testerson"));
assert.ok(match(demo[0], "  John   Testerson "));
// Any word order.
assert.ok(match(demo[0], "testerson john"));
// Couples written with a slash / ampersand.
assert.ok(match(demo[1], "wayne sampleby"));
assert.ok(match(demo[1], "beverly"));
// Company-only and name-only records.
assert.ok(match(demo[2], "acme"));
assert.ok(match(demo[6], "onlyname"));
// Phone typed any way.
assert.ok(match(demo[0], "5550101234"));
assert.ok(match(demo[0], "555-010-1234"));
assert.ok(match(demo[0], "1 555 010 1234"));
assert.ok(match(demo[1], "(555) 010-9999"));
assert.ok(match(demo[1], "9999"));
// Accents and curly apostrophes.
assert.ok(match(demo[3], "siobhan o'example"));
assert.ok(match(demo[3], "oexample"));
// Missing space.
assert.ok(match(demo[5], "mcfakename"));
// Email / address.
assert.ok(match(demo[0], "john.t@example"));
assert.ok(match(demo[0], "demo ln"));
// Null fields never turn into the words "null"/"undefined".
assert.ok(!match(demo[3], "null"));
assert.ok(!match(demo[3], "undefined"));
// Non-matches.
assert.ok(!match(demo[0], "wayne"));
assert.ok(!match(demo[0], "john placeholder"));
// Empty query matches everyone.
assert.equal(ids("").length, demo.length);
// Ranking: the exact/prefix name comes before a looser hit.
assert.deepEqual(ids("john").slice(0, 2), ["1", "5"]);
assert.deepEqual(ids("johnny")[0], "5");
assert.equal(searchCustomers(demo, "john", 1).length, 1);
// Helpers.
assert.equal(normalizeSearchText("  O’Brien-Smith  "), "obrien smith");
assert.equal(phoneDigits("+1 (555) 010-1234"), "5550101234");
assert.ok(textMatchesSearch("Beverly/Wayne Sampleby", "wayne sampleby"));
assert.ok(!textMatchesSearch("Beverly/Wayne Sampleby", "wayne smith"));

// Big list stays quick (1,500 demo customers, 200 searches).
const many = Array.from({ length: 1500 }, (_, i) => ({ id: "m" + i, firstName: "Demo" + i, lastName: "Person" + (i % 37), phone: "555010" + String(i).padStart(4, "0"), address: i + " Sample St" }));
const t0 = performance.now();
for (let i = 0; i < 200; i++) searchCustomers(many, "person" + (i % 37));
const ms = performance.now() - t0;
assert.equal(searchCustomers(many, "Demo1499")[0].id, "m1499"); // past row 1,000
console.log(`customer search checks passed (200 searches over 1,500 customers in ${ms.toFixed(0)} ms)`);
