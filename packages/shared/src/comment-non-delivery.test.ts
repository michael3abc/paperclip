import { describe, expect, it } from "vitest";
import { commentNonDeliveryLabel, commentNonDeliverySchema } from "./comment-non-delivery.js";

describe("comment non-delivery contract", () => {
  it.each(commentNonDeliverySchema.shape.reason.options)("explains %s without granting replay", reason => {
    expect(commentNonDeliverySchema.parse({ runId: "6fdd9a34-772f-4825-9280-566c9717f666", reason }).reason).toBe(reason);
    expect(commentNonDeliveryLabel(reason)).toContain("沒有交給 agent；需要處理請重新送出。");
  });
  it("rejects malformed and unknown server projections", () => {
    expect(commentNonDeliverySchema.safeParse({ runId: "bad", reason: "input_before_owner_stop" }).success).toBe(false);
    expect(commentNonDeliverySchema.safeParse({ runId: "6fdd9a34-772f-4825-9280-566c9717f666", reason: "other" }).success).toBe(false);
  });
});
