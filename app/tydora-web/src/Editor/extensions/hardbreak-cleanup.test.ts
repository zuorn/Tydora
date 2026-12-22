/**
 * HardBreakCleanup 回归测试（issue #86）。
 *
 * 回归目标（两个叠加缺陷）：
 *
 * 1. **image 被误列入清理名单**
 *    README 徽章块（连续多行 `[![badge](img)](link)`，无空行）在 breaks:true 下
 *    解析为同一段落内的 image + hardBreak 序列。清理扩展把图片前后的合法硬换行
 *    全部删除 → 徽章挤成一行、保存时行结构丢失。
 *    修法：image 移出 INLINE_ATOM_TYPES，图片前后的 hardBreak 必须原样保留。
 *
 * 2. **边遍历边删除导致坐标错位**
 *    descendants 按原始 doc 坐标遍历，tr.delete 连续执行使后续坐标整体左移：
 *    交替吃掉图片/正文字符（"English" → "glish"），撤销还原出 hardBreak 后
 *    再次触发清理，越界坐标抛 `RangeError: Position N out of range`。
 *    另：两个相邻原子节点共用的 hardBreak 被前后各检测一次，重复删除加剧错位。
 *    修法：先收集区间（按起始位置去重），再从后往前删除。
 *
 * 运行：node --experimental-strip-types app/tydora-web/src/Editor/extensions/hardbreak-cleanup.test.ts
 */
import { Schema, Node } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { removeHardBreaksAroundInlineAtoms } from "./hardbreak-cleanup.ts";

// 最小 schema：与编辑器相关的内联节点形态一致（image/tag/wikiLink 均为 inline atom）
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true, selectable: false },
    image: { group: "inline", inline: true, atom: true, attrs: { src: { default: "" } } },
    tag: { group: "inline", inline: true, atom: true, attrs: { name: { default: "" } } },
    wikiLink: { group: "inline", inline: true, atom: true, attrs: { target: { default: "" } } },
  },
});

let passed = 0;
let failed = 0;

function eq(actual: unknown, expected: unknown, label: string): void {
  if (actual === expected) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(
      `  ✗ ${label}\n      期望: ${JSON.stringify(expected)}\n      实际: ${JSON.stringify(actual)}`,
    );
  }
}

const img = (src = "a.png") => schema.nodes.image.create({ src });
const tag = (name = "t") => schema.nodes.tag.create({ name });
const wiki = (target = "w") => schema.nodes.wikiLink.create({ target });
const hb = () => schema.nodes.hardBreak.create();
const txt = (s: string) => schema.text(s);
const para = (...children: Node[]) => schema.nodes.paragraph.create(null, children);
const docOf = (...children: Node[]) => schema.nodes.doc.create(null, children);

/** 应用清理事务；无事务时返回原 doc。抛错时把错误对象作为结果返回以便断言 */
function cleanup(doc: Node): Node | Error {
  const state = EditorState.create({ doc });
  try {
    const tr = removeHardBreaksAroundInlineAtoms(state);
    return tr ? tr.doc : doc;
  } catch (e) {
    return e as Error;
  }
}

/** 段落子节点的类型名序列（文本节点合并显示内容） */
function shape(doc: Node): string[] {
  const out: string[] = [];
  doc.firstChild!.forEach((n) => out.push(n.type.name === "text" ? `text(${n.textContent})` : n.type.name));
  return out;
}

console.log("── issue #86：image 前后的 hardBreak 必须保留 ──");
{
  // README 徽章块结构：8 个 image 由 hardBreak 分隔，后跟文本段落
  const badges = docOf(
    para(
      img("1"), hb(), img("2"), hb(), img("3"), hb(), img("4"), hb(),
      img("5"), hb(), img("6"), hb(), img("7"), hb(), img("8"),
    ),
    para(txt("English"), hb(), txt("English")),
  );
  const result = cleanup(badges);
  eq(result instanceof Error, false, "★ 8 徽章段落：不抛 RangeError");
  if (!(result instanceof Error)) {
    eq(result.eq(badges), true, "★ 8 徽章段落：文档完全不变（此前交替吃掉图片）");
    eq(
      shape(result).filter((s) => s === "image").length,
      8,
      "★ 8 个图片全部保留",
    );
    eq(result.lastChild!.textContent, "EnglishEnglish", "下方文本完整");
  }

  // 单图 + 前后换行：同样是合法硬换行，不得清理
  const single = docOf(para(txt("a"), hb(), img(), hb(), txt("b")));
  const r2 = cleanup(single);
  eq(r2 instanceof Error ? false : r2.eq(single), true, "单图前后 hardBreak 保留");
}

console.log("── tag/wikiLink 清理：收集后倒序删除，坐标不错位 ──");
{
  // 三个 tag 相邻：共享 hardBreak 只删一次，tag 本身一个不少
  const doc = docOf(para(tag("1"), hb(), tag("2"), hb(), tag("3")));
  const result = cleanup(doc);
  eq(result instanceof Error, false, "三 tag 相邻：不抛错");
  if (!(result instanceof Error)) {
    eq(JSON.stringify(shape(result)), JSON.stringify(["tag", "tag", "tag"]), "★ 共享 hardBreak 去重，tag 全部保留");
  }

  // 大量 tag + 文本混排：验证倒序删除不吃正文、不越界
  const children: Node[] = [];
  for (let i = 0; i < 30; i++) {
    children.push(tag(String(i)), hb(), txt(`word${i}`), hb());
  }
  children.push(wiki(), hb(), txt("English"));
  const big = docOf(para(...children));
  const r = cleanup(big);
  eq(r instanceof Error, false, "★ 30 组混排：不抛 RangeError（此前越界崩溃）");
  if (!(r instanceof Error)) {
    const texts: string[] = [];
    r.firstChild!.forEach((n) => {
      if (n.type.name === "text") texts.push(n.textContent!);
    });
    eq(texts.join("|"), [...Array(30)].map((_, i) => `word${i}`).concat("English").join("|"), "★ 正文一字不丢（此前被错位删除截断）");
    eq(
      shape(r).filter((s) => s === "tag").length,
      30,
      "30 个 tag 全部保留",
    );
    eq(shape(r).includes("hardBreak"), false, "tag/wikiLink 前后 hardBreak 全部清除");
  }

  // 与原子节点不相邻的 hardBreak 不受影响
  const keep = docOf(para(txt("a"), hb(), txt("b"), hb(), tag(), hb(), txt("c")));
  const rk = cleanup(keep);
  if (!(rk instanceof Error)) {
    eq(
      JSON.stringify(shape(rk)),
      JSON.stringify(["text(a)", "hardBreak", "text(b)", "tag", "text(c)"]),
      "仅清理原子节点紧邻的 hardBreak，普通硬换行保留",
    );
  } else {
    eq(false, true, "普通硬换行用例抛错");
  }

  // 无需清理时返回 null（不产生空事务，避免污染 undo 历史）
  const clean = docOf(para(tag(), txt("x"), wiki()));
  const state = EditorState.create({ doc: clean });
  eq(removeHardBreaksAroundInlineAtoms(state), null, "无可清理项时返回 null");
}

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed > 0) process.exitCode = 1;