import { attributeUsageRequests } from "./usage-attribution";
import { reconcileUsageEffort, type EffortFact } from "./usage-effort";

export function projectDeliveryUsage(
  requests: Parameters<typeof attributeUsageRequests>[0],
  attributionFacts: Parameters<typeof attributeUsageRequests>[1],
  effortFacts: readonly EffortFact[],
) {
  const { allocations, unmatchedEventIds } = attributeUsageRequests(requests, attributionFacts);
  const { records } = reconcileUsageEffort(
    requests.map(({ provider, responseId, model, timestampMs, origins }) => ({
      provider, responseId, model, timestampMs, origins, weight: 1,
    })),
    effortFacts,
  );
  const effortByKey = new Map(records.map(record => [JSON.stringify([record.provider, record.responseId]), record]));
  const rows = allocations.map(allocation => {
    const { provider, responseId } = allocation.request;
    const key = JSON.stringify([provider, responseId]);
    const effort = effortByKey.get(key);
    if (!effort) throw new Error("Usage delivery key mismatch");
    effortByKey.delete(key);
    return { allocation, effort };
  });
  if (effortByKey.size !== 0) throw new Error("Usage delivery key mismatch");
  return { rows, unmatchedEventIds };
}
