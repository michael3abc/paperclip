// Group errors and persisted turn notes can predate the English UI.
// Keep translations scoped to system messages, never the conversation text.
const messages = new Map([
  ["請使用個人登入工作階段。", "Sign in with your personal account."],
  ["請只點名群組內的成員。", "Only members of this group can be selected."],
  ["請先選擇發言成員。", "Select a member to reply."],
  ["輪流討論至少需要兩位成員，發言次數不能少於人數。", "Select at least two members and allow one turn per member."],
  ["找不到群組。", "Group not found."],
  ["成員暫停、已終止或無法接收訊息。", "A member is unavailable. Refresh the group or select other members."],
  ["無法存取成員所屬專案。", "You do not have access to a member’s project."],
  ["找不到討論串。", "Thread not found."],
  ["只能加入同公司的現有成員。", "Choose agents from this company."],
  ["請先停止該成員正在參與的討論。", "Stop the discussion before removing a participant."],
  ["這則訊息的識別碼已使用。", "This message has already been submitted. Refresh the thread."],
  ["討論尚未結束。請先補充文字或停止討論。", "A discussion is in progress. Add a note or stop the discussion first."],
  ["未完成發言，請檢查成員狀態。", "No reply. Check the member’s status."],
  ["成員結束工作但沒有留下答覆。", "Finished without a reply."],
  ["等候超過 30 分鐘，已停止接話。", "Timed out after 30 minutes. Discussion stopped."],
  ["發言者已變更。", "The speaker changed. Refresh the thread."],
  ["找不到討論。", "Discussion not found."],
  ["無法送出或接收發言，請檢查成員與權限。", "Delivery failed. Check members and permissions."],
]);

export function groupSystemMessage(value: string | undefined, fallback: string) {
  if (!value) return fallback;
  return messages.get(value) ?? (/\p{Script=Han}/u.test(value) ? fallback : value);
}
