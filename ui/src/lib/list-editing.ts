import {
  addExportVisitor$,
  addImportVisitor$,
  createRootEditorSubscription$,
  realmPlugin,
  type LexicalVisitor,
} from "@mdxeditor/editor";
import {
  $copyNode,
  $createParagraphNode,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isRootOrShadowRoot,
  COMMAND_PRIORITY_HIGH,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  TextNode,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type RangeSelection,
} from "lexical";
import { isTextareaSelectionInList } from "./textarea-list-editing";

export type ComposerSubmitKey = "enter" | "mod-enter";

const MAX_LIST_INDENT_DEPTH = 7;

function isListNode(node: LexicalNode | null | undefined): node is ElementNode {
  return Boolean(node && $isElementNode(node) && node.getType() === "list");
}

function isListItemNode(node: LexicalNode | null | undefined): node is ElementNode {
  return Boolean(node && $isElementNode(node) && node.getType() === "listitem");
}

/** Lexical wraps nested lists inside a dedicated ListItemNode whose sole child is a ListNode. */
function isNestedListWrapper(node: LexicalNode | null | undefined): node is ElementNode {
  if (!isListItemNode(node)) return false;
  return node.getChildrenSize() === 1 && isListNode(node.getFirstChild());
}

function findNearestListItem(node: LexicalNode | null | undefined): ElementNode | null {
  let current: LexicalNode | null | undefined = node;
  while (current) {
    if (isListItemNode(current) && !isNestedListWrapper(current)) {
      return current;
    }
    current = current.getParent();
  }
  return null;
}

function getListItemDepth(item: ElementNode): number {
  let depth = 0;
  let current: LexicalNode | null = item.getParent();
  while (current) {
    if (isListNode(current)) depth += 1;
    current = current.getParent();
  }
  return depth;
}

function getSelectedListItems(selection: RangeSelection): ElementNode[] {
  if (selection.isCollapsed()) {
    const item = findNearestListItem(selection.anchor.getNode());
    return item ? [item] : [];
  }

  const items: ElementNode[] = [];
  const seen = new Set<string>();
  const addItem = (node: LexicalNode | null | undefined) => {
    const item = findNearestListItem(node);
    if (item && !seen.has(item.getKey())) {
      seen.add(item.getKey());
      items.push(item);
    }
  };

  for (const node of selection.getNodes()) {
    addItem(node);
  }
  if (items.length === 0) {
    addItem(selection.anchor.getNode());
    addItem(selection.focus.getNode());
  }
  return items;
}

function getListType(node: ElementNode): string | null {
  const candidate = node as unknown as { getListType?: () => string };
  return typeof candidate.getListType === "function" ? candidate.getListType() : null;
}

function getListStart(node: ElementNode): number | null {
  const candidate = node as unknown as { getStart?: () => number };
  if (typeof candidate.getStart !== "function") return null;
  const start = candidate.getStart();
  return typeof start === "number" && Number.isInteger(start) && start >= 0 ? start : null;
}

function setListStart(node: ElementNode, start: number): void {
  const candidate = node as unknown as { setStart?: (value: number) => unknown };
  if (typeof candidate.setStart === "function") {
    candidate.setStart(start);
  }
}

/**
 * Promote any leading nested-list wrapper items up one level so a list never
 * begins with an orphaned nested list (which Markdown cannot represent), while
 * preserving the inner list's type when a mixed-type child list is promoted.
 */
function unwrapLeadingNestedLists(listNode: ElementNode): void {
  const outerListType = getListType(listNode);
  while (listNode.isAttached()) {
    const firstChild = listNode.getFirstChild();
    if (!isNestedListWrapper(firstChild)) return;
    const innerList = firstChild.getFirstChild();
    if (!isListNode(innerList)) return;

    const innerListType = getListType(innerList);
    if (innerListType === outerListType) {
      for (const innerChild of innerList.getChildren()) {
        firstChild.insertBefore(innerChild);
      }
      firstChild.remove();
      continue;
    }

    // Mixed list types (e.g., numbered child inside bulleted parent): promote
    // `innerList` intact so its list type is preserved.
    const parentWrapper = listNode.getParent();
    if (isListItemNode(parentWrapper)) {
      if (listNode.getChildrenSize() === 1) {
        listNode.replace(innerList);
        unwrapLeadingNestedLists(innerList);
        return;
      }
      const promotedWrapper = $copyNode(parentWrapper);
      promotedWrapper.append(innerList);
      parentWrapper.insertBefore(promotedWrapper);
      firstChild.remove();
      unwrapLeadingNestedLists(innerList);
    } else {
      listNode.insertBefore(innerList);
      firstChild.remove();
      unwrapLeadingNestedLists(innerList);
      if (listNode.isAttached() && listNode.getChildrenSize() === 0) {
        listNode.remove();
        return;
      }
    }
  }
}

function liftTopLevelListItemToParagraph(
  item: ElementNode,
  selection: RangeSelection | null,
): boolean {
  const listNode = item.getParent();
  if (!isListNode(listNode)) return false;

  const anchorWasItem = Boolean(
    selection && selection.anchor.type === "element" && selection.anchor.getNode().is(item),
  );
  const focusWasItem = Boolean(
    selection && selection.focus.type === "element" && selection.focus.getNode().is(item),
  );
  const anchorOffset = selection?.anchor.offset ?? 0;
  const focusOffset = selection?.focus.offset ?? 0;

  const paragraph = $createParagraphNode();
  const children = item.getChildren();
  if (children.length > 0) {
    paragraph.append(...children);
  }

  const prevSiblings = item.getPreviousSiblings();
  const nextSiblings = item.getNextSiblings();
  item.remove();

  if (prevSiblings.length === 0 && nextSiblings.length === 0) {
    listNode.replace(paragraph);
  } else if (prevSiblings.length === 0) {
    listNode.insertBefore(paragraph);
    unwrapLeadingNestedLists(listNode);
  } else {
    listNode.insertAfter(paragraph);
    if (nextSiblings.length > 0) {
      const trailingList = $copyNode(listNode);
      trailingList.append(...nextSiblings);
      unwrapLeadingNestedLists(trailingList);
      paragraph.insertAfter(trailingList);
    }
  }

  if (selection) {
    if (anchorWasItem) {
      selection.anchor.set(
        paragraph.getKey(),
        Math.min(anchorOffset, paragraph.getChildrenSize()),
        "element",
      );
    }
    if (focusWasItem) {
      selection.focus.set(
        paragraph.getKey(),
        Math.min(focusOffset, paragraph.getChildrenSize()),
        "element",
      );
    }
  }

  return true;
}

export function indentSelectedListItems(selection: RangeSelection): boolean {
  const items = getSelectedListItems(selection);
  if (items.length === 0) return false;

  for (const item of items) {
    if (getListItemDepth(item) >= MAX_LIST_INDENT_DEPTH) continue;
    // Markdown cannot represent a nested list with no preceding parent item.
    if (item.getPreviousSibling() === null) continue;
    item.setIndent(item.getIndent() + 1);
  }
  return true;
}

function outdentListItem(item: ElementNode): void {
  item.setIndent(item.getIndent() - 1);
  const nextSibling = item.getNextSibling();
  if (isNestedListWrapper(nextSibling)) {
    const innerList = nextSibling.getFirstChild();
    if (isListNode(innerList)) {
      unwrapLeadingNestedLists(innerList);
    }
  }
}

export function outdentSelectedListItems(selection: RangeSelection): boolean {
  const items = getSelectedListItems(selection);
  if (items.length === 0) return false;

  // Snapshot original indents so promoting children when an ancestor lifts or
  // outdents does not cause selected descendants to be dedented twice.
  const initialIndents = new Map<string, number>();
  for (const item of items) {
    initialIndents.set(item.getKey(), item.getIndent());
  }

  for (const item of items) {
    if (!item.isAttached()) continue;
    const initialIndent = initialIndents.get(item.getKey()) ?? item.getIndent();
    if (initialIndent > 0) {
      if (item.getIndent() < initialIndent) continue;
      outdentListItem(item);
    } else {
      liftTopLevelListItemToParagraph(item, selection);
    }
  }
  return true;
}

function findListItemAtStart(selection: RangeSelection): ElementNode | null {
  if (!selection.isCollapsed()) return null;
  if (selection.anchor.offset !== 0) return null;

  let current: LexicalNode | null = selection.anchor.getNode();
  while (current && !isListItemNode(current)) {
    if (current.getPreviousSibling() !== null) return null;
    current = current.getParent();
  }
  if (!isListItemNode(current) || isNestedListWrapper(current)) return null;
  return current;
}

function findEmptyListItemWithNestedChildren(selection: RangeSelection): ElementNode | null {
  if (!selection.isCollapsed()) return null;
  const item = findNearestListItem(selection.anchor.getNode());
  if (!item) return null;
  if (!isNestedListWrapper(item.getNextSibling())) return null;
  if (item.getTextContent().trim() !== "") return null;
  return item;
}

export interface RegisterListEditingOptions {
  getSubmitKey: () => ComposerSubmitKey;
  /** True when an on-screen keyboard is the primary input (phones and tablets). */
  isTouchKeyboard?: () => boolean;
}

// A list marker typed at the start of a line: "- ", "* ", "+ " or "1. ".
const LIST_MARKER_AT_LINE_START = /^(?:[-*+]|\d{1,9}\.) $/;

/**
 * Shift+Enter in a paragraph is a soft line break, so the next line is stored
 * directly under the previous one ("a\nb"), with no blank line between them.
 * A list marker typed at the start of that line is in the middle of the
 * paragraph, where Markdown shortcuts never look. When the marker's space is
 * typed, move the line into its own paragraph; the shortcut then turns it into
 * a list, the same way it does on a first line.
 */
export function $splitListMarkerLineFromParagraph(node: TextNode): boolean {
  const lineBreak = node.getPreviousSibling();
  if (!$isLineBreakNode(lineBreak)) return false;
  const paragraph = node.getParent();
  if (!$isParagraphNode(paragraph) || !$isRootOrShadowRoot(paragraph.getParent())) return false;
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.key !== node.getKey()) return false;
  if (!LIST_MARKER_AT_LINE_START.test(node.getTextContent().slice(0, selection.anchor.offset))) return false;

  const line = $createParagraphNode();
  paragraph.insertAfter(line);
  const moving: LexicalNode[] = [];
  for (let current: LexicalNode | null = node; current; current = current.getNextSibling()) moving.push(current);
  line.append(...moving);
  lineBreak.remove();
  // A blank line typed before the marker is now the gap between the two blocks.
  for (let last = paragraph.getLastChild(); $isLineBreakNode(last); last = paragraph.getLastChild()) last.remove();
  return true;
}

export function registerListEditingCommands(
  editor: LexicalEditor,
  options: RegisterListEditingOptions,
): () => void {
  const unregisterEnter = editor.registerCommand(
    KEY_ENTER_COMMAND,
    (event: KeyboardEvent | null) => {
      if (options.getSubmitKey() !== "enter") return false;
      if (!event || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
        return false;
      }
      if (event.isComposing || event.keyCode === 229) return false;

      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return false;
      // In a paragraph, keep Lexical's soft line break: a new paragraph would
      // be stored as "a\n\nb" and show a blank line between the two lines
      // (Owner 2026-12-09, HOM-411). A list marker typed on the new line still
      // starts a list through $splitListMarkerLineFromParagraph.
      if ($isParagraphNode(selection.anchor.getNode().getTopLevelElement())) return false;

      // In enter-to-submit composers, Shift+Enter is the primary newline key.
      // Dispatch INSERT_PARAGRAPH_COMMAND instead of Lexical's default soft
      // <br> break so list items continue cleanly and empty list items
      // dedent/exit naturally.
      event.preventDefault();
      return editor.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
    },
    COMMAND_PRIORITY_HIGH,
  );

  const unregisterListMarkerLine = editor.registerNodeTransform(TextNode, (node) => {
    if (options.getSubmitKey() === "enter") $splitListMarkerLineFromParagraph(node);
  });

  const unregisterTab = editor.registerCommand(
    KEY_TAB_COMMAND,
    (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return false;

      const handled = event.shiftKey
        ? outdentSelectedListItems(selection)
        : indentSelectedListItems(selection);
      if (!handled) return false;

      event.preventDefault();
      return true;
    },
    COMMAND_PRIORITY_HIGH,
  );

  const unregisterInsertParagraph = editor.registerCommand(
    INSERT_PARAGRAPH_COMMAND,
    () => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return false;
      // On a phone or tablet the on-screen Return key is the newline key of the
      // Enter-to-send composer (touch users send with the send button). In a
      // paragraph it is a soft line break, like Shift+Enter on a hardware
      // keyboard, so the lines are stored as "a\nb" without a blank line
      // between them (Owner 2026-12-10, HOM-411). Lists, headings and quotes
      // keep the paragraph behaviour. This runs for the keydown path and for
      // the "insertParagraph" input event that iOS and Android send instead.
      if (
        options.getSubmitKey() === "enter"
        && options.isTouchKeyboard?.() === true
        && $isParagraphNode(selection.anchor.getNode().getTopLevelElement())
      ) {
        return editor.dispatchCommand(INSERT_LINE_BREAK_COMMAND, false);
      }
      const emptyParent = findEmptyListItemWithNestedChildren(selection);
      if (!emptyParent) return false;
      if (emptyParent.getIndent() > 0) {
        outdentListItem(emptyParent);
        return true;
      }
      return liftTopLevelListItemToParagraph(emptyParent, selection);
    },
    COMMAND_PRIORITY_HIGH,
  );

  const unregisterBackspace = editor.registerCommand(
    KEY_BACKSPACE_COMMAND,
    (event: KeyboardEvent | null) => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return false;

      const listItem = findListItemAtStart(selection);
      if (!listItem || !isNestedListWrapper(listItem.getNextSibling())) {
        return false;
      }

      // When backspacing an item that owns nested children, promote its
      // children up one level instead of leaving an orphaned nested list.
      if (listItem.getIndent() > 0) {
        outdentListItem(listItem);
        event?.preventDefault();
        return true;
      }
      if (!liftTopLevelListItemToParagraph(listItem, selection)) {
        return false;
      }
      event?.preventDefault();
      return true;
    },
    COMMAND_PRIORITY_HIGH,
  );

  return () => {
    unregisterEnter();
    unregisterListMarkerLine();
    unregisterInsertParagraph();
    unregisterTab();
    unregisterBackspace();
  };
}

export interface ListEditingPluginParams {
  submitKeyRef: { readonly current: ComposerSubmitKey };
  isTouchKeyboard?: () => boolean;
}

export const orderedListStartExportVisitor: LexicalVisitor = {
  priority: 1,
  testLexicalNode: isListNode,
  visitLexicalNode: ({ lexicalNode, actions }) => {
    if (!isListNode(lexicalNode)) return;
    const ordered = getListType(lexicalNode) === "number";
    const start = ordered ? getListStart(lexicalNode) : null;
    actions.addAndStepInto("list", {
      ordered,
      ...(ordered && start !== null ? { start } : {}),
      spread: false,
    });
  },
};

type ListMdastImportVisitor = Exclude<(typeof addImportVisitor$)["valType"], readonly unknown[]>;

function getLastPseudoParentChild(parent: unknown): LexicalNode | null {
  if (!parent || typeof parent !== "object" || !("children" in parent)) {
    return null;
  }
  const { children } = parent as { children?: unknown };
  if (!Array.isArray(children) || children.length === 0) {
    return null;
  }
  const last = children[children.length - 1];
  return last && typeof last === "object" ? (last as LexicalNode) : null;
}

export const orderedListStartImportVisitor: ListMdastImportVisitor = {
  priority: 1,
  testNode: "list",
  visitNode: ({ mdastNode, lexicalParent, actions }) => {
    actions.nextVisitor();
    const listMdast = mdastNode as { ordered?: boolean | null; start?: number | null };
    if (!listMdast.ordered) return;
    const start = listMdast.start;
    if (typeof start !== "number" || !Number.isInteger(start) || start < 0 || start === 1) {
      return;
    }

    let createdList: LexicalNode | null = null;
    if (isListItemNode(lexicalParent)) {
      const nextSibling = lexicalParent.getNextSibling();
      if (isNestedListWrapper(nextSibling)) {
        createdList = nextSibling.getFirstChild();
      }
    } else if ($isElementNode(lexicalParent)) {
      createdList = lexicalParent.getLastChild();
    } else {
      createdList = getLastPseudoParentChild(lexicalParent);
    }

    if (isListNode(createdList) && getListType(createdList) === "number") {
      setListStart(createdList, start);
    }
  },
};

export const listEditingPlugin = realmPlugin<ListEditingPluginParams>({
  init(realm, params) {
    const getSubmitKey = () => params?.submitKeyRef.current ?? "mod-enter";
    realm.pub(addImportVisitor$, orderedListStartImportVisitor);
    realm.pub(addExportVisitor$, orderedListStartExportVisitor);
    const isTouchKeyboard = () => params?.isTouchKeyboard?.() === true;
    realm.pub(createRootEditorSubscription$, [
      (editor) => registerListEditingCommands(editor, { getSubmitKey, isTouchKeyboard }),
    ]);
  },
});

function nodeClosestList(node: Node | null): Element | null {
  if (!node) return null;
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest("li, ul, ol") ?? null;
}

/**
 * Determine whether the active selection or event target sits inside a rich
 * list item (or a markdown list line in a plain-text fallback textarea).
 * Used by composer wrappers so Shift+Tab dedents lists instead of triggering
 * wrapper-level shortcuts.
 */
export function isSelectionInsideList(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) {
    return isTextareaSelectionInList(
      target.value,
      target.selectionStart ?? 0,
      target.selectionEnd ?? 0,
    );
  }

  if (typeof window !== "undefined") {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      if (nodeClosestList(selection.anchorNode) || nodeClosestList(selection.focusNode)) {
        return true;
      }
      if (!selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        const ancestor = range.commonAncestorContainer;
        const container = ancestor instanceof Element ? ancestor : ancestor.parentElement;
        if (container) {
          for (const li of container.querySelectorAll("li")) {
            if (typeof selection.containsNode === "function" && selection.containsNode(li, true)) {
              return true;
            }
          }
        }
      }
    }
  }

  return target instanceof Node && Boolean(nodeClosestList(target));
}
