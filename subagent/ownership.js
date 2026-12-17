// Shared by launch, adoption, management scopes and the App's visual projection.
export function ownershipLabels(parentId) {
 return {
  subagent: "true",
  "subagent.relationship": parentId ? "child" : "peer",
  ...(parentId ? { "subagent.parentId": parentId } : {}),
 };
}

export function accountingParent(record) {
 if (record.labels?.subagent === "true") {
  if (record.labels["subagent.relationship"] === "peer") return undefined;
  if (record.labels["subagent.relationship"] === "child") return record.labels["subagent.parentId"] || undefined;
 }
 return record.parent ?? undefined;
}
