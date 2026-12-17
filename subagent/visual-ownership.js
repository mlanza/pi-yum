import { accountingParent } from "./ownership.js";

// App-side projection only: never mutate core terminal facts or processes.
export function visualOwnership(records) {
 const addresses = new Set(records.map(record => record.address));
 const projected = records.map(record => {
  let parent = accountingParent(record) ?? null;
  // Core labels use local IDs on their own machine; App addresses are qualified.
  if (parent && !parent.includes("/") && record.address.includes("/")) {
   const qualified = `${record.address.slice(0, record.address.lastIndexOf("/"))}/${parent}`;
   if (addresses.has(qualified)) parent = qualified;
  }
  return { ...record, parent };
 });
 const byAddress = new Map(projected.map(record => [record.address, record]));
 // A bad external label must not recurse forever or hide an entire family.
 for (const record of projected) {
  const seen = new Set([record.address]);
  let parent = record.parent;
  while (parent && byAddress.has(parent)) {
   if (seen.has(parent)) { record.parent = null; break; }
   seen.add(parent);
   parent = byAddress.get(parent).parent;
  }
 }
 return projected;
}
