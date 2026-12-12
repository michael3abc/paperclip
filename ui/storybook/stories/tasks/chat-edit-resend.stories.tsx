import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { IssueComment } from "@paperclipai/shared";
import { TaskChatThread } from "@/components/TaskChatThread";
import fixture from "../../../../server/src/__tests__/fixtures/issue-comment-edit-resend.json";

const history = fixture.comments as unknown as IssueComment[];
const original = history.find(comment => comment.metadata?.replacedByCommentId)!;
const reply = history.find(comment => comment.authorType === "agent")!;

function EditAndResend() {
  const [comments, setComments] = useState([{ ...original, metadata: null }, reply]);
  return (
    <div className="flex min-h-dvh flex-col bg-background p-4 text-foreground">
      <TaskChatThread
        comments={comments}
        currentUserId={original.authorUserId}
        onAdd={async () => {}}
        showComposer={false}
        onEditResendComment={async (id, data) => {
          setComments(history.map(comment => comment.metadata?.editOf === id
            ? { ...comment, body: data.body }
            : comment));
        }}
      />
    </div>
  );
}

const meta = {
  id: "task-chat-edit-resend",
  title: "Tasks and conversations/Task creation and lifecycle/Task chat/Edit and resend",
  component: EditAndResend,
  parameters: {
    layout: "fullscreen",
    paperclip: {
      capabilities: ["tasks/discussion"],
      implementation: "production",
      boundary: "fixtures",
      notes: "Production thread and editor with saved comment projections from the server route fixture. The story updates its local history on Send.",
    },
  },
} satisfies Meta<typeof EditAndResend>;

export default meta;
export const LatestMessage: StoryObj<typeof meta> = {};
