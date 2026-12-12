import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ApiError } from "@/api/api-error";
import { errorCopy } from "@/api/errors";
import { TaskChatComposer } from "@/components/task-chat/TaskChatComposer";

type Scenario = "progress" | "too-large" | "stalled";

function AttachmentUpload({ scenario }: { scenario: Scenario }) {
  return (
    <div className="mx-auto max-w-2xl">
      <TaskChatComposer
        workMode="standard"
        onAdd={async () => undefined}
        onAttachImage={async (_file, options) => {
          if (scenario === "too-large") {
            const message = "Attachment is larger than the 50 MB limit. File size: 60 MB.";
            throw new ApiError(message, 422, { error: message });
          }
          if (scenario === "stalled") {
            throw new ApiError(errorCopy("attachment_upload_stalled").body, 408, { error: "attachment_upload_stalled" });
          }
          options?.onProgress?.(37);
          return new Promise<void>((resolve) => {
            options?.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }}
      />
    </div>
  );
}

const meta = {
  id: "feature-composer-attachment-upload",
  title: "Tasks and conversations/Steering and queued messages/Attachment upload",
  component: AttachmentUpload,
  parameters: {
    layout: "padded",
    paperclip: {
      capabilities: ["steering/drafts"],
      status: "current",
      implementation: "production",
      boundary: "fixtures",
      notes: "The production composer renders the progress and error callbacks from a fixture. Browser transport, authorization and attachment persistence are covered separately.",
    },
  },
  play: async ({ args, canvasElement }) => {
    const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File(["fixture"], "sample-video.mp4", { type: "video/mp4" }));
    const canvas = within(canvasElement);
    const status = args.scenario === "progress" ? "Uploading 37%"
      : args.scenario === "too-large" ? "Attachment is larger than the 50 MB limit. File size: 60 MB."
        : "Upload stalled. Check the connection and try again.";
    await expect(await canvas.findByText(status)).toBeVisible();
  },
} satisfies Meta<typeof AttachmentUpload>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Progress: Story = { args: { scenario: "progress" } };
export const TooLarge: Story = { args: { scenario: "too-large" } };
export const Stalled: Story = { args: { scenario: "stalled" } };
