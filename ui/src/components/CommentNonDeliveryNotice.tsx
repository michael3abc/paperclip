import { commentNonDeliveryLabel, type CommentNonDelivery } from "@paperclipai/shared";

export function CommentNonDeliveryNotice({ notice }: { notice: CommentNonDelivery }) {
  return <p role="status" className="px-1 text-xs text-destructive" data-testid="comment-non-delivery">
    {commentNonDeliveryLabel(notice.reason)}
  </p>;
}
