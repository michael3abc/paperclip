import { z } from "zod";

/** Read-only presentation. This record grants no delivery or retry authority. */
export const commentNonDeliverySchema = z.object({
  runId: z.string().guid(),
  reason: z.enum(["input_before_owner_stop", "retry_input_superseded", "retry_source_cancelled", "invalid_input"]),
}).strict();
export type CommentNonDelivery = z.infer<typeof commentNonDeliverySchema>;

export function commentNonDeliveryLabel(reason: CommentNonDelivery["reason"]): string {
  switch (reason) {
    case "input_before_owner_stop": return "這則訊息在你按停止之前送出，沒有交給 agent；需要處理請重新送出。";
    case "retry_input_superseded": return "這則訊息已被較新的輸入取代，沒有交給 agent；需要處理請重新送出。";
    case "retry_source_cancelled": return "這則訊息的重試鏈已被取消，沒有交給 agent；需要處理請重新送出。";
    default: return "這則訊息未通過交付檢查，沒有交給 agent；需要處理請重新送出。";
  }
}
