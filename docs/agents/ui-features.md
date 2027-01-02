# ui-features

## Orbit dark workspace

Orbit uses the user’s existing dark theme in both workspace layouts. It leaves
the design sandbox and light theme intact. The sidebar remains resizable.
Workspace dropdowns, including the organization switcher, share the Orbit
palette even when rendered outside the shell. Agent metrics, profile, skills
and both recent task list states use one glass layer per tile. Keep hover
and keyboard focus visible without filtering each row.
The top bar opens one inspector. On desktop it resizes the main content as it
slides in, keeps its width when reopened and stays open across chat switches.
On phones it slides in from the right at full width. The mobile Tasks sheet
paints the workspace wallpaper behind its own glass, including the current
session image. Progress, participation and TODO groups share the desktop
palette, dimming and blur. Each account's choices stay in its local browser.
The same tabs retain
documents, browser controls, progress, decisions and conversation TODO actions.

The Tasks tab gets recent rows from the board's permission-filtered participant
list for the active chat agent. This includes assignments, tasks the agent created
and tasks with participation such as comments. Cache by account, company and
agent. On a switch, show only rows for the new scope, including while loading.
Keep progress and TODO tied to the specific chat. Omit recent rows already
represented by linked open TODOs or conversation handoffs. Show up to two items
per group from the latest 48 open rows. The count reflects the displayed items.
Short subjects leave stored titles intact. The full list uses the same agent
filter. The new-task dialog starts with the active agent selected.

The picture button on the top bar controls the Orbit, mist and plain backgrounds,
dimming, glass blur and the accent color. Select one of five swatches or use
the color picker. The accent tints glass edges, menus, document and attachment
rows, selected items, the send button and the thinking ring. Dark custom colors
are lightened for controls. Browser preferences are scoped to the signed-in
user. Existing settings without a valid accent keep their wallpaper, dimming
and blur and use lavender. Reset restores all four defaults.
A custom raster image stays in memory for this workspace session. Changing
accounts invalidates the displayed task list and removes custom images.

Empty conversations show the current agent's avatar. A ring around the live
agent's avatar indicates thinking before the first output or while reasoning
streams. Keep the image still. Stop the ring for tools, replies, pending
decisions and finished turns. Reduced motion disables rotation and panel motion.
The Orbit background and its picker thumbnail share one image embedded in the
built stylesheet. The external entry can refuse a separate JPEG request. When
verifying a release, check the stylesheet served by the external entry and
switch agents and tabs with standalone wallpaper requests blocked.
The Orbit artwork comes from the supplied Midnight Lavender Orbit theme.
Its attribution and license are in the workspace stylesheet.

## Final replies containing unexecuted tool text (HOM-1125)

Only server-materialized final run replies are inspected for a contiguous trailing
group of Qwen XML or Hermes JSON `<tool_call>` blocks outside Markdown fenced and
inline code. Truncated XML with a tool/function opening is included; blocks in the
middle of an explanation are excluded. The server retains the unchanged body and
stores `metadata.unexecutedToolCallText` with ordered unique `tools`, `formats`
(`qwen_xml` / `hermes_json`), `callCount` and the UTF-16 suffix `start` offset in the
existing comment JSON. Heartbeat presentation decisions add
`unexecuted_tool_call_text`. Ordinary user and explicit agent API comments are not
inspected; callers cannot supply this server-owned metadata.

Chat and Classic show a persistent Traditional Chinese notice beside that reply,
listing the tool names and explaining that the written calls were not executed.
The raw suffix is collapsed by default behind an accessible disclosure and renders
as inert text, including any links or commands. Copying the comment retains its
original body. There is no execute/resend control, migration, status change,
automatic continuation, admission change or retry. This is a textual presentation
heuristic, not provider execution telemetry; historical comments are not backfilled.

## Task browser (HOM-1057)

`IssueDetail` shows **查看瀏覽器** for an active task-browser session, with
**Agent 請你接手** and the agent's reason when takeover is requested. Only signed-in
human instance administrators who are active members of the task company can
use the viewer. Agent credentials, board keys and implicit local-board identity
are rejected. Session company/task IDs must match the authorized task.

The companion has no Paperclip event stream: this visible task polls status every
five seconds and stops when hidden or disabled. Before a viewer is shown, a status
failure offers **重新整理**; an open viewer stops input and retries the status
automatically (1, 2, 5, 10, then every 30 seconds). Opening the dialog loads `/api/task-browser/novnc/core/rfb.js` dynamically
and mints a fresh single-use, 60-second ticket. WS upgrade repeats cookie, Origin,
membership and current ready-session checks. A replaced or closed session cannot
reuse an old ticket. Both binary WS peers close together; 30-second ping/pong
keeps idle viewers alive and detects lost peers.

The viewer declares `aria-modal="true"`, so task archive/navigation shortcuts
remain blocked while the dialog owns the keyboard, including view-only mode.
noVNC starts view-only and always fits the viewport. When connected and ready
under agent control, a primary mouse press or single touch on the canvas takes
control, refetches status, and replays that first click only after the returned
status confirms this viewer's lease. The canvas then receives keyboard focus.
Pending operations cannot issue another takeover; failure, disconnect, or a
replaced viewer cannot replay input. Another human's control is never taken.
Status failures disable input. The companion independently filters keyboard,
pointer and clipboard input by controller user ID. Takeover and release write task
activity records containing only session ID and, for automatic release, a reason;
never browser content. See `docs/api/issues.md` and `doc/instance-configuration.md`
for endpoints and configuration.

### Automatic control return (HOM-1173, Owner 2026-12-09)

There are no control buttons under the viewer: no 接手/交回, 原始大小,
重新連線, 重新整理狀態 or 關閉瀏覽器. A press on the screen is the only way to take
control, and control returns to the agent by itself:

- Each mounted viewer has a random `viewerId` that stays the same across its
  reconnects. A take sends it and gets a `lease` for that control episode. Input is
  enabled only while status shows `control.lease` equal to this viewer's lease, so
  another viewer of the same user, a later person or an automatic release ends it.
- A press outside the viewer region (`data-task-browser-region`: the dialog
  content or the side-panel tab body), switching side-panel tabs, closing the
  dialog, unmounting the task or `pagehide` releases this viewer's lease once.
  The release uses `keepalive` and two retries; the server ignores a stale lease.
  Window blur does not release, so Chrome native prompts, typing and login
  verification in another app keep control.
- A take that finishes after the user left releases its new lease at once and
  never replays the first click.
- A dropped connection reconnects automatically with backoff (1, 2, 5, 10, then
  every 30 seconds) and the same `viewerId`. A hidden page disconnects; the server
  keeps the control for a 120-second grace period after the last connection of
  that viewer closes, and a reconnect within it keeps control. After the grace
  period the server returns control to the agent and writes a system activity
  event `task_browser.release` with the reason.
- The browser, its tabs and profile stay open after a return. Only the agent's
  own tool closes the session.

### Side-panel tab (HOM-1101)

Task and Agent Chat side panels (conversations and ordinary tasks) offer a
**瀏覽器** tab beside Tasks, the `task-browser` kind (singleton id `task-browser`,
full-bleed, distinct from the upstream `browser` companion kind). It exists only
for a signed-in human instance administrator (`taskBrowserEnabled`); agents never
see it. The dialog and the tab share `TaskBrowserViewer` and one status query
(`["task-browser", issueId]`, 5-second visible polling, one poll leader per task).

- An active (starting/ready) session shows **瀏覽器** in the **+** menu and opens
  the tab once per session id without taking selection. A takeover request opens
  and selects it once per session id + request, marks it **瀏覽器 · 請你接手** and
  shows the agent's reason; when the panel itself is closed, `IssueDetail` opens it.
  The once-only record is per-browser localStorage (`task-browser-arrivals`), so a
  tab the Owner closed does not return for the same session. A closed session shows
  **瀏覽器已關閉** and is never reopened.
- VNC connects only while the tab is selected and the page visible. Switching tabs
  or hiding the page disconnects and clears the canvas; coming back mints a new
  single-use ticket for the same `viewerId`, so control held within the server
  grace period continues. Input follows the same lease rule as the dialog. The
  view fits the panel width.
- A press in Chat or anywhere outside the tab body returns control (HOM-1173).
- The panel is not modal, so the viewer container carries
  `data-task-browser-viewer` and is part of
  `KEYBOARD_SHORTCUT_TEXT_INPUT_SELECTOR`; keystrokes there never trigger task or
  inbox shortcuts, including while view-only.

### Personal browser (HOM-1171)

With the instance personal profile configured, **Linux Chrome** stays in the
task and Agent Chat resource menu for eligible signed-in admins. It opens the
named consent profile only on explicit selection while idle or on **開啟 Linux
Chrome** in the restored tab. An existing session attaches without an open
request. The singleton tab uses the **Linux Chrome** label for that profile.
An automation session keeps the existing **瀏覽器** entry.

If a different task in this company holds the profile, the same tab attaches to
that task through its current viewer authorization and links to its
`#task-browser` tab. The companion retains the current controller. Closing a
tab disconnects the viewer. Closing the browser releases the session but keeps
the named profile and its consent marker for the next open.

HOM-1219 uses **Tiny11 Chrome** for the same menu item and saved tab when the
companion selects the Tiny11 backend. An existing Linux consent session keeps
its label until it ends. The viewer shows offline and lock holder state and
explains a refused takeover. An offline Tiny11 viewer reconnects to its own
session. The same viewer-bound lease and handback rules apply to both backends.

When the companion offers a second personal desktop, **+** lists both by name.
Choosing the alternate opens the singleton tab after authorization succeeds.
Close the current viewer before switching. Busy or unavailable desktops leave
the other one untouched. No agent gains desktop access through this menu.

HOM-1256: QEMU sends no cursor shape for the Tiny11 guest, so the Tiny11 viewer
sets noVNC `showDotCursor`. A local dot follows the pointer in the same frame
while the guest redraws. A visible guest cursor shape replaces the dot, and the
drag capture overlay copies the current cursor. Linux viewers keep their existing
cursor behavior. An open viewer gets the dot after a page reload.

### Per-agent Chrome profiles (HOM-1197)

When the companion policy credential is configured, board users can edit
**瀏覽器設定檔** in the agent's Harness / Runtime form. The dropdown shows
company-local directory names and Chrome display labels. Operators can inherit
the host defaults, allow temporary browsers only, or save an ordered list.
The first consent entry is the **開啟 Linux Chrome** choice for that agent's
assigned tasks and conversations. An existing task browser uses its saved
session when a viewer attaches. Named launches recheck the current policy.

### Keypad and paste (HOM-411, Owner 2026-12-09)

The companion's x11vnc resolves keysyms against the remote X keymap, where
NumLock is off. While this user owns input, `TaskBrowserViewer` captures key
events on the viewer before noVNC (`ui/src/lib/task-browser-keys.ts`):

- NumLock-on keypad digits without Ctrl/Alt/Meta go out as main-row digits.
  Without this, noVNC's `KP_n` reaches the remote page as End/ArrowDown/PageUp/Insert.
  The NumLock key is not forwarded, because each `event.key` already reflects
  the local NumLock state. NumLock-off navigation and keypad operators remain
  with noVNC.
- Ctrl/Cmd+V and Shift+Insert are hidden from noVNC but not prevented, so the
  browser fires a native `paste` event with the local clipboard. The viewer then
  types that text: first held remote modifiers are released, then each character
  is sent as a keysym. Trailing line breaks are dropped so a copied line cannot
  submit a form. Pastes over 10,000 characters are refused with a notice.
  x11vnc maps only a few characters outside the US keymap per session (CJK,
  accents, symbols), so pastes containing them show a warning to check the
  result. A ClientCutText followed by remote Ctrl+V did not paste with this x11vnc
  build and cannot carry non-Latin-1 text, so it is not used.
- View-only viewers intercept nothing. The companion's per-controller input
  filter still applies to every typed key.

### Touch keyboard (HOM-1195)

On a device with a coarse pointer, the connected viewer shows **鍵盤** inside
the viewer region while this viewer owns input. Tap the remote field, then tap
**鍵盤** to open the system keyboard without returning control. Long-press the
focused keyboard area to open the system paste menu.

The local field uses the base text size to avoid iOS focus zoom and disables
autocapitalization, autocorrection, autocomplete and spellcheck. The viewer
releases remote modifiers before forwarding committed text, Backspace, Return
or paste. IME text goes out once at commit. System paste follows the same limit,
trailing newline handling and non-ASCII warning as desktop paste. The field
blurs and disappears when control is lost, the viewer disconnects or the user
leaves. The companion's x11vnc keymap applies to all forwarded text.

### Tiny11 native paste (Owner 2026-12-12)

QEMU's VNC server resolves keysyms to unshifted US keys, so typed paste lost
case, shifted symbols and Chinese on Tiny11. A Tiny11 viewer pastes through the
guest clipboard instead. The paste shortcut, `paste` event and limits above
change as follows:

- The viewer offers the local text with noVNC `clipboardPasteFrom` (VNC extended
  clipboard). QEMU's `qemu-vdagent` channel hands it to the Windows clipboard
  through the guest SPICE agent. After 200 ms the viewer presses Ctrl+V as
  scancodes. Control goes down before Shift, Alt and Win are released, so a
  held Cmd or Alt is never released alone to open the Start or Chrome menu.
  Control stays down while the local Left Control is still held.
- Text goes as copied, including line breaks. Over 96 KB of UTF-8, counting
  each line break as CRLF the way noVNC sends it, is refused with a notice.
  noVNC's Deflator drops compressed output past its first 100 KiB chunk, and
  QEMU then closes the connection on the short payload; on the real VM a
  456 KB paste of hard-to-compress text disconnected the viewer, while 96 KiB
  of random ASCII pasted intact. There is no non-ASCII warning.
- The touch keyboard types committed US text with explicit Shift chords.
  Committed text a US keyboard cannot type (Chinese, accents) and system paste
  go through the clipboard.
- The viewer cannot detect whether the guest agent runs, because QEMU always
  advertises the extended clipboard. Deploy the VM channel and guest agent
  before a viewer with this behavior. Linux viewers are unchanged.

Moved verbatim from `AGENTS.md` on 2026-11-13. These rules and records stay binding; read this file before acting on the topic. Sidebar status, coordinator sidebar, PDF preview, live work cards, worker-card collapse UI

Worker-card collapse is presentation only. The session-bridge proof endpoint
requires the current main's project/worker policy and issue read permission,
server session authority, the exact accepted native input and a saved successful
result. Pending input/questions and newer runs deny completion. The Bridge must
also prove its current turn, saved response and settled tools; idle alone is not
completion. Reuse execution-status delivery and control events, including session
publication after terminal status, without adding a card polling loop. Preserve
main/manual/pinned cards and all histories. Dedicated `workerCardOnly` keys can
only GET proof/events; never expose native controls, inbox or other API routes
to observers. See `doc/execution-semantics.md`.
Antigravity has no native input/turn ID: require the paired Bridge's persisted
`ccpocket.antigravity-turn-receipt.v1`, separately accepted bridgeInputId/prompt
hash, saved-answer hash and positive native turn counter. Never relabel host IDs
as native IDs, backfill old results or waive current authority/activity gates.
Worker-card control events may use the server privacy binding only behind current
issue authorization. Do not broaden generic status events with that binding:
their native/canonical legacy identity projection remains unchanged.

The Coordinator sidebar's Agents section includes the person's company-scoped
primary agent alongside `ceo` and `pm` roles and agents the person starred;
preserve lifecycle, service-account
and membership visibility restrictions regardless of primary selection or stars.
Pin the primary agent first and sort the remaining agents alphabetically.
Do not add a worker expansion control or change dispatch to implement this filter.
Agents list rows and the agent detail header expose AgentChatPinButton. Chat visibility
is a separate company/person/agent preference: agent_memberships.chat_pinned is
nullable (null = existing primary/CEO/PM/star inclusion, true = explicitly show,
false = explicitly hide). GET resource-memberships returns agentChatPins with only
explicit boolean entries; agent PUT accepts chatPinned.
Coordinator project navigation pins coexist with this personal chat preference;
pinning a project does not change chat visibility or primary-agent identity. Project rows in Recents and pinned navigation expand recent tasks in place through one button with aria-expanded; they do not navigate to the project task page. Unpin never leaves the
agent, clears its star, or changes primary-agent identity. Pin rejoins a left agent
without selecting it as primary. The UI uses the same effective visibility helper
for the button and sidebar, so an automatically listed primary starts with Unpin.
No chat is created by pinning. Existing preferences are not backfilled or changed.
Keep the control visible on mobile, stop row-link navigation, disable until data
loads/during saving, and preserve rollback/error toasts. Process accounts and
terminated/pending agents have no pin control. Hide chat pins when Agent Chat is
disabled. Both Agents page variants use the same control. The primary crown remains
visible in the roster/detail even when that agent's chat entry is hidden.


Listed agents show their own readable working runs and pending Owner requests
through useAgentSidebarStatus and SidebarNavItem. Pending requests take priority;
queued, retrying and answer/access-wait runs are not working. There is no
project-based PM attribution or per-person PM exclusion preference. The unused
sidebar DB column remains stored for a later migration and is not read or written.
Status failures surface through the existing company/source-deduplicated toasts;
loaded attention data remains visible on refetch failures. Listed agents share the
complete coordinatorAttentionQueryKey feed with the page and its invalidations,
with a 60-second cadence; no listed agents means no status feed read. Count-only
summaries remain separate. Status changes no authority, dispatch or row order.


Coordinator Agents rows also show a presentation-only violet frame, tint and
`waiting for task` label (`--sidebar-waiting-*` tokens in `ui/src/index.css`) when the
viewer's chat with that agent reports `hasLiveChildTasks` from
`GET /companies/:id/chats` and the agent has no working run of its own. The server
sets it when a readable, unhidden task handed off to that chat in its current session
(`chat_task_handoffs`, including a later authorized Chat takeover; see `main-agents.md`) or a direct subtask of the chat has a `queued`, `running` or
`scheduled_retry` run (`server/src/services/agent-chat-live-tasks.ts`). Working and
`pending` outrank it; it is computed from runs, not chat state, and does not use any retired PM preference. Run lifecycle live events (queued, and every status
except `running`) refetch the viewer's chat list; a run of the chat itself refetches
it only when it ends (terminal status). There is no polling. Classic SidebarAgents
rows are not chats and are unchanged.

The same rows show the blue `working` indicator while native subagents (Claude Agent
tool, background tasks) the chat started are still running after its own run ended:
the chat list also carries `hasRunningSubagents` and `runningSubagentsUntil`
(`server/src/services/agent-chat-running-subagents.ts`). Paperclip hears a Bridge
session only while a run executes: the ccpocket adapter stops forwarding
`subagent_task` events at run end and the Bridge keeps no durable subagent state, so
a completion arrives only inside a later run. The server therefore reads the
`[ccpocket:event]` `subagent_task` lines of the chat's recent finished runs (parsed
once per run, cached) and reports a background task (`isBackgrounded`, or one that was
already running when a run began) as running while no event says completed, failed or
stopped, within 30 minutes of the end of the last run that carried it. Only a latest
run that `succeeded` counts; a queued or running next run is the agent working itself,
a failed, cancelled, timed out or interrupted one abandons the session, and subagents
of an earlier Bridge session id are dropped. The UI also ignores the flag past
`runningSubagentsUntil` (a timer re-renders at that moment). `pending` outranks it and
it outranks `waiting for task`. A run transcript's own `running` subagent card is not
evidence after the run ended.

PDF attachment opens use the shared PdfPreviewProvider under BrowserRouter.
Its local-state dialog keeps Back, Open original and Download visible without
changing task history, location state or scroll; a route change closes it.
System/browser Back keeps its normal navigation behavior. Intercept only plain,
unprevented primary clicks on same-origin attachment/asset content routes.
Validate the authenticated response (200, PDF MIME/header, bounded 32 MiB stream)
before embedding a PDF blob; abort/revoke on close. Download stays a separate
action. Preserve text tabs, media viewers and native modifier-click behavior.
Browser viewport tests do not qualify physical iPhone/Android PDF rendering.

Live work cards render runtime identity only from the run's model_identity activity or the child's
own delegation payload. Preserve harness, raw model/provider, billing route and unavailable metadata;
never use the current agent config or parent model to label a historical run or native child.
See doc/DEVELOPING.md (Main-agent live work cards).
Mobile conversation headers must open the actual task side-panel sheet through
the page's panel control, so Tasks remains reachable at phone widths.
The lower conversation Task list also shows each task's harness/model/source. Project only its
latest run's invocation/usage evidence through the authorized handoff page; never the creator run.
Label unstarted assignment settings Configured and unavailable historical fields unknown. Do not
expose adapter configs, credentials or transcripts, fetch each card separately, or poll for identity.
In-progress tasks stay above the rest of that list in every sort order (Owner 2026-11-30, HOM-411).

Project main-agent chats (`ccpocket_bridge` with `adapterConfig.role === "main"`) show a quiet
`Effort · Model` pill on the right of the composer (`MainAgentModelPicker`). The picker uses the Chat’s effective
Harness on desktop and mobile (HOM-411). Opening the model list keeps the current
billing selection. The Claude list starts with the available Opus 5.6 and Sonnet 5.6
Compass fallback families, then preserves catalog order within each billing group.
Omit their subscription-only options from the list. Keep the original label, capabilities
and billing route for an existing selection until the user chooses a different model.
Claude models with a catalog-confirmed Compass fallback also show it in their name.
Back cancels browsing. Choosing a model saves the qualified ID,
effort and tier together for this Chat’s next new turn. The Plan mode hint follows the
effective provider. Revert restores the selection or inheritance from panel open.
Use main defaults restores dynamic inheritance only when the main uses the same
Harness. Hide it otherwise. A draft stays local until the first
send or upload. Sends drain the slider debounce and wait for pending writes.
The viewer needs configuration access and ownership of the Chat. The server enforces
`agent_config:update` and the Chat revision. See `docs/api/issues.md` (HOM-1710).
All copy is English. The popover (a bottom sheet on mobile) has two views: the main view shows the
effort label, the model name linking to the model view, a revert-to-opened-setting button and one
discrete pill slider without tick labels (Default, Low, Medium, High, Extra high, Max, limited to the
model's efforts); the model view groups models under Subscription, Compass and Local (from the
catalog `source`, else a `compass-` ID prefix). There is no Apply button: a picked model saves at
once, a released slider saves at once and keyboard changes save after a short debounce; saves run one
at a time and a failure reverts with a toast. Display names use a human catalog label, else a
humanized ID (`claude-fable-5-1[1m]` -> "Claude Fable 5.1 · 1M", `compass-opus5.5` -> "Opus 5.5");
the stored ID never changes.
The main view's top-left lightning button (`Zap`, `aria-pressed`, label "Fast mode") toggles Codex
fast mode, saved as `selection.serviceTier` with the same revision-checked write.
It is enabled only when the selected model's catalog `serviceTiers` include `"fast"` (route families
report their subscription model's tiers); otherwise it is muted with the tooltip "This model has no
fast tier", though a saved fast setting can still be turned off. Picking a model without fast saves
`"standard"`. When on, the icon uses the accent color and the pill adds "· Fast"; while saving, a
spinner replaces the icon. The adapter drops fast on a family's Compass route instead of failing.

The Chat picker reads the scoped Bridge catalog when opened and fetches again on reopen after
60 seconds. A saved ID that matches a selectable option uses that option's capabilities. A saved
explicit Codex selector hidden by `hideRawPairs` can use a same-host, same-provider family member
with its exact qualified ID, billing `source`, `efforts` and `serviceTiers` in `collapsedMembers`.
Effort and tier edits keep the saved ID. The family remains a separate choice and is saved only
when selected. Older catalogs without valid member data keep the existing unavailable-model warning.


## HTML attachment tabs

Open an HTML attachment or asset from a Chat message, task output or artifact
to see it in a new tab. The original tab stays in place. Download still saves
the original file. Explicit download URLs and external links are unchanged.

For named HTML files, link directly to the preview page. For an untyped link
with a descriptive label, use the file response headers. If the browser blocks
the new tab after this lookup, show a link to open the preview manually.
The preview accepts only local attachment and asset IDs. It fetches the file
with the current user's access, rejects redirects and non-file responses, and
limits decoded UTF-8 input to 32 MiB. Keep the existing sandbox and its content
security policy. Self-contained reports can run inline scripts. External
resources, parent-page access and access to Paperclip storage remain blocked.

## Artifacts V1 audio and untyped file rows

Chat bubbles and `ArtifactFileRow` use `ArtifactPreviewProvider` for `audio/*`
and generic-MIME audio filenames. Existing picture/video galleries, PDF and text
handlers keep precedence. Modifier clicks, Open raw and Download retain native
link behavior. Open raw serves explicitly supported audio MIME types inline for playback; attachment `?download=1` still forces a download.

For an untyped/generic file without a recognized media filename, only same-origin
`/api/attachments|assets/<id>/content` links are sniffed. Open the preview window
synchronously, then read response headers with same-origin credentials and reject
redirects; cancel the body without consuming it. Images, video, audio and PDF use
the existing preview bodies. HTML opens as described above. Other types show the Download screen,
avoiding popup blocking after an asynchronous lookup. Lookup failures show an
error with the original/download links still available. Late responses cannot
reopen dismissed, replaced or navigated previews. Row labels are not rehydrated
from this lookup. Markdown body links retain their existing handler.

## Image gallery zoom

Artifacts image previews also use `ZoomableGalleryImage` in a bounded 70vh viewport,
with the same controls and gestures. Closing and reopening resets zoom; task, new-tab
and download actions remain available in the preview header.

The shared ImageGalleryModal uses ZoomableGalleryImage for images in chat, attachments
and artifacts. Zoom is relative to the fitted image (100%, not native pixel size),
bounded to 100–500%. Buttons, wheel and +/− keys zoom; Fit/0 restores the fitted view.
Double-click toggles 200% and fit. Pointer drag pans enlarged images; two touch
pointers pinch and pan. Pan stays within image bounds and re-clamps on viewport
resize. Switching items or reopening resets the view. Gesture clicks must not close
the curtain; empty backdrop clicks, Escape, navigation, downloads and return focus
keep their existing behavior. Video playback has no image zoom controls.

Verify ImageGalleryModal interaction tests and actual browser layout/gestures at
desktop and narrow viewport sizes; no backend, schema or API changes are needed.

The task-wide gallery (chat images opened from a task or Agent Chat) numbers media
in the order it was added: oldest is 1, newest is last (Owner 2026-12-09). The
attachments API and outputs stay newest first; only the gallery sorts by creation
time, keeping source order for equal times. See `ui/src/lib/issue-media-gallery.ts`.
Chat inline images, attachment tiles and artifact file-row images only request
content once visible. File rows use a supplied thumbnail when available. Video
tiles without a thumbnail show a play icon and the gallery waits for playback
before loading the video. Audio stays on the existing explicit preview action.

## Local voice continuity across navigation

LocalVoiceCallProvider owns one local voice call per company/user application scope,
above route content. ChatVoiceCallButton and LocalVoicePanel are consumers; route
unmount does not dispose media. A call retains its original company, agent, mode,
issue and voice while the user browses other chats/pages. Starting another call is
blocked until the current call ends; never silently retarget dictated messages.
The current call remains identifiable and controllable (pause/resume listening,
hang up) through a global call bar when its original page controls are absent.
User/company changes, logout and application unmount dispose media. Start must
invoke the audio constructor synchronously inside the user's click, preserving
browser audio permission. Keep voice_task confirmation unchanged. This local
controller is separate from the existing Speko
VoiceCallProvider. Test route unmount/remount, return to the original chat, scope
cleanup and no duplicate start; browser fixtures are not live microphone/gateway
acceptance.

New Agent Chat calls pin `main_answer_v1` through the server-created
`local:main_answer_v1:<uuid>` session identity. Existing old-prefix calls keep
their previous policy; page navigation or upstream reconnection cannot upgrade
or retarget one. The relay carries speech and main answers in the original Chat.
Only verified per-answer source metadata permits automatic playback. Full text
stays in Chat; absent summaries use the fixed text-reply notice, never a model's
new substantive answer. See `doc/connections/LOCAL-VOICE.md` for the protocol.

Show 「聆聽中」「等待回答」「正在回答」 from actual call/turn/playback state. A
saved input is not proof that main has started; waiting notices say only
「我確認一下。」 once after about 800 ms and 「還在等結果。」 once after about
20 s, and are omitted when an answer arrives first. Show readable submission
failure or unknown-result errors. Keep run/operation IDs out of user-facing
labels. Meaningful short answers return to the same Chat without granting
approval. The microphone, hang-up and return-to-original-Chat controls remain
available across routes.

Barge-in stops audio and retains the answer; it never cancels main work. Older
or interrupted answers do not restart automatically. A live new-policy call can
explicitly replay an available summarized answer with 「重播」. Hang-up ends
media only. Unknown comment submission checks the original receipt without
another POST. Controller deduplication and terminal playback state survive
duplicate/out-of-order events and upstream transport reconnects. A server
deployment may end the call; do not promise continuity through a restart.

Verify these controller, call-button, panel and provider behaviors together with
related relay/provenance tests and token gates. Desktop/mobile-size browser
fixtures and a bounded real-gateway test are separate evidence; neither proves
physical-device microphone quality. Do not report unexecuted checks as passed.

Main Chat `/plan` uses the agent’s own planning workflow. Ordinary task and creation composers
map their leading `/plan` to planning; queued edits keep literal text. Both use
the shared leading-user-command parser and editor-autolink normalization.

Onboarding browser-sign-in availability gates adapters that use a managed account
or expose login capability. Other harnesses, including Cursor, retain their native
environment-test path; selecting them from More harnesses remains valid.

## Repository agent rules (HOM-777)

Moved verbatim from `AGENTS.md` on 2026-11-27. These rules remain binding;
read the matching topic before changing it. Repository policy precedence is unchanged.

### Edit and resend (HOM-1325)

A person's latest sent message in Chat offers **Edit message** next to Copy when
no later human message exists. The inline editor starts with the saved text and
uses the main composer's send shortcut. Escape cancels and a failed request keeps
the draft. The pencil is visible without hover on coarse pointers. Pending
messages use the queue editor.

Sending creates a new message. A turn that received the original stops first.
Chat collapses the original under **Edited**, and Classic labels it as replaced.
Agent replies already saved in the thread stay visible. A Chat directly linked
to a native session uses the native editor. See [Comments](../api/issues.md#edit-and-resend-a-sent-message).

### Personal Chat pins

Agent chat pins use an explicit nullable personal chatPinned preference, independent of stars and primary-agent identity; see `docs/agents/ui-features.md`. Coordinator project pins coexist independently; their project rows expand tasks in place via aria-expanded, without changing chat membership.

### Shared image gallery

ImageGalleryModal owns shared media navigation; ZoomableGalleryImage owns image-only
zoom/pan gestures in both the gallery and ArtifactPreviewProvider. Give artifact images a bounded viewport. Reset its view on item changes and reopen, bound pan to the viewport,
and preserve video controls, download, Escape and focus restoration. See
`docs/agents/ui-features.md` for the interaction contract.

### Chat origin provenance

Chat presentation uses the shared IssueComment origin type so native inbox and
mirrored messages retain their provenance through the UI adapter.

## Conversation Tasks + TODO（HOM-411 試做）

Agent Chat 的 Tasks 依序顯示 PROGRESS / NEEDS YOU / WORKING / TODO / RECENTLY FINISHED
（Owner 2026-12-09）。各區標題共用 `SectionTitle`（xs、大寫、字距、muted）；不顯示
GOAL 卡與進度條，goal 只留在文件給 agent。PROGRESS 卡只在有未結束 track 時出現在最上方；
有進行中的 track 時 WORKING 不宣稱空閒。批次回答與取消沿用 TaskTodoPanel；WORKING 合併
open TODO 連結的未結束任務，以及本對話建立的 in_progress 任務，按 issueId／identifier
去重並將 in_progress 排前。Handoff 與精簡任務列表都包含 server 計算的 `displayStatus`。
WORKING 卡按 `displayStatus` 顯示圖示，只有 `in_progress` 使用藍色轉圈。
原始狀態為 `in_progress`、投影為 `todo` 時顯示靜態 TODO 圖示，標題為「Not running」。
blocked、in_queue、in_review、idle 與 monitoring 按各自狀態顯示。
現任 assignee 仍在等待中的 LRH 外部等待（HOM-543）投影為 `monitoring`（藍色時鐘），
不顯示為「Not running」；live run、復原 hold 與待審仍優先。
NOW 與縮排、明確標示的 Subagent 卡在任務卡之前；同一組 live-work
查詢在閒置時把 Last run 移到 RECENTLY FINISHED。未開始的 TODO 保留 Next／Show more。
完成區只留 RECENTLY FINISHED 一個標題（Owner 2026-12-09）：Last run 與六小時內完成的 TODO
（最多三項），兩者皆無時顯示 Nothing finished recently.；較早完成的項目只留在 TODO 文件，
面板不再列出 All tasks from this conversation。來源對話查詢仍有分頁；WORKING 使用目前已載入的
handoffs，可在 WORKING 載入更多；未載入完不宣稱工作為空。
沒有結構化 TODO 時只保留工作與歷史區塊，舊 markdown 提示仍顯示。獨立的 TODO 分頁已退役：
對話中存下的 TODO 分頁轉為單一 Tasks；一般任務不再有 TODO 啟動項，存下的分頁改開唯讀的
TODO 文件（Task documents 清單也列出它）。連結查詢仍最多 12 筆，
留言格式與 clientRequestId 冪等不變；UI 不 checkout 或改動 Chat 狀態。

## Task progress (HOM-827)

Agents declare tracked jobs once in the issue's `progress` JSONL v1 document.
The server reads allowed company hosts and bounded log/status files only when
the board requests `GET /api/issues/:id/progress`; agent idle time does not stop
progress updates or require another model turn. See `docs/api/issues.md` for the
format, parsers, read boundaries and error codes.

Task Chat places a collapsed, expandable progress row above the composer for
running, queued or paused tracks. It opens the Progress side-panel tab. The tab
includes completed/failed tracks, progress, ETA with local clock, next/note,
source host/update age, stale indicators and readable errors. Agent Chat's Tasks
tab renders the same progress card for that conversation after the WORKING task cards.
Classic tasks have the Progress side-panel tab only; they have no composer dock.
`progress` is excluded from general documents and Artifacts.

Queries use the same reference and documents-key prefix as the other issue
documents, so `issue.document_updated` invalidation refreshes declarations.
Visible pages with a running watched track refetch every 15 seconds; hidden
pages and completed/declared-only tracks do not poll. Relative ETA and update age
recalculate locally each minute. Empty documents, invalid records and read
failures remain explicit in the Progress tab. No custom HTML, notifications,
sidebar badges, migrations or automatic LRH declarations are added.

## Chat attachment uploads (HOM-1332)

The board reads the effective attachment limit before uploading a task
attachment. Oversized files display the file size and the limit. If the limit
request fails, the attachment endpoint enforces the limit on upload. Chat
shows upload progress for images and files and aborts the request when the
user removes its chip. The upload is aborted after 30 seconds without byte
progress or 120 seconds waiting for the response after sending the body. A
`413` displays the file size and the upload path's size-limit error.

## Mobile shell and narrow Chat input (HOM-265, HOM-1565)

In this fork, both phone layouts omit the standalone Refresh, Share and Open
in Browser row and the fixed bottom navigation. Use the header menu or swipe
to open the sidebar for Chat, Tasks, Inbox and New task. Keep contextual page
controls, the system safe areas and the desktop layout. The bottom navigation
specimens in the component catalog still demonstrate the upstream design.

While typing with a hardware keyboard, scroll back through the thread without
losing the caret. The focused editor stays visible.
Click outside the editor to resume reading with auto-hide. Scroll toward the
latest message to reveal the composer again without focusing it. An open soft
keyboard continues to keep the composer visible.

## Agent Chat switching (HOM-889)

The already-loaded personal agent-chat list feeds the existing recent-task warmup.
After the page settles, it warms at most five recently visited agents' preferred
saved Chat slots in visit order. Fresh, in-flight and background-preloaded (five
minutes) entries share the existing account-scoped bootstrap cache. Drafts are
never created by warmup. Sidebar rows, the agent picker/switcher and Chat tabs
warm saved destinations on pointer hover, focus and press. Listing any saved
Chat also warms the AgentChat lazy chunk and task-detail dependencies through
`useWarmTaskDetailCode` and the existing build preload event.

A persisted Agent Chat shares one bootstrap across its core and first-frame
queries, including after a light header warmup. Each surface open starts it at
most once; expiry while mounted leaves refreshes to the owning queries. Unsaved and onboarding Chats
keep their existing paths. Conversation-only reads (comment-associated runs,
earlier pages, documents and other metadata) remain separate when required.

The browser's saved query cache keeps at most 50 recent comments. For standing
Chats with `hasMore`, saved interactions, attachments and work products follow
the oldest saved comment's causal anchor (creation time when unanchored). Keep
pending or recently resolved interactions, same-run resources, and transitive
references from saved comments, plan, activity, runs and retained resource rows.
Unknown dates or an incomplete boundary retain full collections. Ordinary tasks
and Chats with no earlier comment page also retain full collections. These are
disk-only projections: memory stays complete and invalidated restored reads are
replaced by normal network reads. The existing comment `hasMore` remains the
history affordance. The per-task cap is 512 Ki UTF-16 code units of projected
JSON, including query state and UUID/identifier aliases; the per-user total stays
1 Mi code units across companies, newest tasks first. Larger records still open
through the bootstrap, and localStorage quota failures retain the existing
non-chat cache path.

Agent Chat initially reveals the server's recent comment window. Scrolling up
pages earlier history, while incoming replies extend the loaded timeline. Beyond
80 top-level items, the scroller mounts at most 56 history rows around the
reader or at the latest end. Measured row heights preserve the reading anchor as
pages, replies and images arrive. Back and comment or interaction links can
restore rows outside the current render window. A mounted message keeps its
attached turn and file cards together. The composer and live tail stay outside
the window, and media numbering still uses the task-wide gallery.

Task and Agent Chat first paint uses core/bootstrap without waiting for full
detail, execution blocker or interruption projection. Recovery banners and Retry
appear only when their authoritative projection arrives; failures keep the saved
thread visible with an explicit detail-load error. Full detail and descendant,
created-task and sibling sidebar reads start after paint and idle, with a
five-second maximum wait. The wait resets on task navigation. The company task
mention pool shares that wait. Activity/history tabs remain demand-loaded; the
recent activity/run window stays in the single bootstrap.

UUID/identifier full-detail readers join the canonical UUID query once an
authenticated core/cache snapshot identifies both refs. Their existing query keys
retain invalidation behavior; errors remain errors and later refreshes read again.
Removing a route observer keeps the shared read alive; cancellation of the
canonical query or account-cache removal prevents its late response from seeding aliases.
Completed compact Agent Chat runs with saved visible answers defer their native
events/logs until idle. Live runs, missing answers, yielded results, pending
interactions and explicit transcript links keep immediate hydration.

Visible task/Agent Chat `issue.updated` events from agents or the system immediately
refetch detail/activity when raw details, `changes` or `_previous` mention status or
checkout/execution locks, including native `toStatus` decisions. Signed-in WebSocket
delivery omits raw details and preserves only `notificationDetails` (status/statusFrom
for status changes); lock changes have no dedicated projection. Missing raw details
therefore conservatively refresh the visible task, including metadata-only events
that cannot prove locks stayed unchanged. Known ordinary updates keep deferred
refetches. This stays UI-only and does not widen the server event payload.

Chat and Classic suppress the synthetic Working / Getting ready row when the
interruption's observed run has a matching successful finish in linked history
and there is no pending input, continuation or recovery (HOM-1501). A saved agent
comment alone leaves the row in place. Local sends, Retry preparation and live
turns keep their own indicators.

Agent Chat opens a conversation on its saved messages first (HOM-1534). When the
current account, company and target Chat already have readable saved messages
(`hasReadableSavedMessages`: matching issue and company, not optimistic or queued,
non-blank body), the pending-questions, decision-receipts, chat-handoffs and
comment-run summary reads no longer hold the list back. They keep their queries,
errors with Retry and late-response isolation per Chat; cards merge by time and
appear once, and bottom-pinned or scrolled-up readers do not jump. The plan,
interactions, activity, linked-run, input-fact, runtime-selection and deep-link
waits still gate the first reveal, so an outdated confirmation is never briefly
clickable. A Chat with no readable saved message keeps the original wait. Rig:
`tests/perf/chat-switch` (`--exp hom1534`, `--exp hom1534-anchor`).

Task Chat's runless `in_progress` placeholder rechecks detail, live runs and the
active run (HOM-1058). In both layouts, a runless `in_progress` or `in_review`
placeholder with an observed Working run also rechecks linked history. Rechecks
include cached UUID/identifier aliases and run every five seconds while visible,
for at most six checks per episode. They wait for outstanding reads, preserve
the budget across visibility changes, and stop when the qualifying placeholder
clears or the thread unmounts. Existing query error surfaces and server admission
still apply.


### Personal Agent Chat commands

Claude and Codex main Chats show **Plan mode** in the add menu and composer. The shortcut and `/plan` select the same native planning workflow.
The signed-in Chat owner can read `GET /api/issues/{id}/chat-commands?catalog=1` to see this thread's supported commands,
project capabilities, skills, permissions, context, reported costs, native goal and original-turn progress.
In Agent Chat, Enter picks the highlighted slash command, including the first
match after typing `/` or filtering. It uses the same action as clicking the
option and never sends the draft. Shift+Enter inserts a line break. Enter
during IME composition stays with the input method. Task and document editors
still require explicit menu navigation or Tab for slash completion.
The client keeps company skills, routines, attachments and `/new`. Unsupported commands show a reason.
`/status` and `/goal` read without posting input. Codex goal set, pause, resume, clear and idle compaction use
`POST /api/issues/{id}/chat-commands` with a fresh request ID and the last read revision.
Changing Chat generation or model invalidates an old control. A missing confirmation requires a fresh read.
An earlier turn's activity, time of last update and stale background reports are distinct from the user's next message.
While a message waits for a preceding turn, its live header says **Queued** instead of showing a working
timer and a stale tool hint. The Tasks panel follows this same wait for that Chat and run only,
without sharing the preview or changing the cancel target. Label the preview **Previous turn** with its own local update time. The queue
label remains when the preview is empty. Without a live header, show the wait alongside the preview or
in the composer if there is no text. Delivery clears the preview without posting a comment. Use `/status`
for details. Render both previous-turn previews and Goal updates as Markdown with external links, no
embedded media, and labels only for local sandbox files that have no published attachment link.
Between Paperclip turns, the same transcript slot shows the last three distinct
visible Codex updates for the current Goal with local times. The latest snapshot
replaces the previous one on focus or the existing 15-second refresh. Finishing
or pausing keeps the latest reports available. A new turn, a new objective,
clearing the Goal or changing Chats removes them. A history read failure leaves
Goal controls available and shows a short notice. Reports are never comments.
The agent sidebar shows **working** across Chat switches while any of your
Chats with that agent has an active Codex Goal and a running session. A request
for your input takes priority. Idle, permission waits, paused or finished Goals
and old reports do not count as work. The sidebar shares open Chat updates
and checks active Goals in other Chats every 20 seconds while the page is visible.
Only the activity state is cached, scoped to the account, company, agent,
Chat, session generation and model. Failed reads clear the indicator.
The active goal keeps its own collapsed row. Expand it to read the full objective.
To set a goal, put the objective on the same line as `/goal` or start it on the next line.
The space inserted by autocomplete can stay before the line break. The composer
saves the multiline objective once and does not send a chat message.
Use the pencil or `/goal edit` to edit. Escape cancels and Ctrl/Cmd+Enter saves. Pause and resume stay on the row.
Refresh and Clear goal are under More goal actions. Clearing still requires confirmation.
Document planning and task goal actions remain available on ordinary tasks.

## Moved from `AGENTS.md` on 2026-12-28

Moved verbatim; these rules stay binding.

Keep alternate personal desktops bound to the signed-in person and company.
Show only choices supplied by the companion. Never substitute another desktop
on failure or expose personal desktop selectors to agents.

Keep Orbit in the dark workspace and leave the user's theme choice intact.
Keep wallpaper and accent preferences together per account. Clear portal styles
when the workspace unmounts or its account changes.
Use the native Tasks tab for Orbit. Scope recent tasks to the account, company
and active conversation agent. Keep TODO and actions with their conversation.
Use the agent avatar for the welcome and thinking states. See docs/agents/ui-features.md.

Use owner-scoped snapshots for Codex Goal reports between Chat turns.
Keep them in the transcript, separate from queued delivery and saved comments.
Only mark a native Goal working while the matching session is running. Keep
pending requests first and cache only the activity state for sidebar use.

In Agent Chat, let Enter accept the highlighted slash command before sending.
Keep composition, line breaks and explicit send shortcuts independent.
Keep a completed `/goal` followed by a line break on the goal path. Preserve
Markdown in the objective and never post the command as a comment.
See docs/agents/ui-features.md.

HTML attachment and asset opens use a separate preview tab. Keep the raw
response as a download and render only through the opaque HTML sandbox.
Preserve explicit downloads. See docs/agents/ui-features.md.

HOM-265: both mobile layouts use the sidebar for navigation. Omit the standalone
browser toolbar and bottom navigation, including their reserved space. Preserve
safe areas. HOM-1565 keeps the narrow Chat composer visible while focused, even
without a soft keyboard. Resume scroll tracking after blur without restoring
focus. See `docs/agents/ui-features.md`.

The Bridge main Chat model picker refreshes expired catalogs on open. Exact options
take precedence. Hidden Codex selectors use only complete `collapsedMembers` records
that match their saved qualified ID and the current host and provider. Effort and tier
edits keep the original selector. See `docs/agents/ui-features.md` (HOM-1413).

Task browser viewers require a human cookie instance_admin plus active task-company
membership; agents always receive 403. Keep task/session/user-bound one-use tickets,
upgrade-time scope/readiness checks and companion-enforced input ownership. The
viewer dialog declares aria-modal so task shortcuts cannot archive or navigate
away while it owns keyboard input. The Chat/task side-panel tab (HOM-1101) is not
modal: its viewer container is a shortcut-guard target and connects only while
selected and visible. No configuration disables the feature. See `docs/agents/ui-features.md`,
`docs/api/issues.md` and `doc/instance-configuration.md` (HOM-1057).

Task-browser canvas presses take control only from the agent while connected,
ready and idle; replay the first click only after refreshed status confirms this
user owns input. Never auto-take another human's control or replay into a replaced
viewer. See `docs/agents/ui-features.md` (HOM-1106). HOM-1173 (Owner 2026-12-09):
no control buttons; a viewer-bound lease returns control on a press outside the
viewer region, leaving the panel or `pagehide`, and on the server 120 seconds after
the viewer's last connection closes. Stale leases never release later control.
HOM-1195: the coarse-pointer keyboard opens an in-region local field only while
this viewer owns input. Forward committed text, Backspace, Return and system
paste after releasing modifiers. Paste shares the desktop limits and warning.
Blur and remove the field on control loss, disconnect or leave. See
`docs/agents/ui-features.md`.

HOM-1171: the optional named personal consent profile stays in the task and
Agent Chat resource menu. Only explicit Linux Chrome selection while idle or
its open button may create a session. Restored tabs and holder links only
attach through existing per-task viewer authorization. Keep the holder
projection company-scoped and preserve controller ownership on open and attach.
See `docs/api/issues.md` and `doc/instance-configuration.md`.

HOM-1197 stores the ordered `runtimeConfig.taskBrowserProfiles` only through
board-authorized configuration. Absence uses the host default and `[]` permits
temporary sessions only. Imports preserve the local policy on existing agents
and never copy it to new agents. On policy cutover, named MCP requests require
the signed active run of the task assignee or conversation agent. The companion
reads policy through its separate credential with no host fallback on failure.
The human open selects the first allowed consent profile and retains viewer and
controller authorization. See `docs/api/agents.md` and `doc/instance-configuration.md`.

HOM-1219 uses the companion label and lock state for Tiny11 Chrome under the existing viewer lease. An offline Tiny11 session stays on Tiny11.

Conversation Tasks includes TODO (HOM-1103 / HOM-411 prototype; Owner 2026-12-09):
keep PROGRESS, NEEDS YOU, WORKING, TODO and RECENTLY FINISHED in order with one shared
uppercase heading style, no GOAL card, reuse TODO mutations and one live-work query
owner. WORKING cards use the blue in-progress spinner unless the task waits on someone
(blocked, queued, review). The TODO tab is retired: saved tabs become Tasks in
conversations and the read-only TODO document on standalone tasks. See
`docs/agents/ui-features.md`.

Artifacts V1 Chat/file rows preview audio in `ArtifactPreviewProvider`. Untyped
same-origin attachment/asset content opens the window before header-only type
lookup; unsupported types offer Download there, and lookup failures stay visible.
Preserve modifier clicks and raw/download actions. Open raw serves explicitly listed
audio MIME types inline; attachment `?download=1` still forces a download. See `docs/agents/ui-features.md`.

HOM-1332: issue attachment uploads preflight against the server's effective
inclusive limit. Keep the anonymous, no-store attachment limit endpoint in
OpenAPI. Chat reports byte progress, separates stall and response
deadlines, and aborts removed uploads. Route preflight denials drain the body
up to the attachment limit plus 1 MiB before replying. See
`docs/api/issues.md` and `docs/agents/ui-features.md`.

Progress documents use the shared JSONL v1 contract and the company/issue-authorized
`GET /api/issues/:id/progress`; filesystem/SSH parsing stays server-owned. Preserve
bounded reads and per-track errors without raw logs. See `docs/api/issues.md` and
`docs/agents/ui-features.md` (Classic exposes the panel only).

Chat edit and resend preserves the original, stops only its receiving turn, and excludes superseded input from replay. See `docs/api/issues.md`, `docs/agents/ui-features.md` and `docs/agents/execution-semantics.md` (HOM-1325).

Sidebar and Recents aggregate numbered Chat slots into one row per agent, preserving slot-aware links.
Agent Chat warmup uses the existing account-scoped task bootstrap cache, at most
five recent saved Chat slots. Warmup never creates issues; draft/onboarding cold
opens keep their existing paths. Recent/comment-input activity projections omit the full current
reference list; full activity and writes retain it. See `docs/agents/ui-features.md`
and `docs/api/issues.md`.
Persisted paged Chat resources follow the saved comment window; preserve pending
and recently resolved interactions, same-run output and transitive file references.
The per-task cap is 512 Ki UTF-16 code units including aliases/query state, with
the existing 1 Mi per-user total. Network reads replace these saved projections.
Agent Chat opens on the recent comment window, pages up on scroll and bounds
mounted rows as history or live replies grow. Preserve reading anchors, links,
and live and pending controls. Chat and task file row images wait for visibility.
Video tiles use the saved thumbnail or a play affordance. Playback starts on demand.
Task and Agent Chat first paint uses core/bootstrap without execution projections.
Visible agent/system task status and execution-lock updates refresh detail immediately;
updates whose raw details were omitted also refresh conservatively. Ordinary updates
with known details retain deferred refetches. Chat and Classic suppress synthetic
Working on the observed run's successful finish, preserving new sends, continuations
and recovery (HOM-1501). Runless Task Chat `in_progress` placeholders recheck
detail/live/active queries. In both layouts, an observed Working run in `in_progress`
or `in_review` also rechecks linked runs. Rechecks run every five visible seconds,
at most six per episode. Hidden tabs pause without resetting the budget. See
`docs/agents/ui-features.md`.
Full detail and task-sidebar reads start after paint/idle (bounded by five seconds);
saved completed Chat transcripts follow the same deferral. Live or missing-answer
transcripts remain immediate. Known UUID/identifier aliases share the canonical
in-flight detail query. Company Chat bootstrap batches resolve aliases before per-issue
authorization and share request-local execution/output-silence facts across
recent/live/active runs; preserve individual endpoint payloads and recheck grants
on every request. Queue-line and predecessor-cleanup projection limits remain
per original recent/live/active read group even when their facts are shared.
Recovery revalidation still precedes blocker projection.
Detail-only blocker candidate reads may combine restore and boundary selection;
locked dispatch, context reset, native resume and recovery-only admission retain
their ordered checks. The owned-DB detail comparison is in `doc/test-infrastructure.md`.

- Personal CC Pocket Claude and Codex chats offer one native planning mode. Keep task document decisions and saved historical plans independent. Native command reads and controls must resolve the signed-in owner's current Chat binding on the server. Keep the goal outside the editor. Render the preceding turn's latest progress once in the live Chat transcript. Keep delivery details in /status and never submit progress as a message. Open the goal editor only on explicit edit or creation. Never replay an unconfirmed change or route it through ordinary chat. See docs/agents/ui-features.md.
