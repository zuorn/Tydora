import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, Transaction, EditorState } from "@tiptap/pm/state";
import { Node } from "@tiptap/pm/model";

/**
 * 内联原子节点类型列表，这些节点前后的 hardBreak 需要被自动清理
 * 防止 Shift+Enter 在卡片/标签前后产生多余空行
 *
 * 注意：image 不在名单内（issue #86）——图片是普通内联内容，
 * 连续多行 `[![badge](img)](link)`（无空行）解析为同一段落内的
 * image + hardBreak 序列，换行是用户有意书写的合法 Markdown 硬换行，
 * 清理会导致徽章丢行、保存时行结构被改写。
 */
const INLINE_ATOM_TYPES = new Set(["tag", "wikiLink"]);

export function removeHardBreaksAroundInlineAtoms(state: EditorState): Transaction | null {
  const { tr, doc } = state;
  // 一次遍历只「收集」待删区间，不边遍历边删除：
  // descendants 的位置基于原始 doc，若连续 tr.delete，后续坐标会整体左移，
  // 导致删错节点（吃内容）甚至越界抛 RangeError（issue #86 撤销崩溃）。
  // 用 Map 按起始位置去重：两个相邻原子节点共用的 hardBreak 会被前后各检测到一次。
  const ranges = new Map<number, number>(); // from -> to

  doc.descendants((node: Node, pos: number) => {
    if (!INLINE_ATOM_TYPES.has(node.type.name)) return true;

    // 节点前面的 hardBreak
    const $before = doc.resolve(pos);
    const nodeBefore = $before.nodeBefore;
    if (nodeBefore?.type.name === "hardBreak") {
      ranges.set(pos - nodeBefore.nodeSize, pos);
    }

    // 节点后面的 hardBreak
    const endPos = pos + node.nodeSize;
    const $after = doc.resolve(endPos);
    const nodeAfter = $after.nodeAfter;
    if (nodeAfter?.type.name === "hardBreak") {
      ranges.set(endPos, endPos + nodeAfter.nodeSize);
    }

    return true;
  });

  if (ranges.size === 0) return null;

  // 从后往前删除：每个区间恰好覆盖一个 hardBreak 节点、互不重叠，
  // 倒序执行时前面的删除不会影响后面区间的坐标
  const sorted = [...ranges.entries()].sort((a, b) => b[0] - a[0]);
  for (const [from, to] of sorted) {
    tr.delete(from, to);
  }

  return tr;
}

/**
 * HardBreak 清理扩展
 * 自动移除内联原子节点（tag, wikiLink, image）前后的残留 hardBreak 节点。
 *
 * 对应 noteReference / fileAttachment 的清理逻辑：
 * onCreate() + appendTransaction 中调用 removeHardBreaksAround*
 */
export const HardBreakCleanup = Extension.create({
  name: "hardBreakCleanup",

  onCreate() {
    const tr = removeHardBreaksAroundInlineAtoms(this.editor.state);
    if (tr?.docChanged) {
      try {
        const ed = this.editor;
        if (!ed.isDestroyed && ed.view) {
          ed.view.dispatch(tr);
        }
      } catch {
        /* 视图未就绪/已销毁时忽略 */
      }
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("hardBreakCleanup"),
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((t) => t.docChanged)) return null;
          return removeHardBreaksAroundInlineAtoms(newState);
        },
      }),
    ];
  },
});
