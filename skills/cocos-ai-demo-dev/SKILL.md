---
name: cocos-ai-demo-dev
description: Use when building or iterating a Cocos Creator (3.8.x) demo page together with an AI agent - turning a question into a small scene of labels, rich text and edit boxes, creating the scene nodes three ways (a runtime script in the running preview page, a generated .scene asset made from an editor-built template scene, or a hand-written scene file), driving the preview page and waiting for the engine, reading layout from the engine instead of judging screenshots, and comparing against a browser reference page generated from the same spec. Triggers on requests like "make a demo that shows X", "reproduce this text rendering problem in a small scene", "add a test page for feature Y", "check what the engine actually draws", or "why does my label look wrong in the preview".
---

# Cocos Creator：用 AI 开发 demo

这份 skill 讲的是**怎么让 AI 又快又可靠地做出一个 demo 页**：从一个问题出发，建场景节点，在预览里跑起来，拿到能当证据的数据，跟基准比，再改。结论基于 **Creator 3.8.8** 实测（引擎是自定义的 4.0 开发版，API 与 3.8 相同）；没验证过的地方在 §8 里单独列出。

手写 `.scene` 文件的细节（压缩 uuid、静态 UI 序列化、`cc.ClickEvent`）在 **cocos-creator-scene-authoring** 里；操作编辑器本身的（资源导入时序、面板、日志）在 **cocos-creator-plugin** 里。这里不重复。

## 0. 一句话流程

```
问题 → 一份 spec → 生成三样产物 → 在预览页里跑 → 取证 → 与网页基准比 → 改 spec 或改代码 → 再来一轮
```

每一轮都要留下**能复查的东西**：spec 文件、生成的脚本、读出来的布局数据、截图。只凭一句"看起来对了"就结束的，多半没对。

## 1. 先定「拿什么当证据」

动手之前先把问题写成一句能被证伪的话，并说清楚三件事：

| 要定的 | 为什么 |
|---|---|
| **要回答的问题** | "阿文在 CHAR 模式下连写对不对"是问题；"看看阿文效果"不是 |
| **在哪个平台上回答** | 编辑器预览是 Chromium 的画布，原生和小游戏不是。预览对了不等于真机对了：微信小游戏在开发者工具里排版正确，在安卓真机上画布根本不整形（2026-12-14 实测） |
| **拿什么当证据** | 三档，从硬到软：读引擎的布局数据 → 数像素 → 看截图 |

**缩略图会骗人。** 判断字形连没连、点在不在字母上之前，把截图放大到 4 倍以上，或者直接打印那一块的像素图。2026-12-14 就是因为只看了缩略图，把"逐字独立形"看成了"连上了"，白白做了两版方案。

## 2. 一份 spec，三样产物

`scripts/gen-demo-scene.mjs` 把一份 JSON spec 变成三样东西，保证 **demo 画的**和**基准画的**是同一份布局，不会各改各的走样：

```bash
node scripts/gen-demo-scene.mjs <工程目录> <spec.json> [输出目录]
```

| 产物 | 在哪 | 用途 |
|---|---|---|
| `<名字>.scene` + `.meta` | `<输出目录>/assets/` | 放进工程的 `assets/`，在编辑器里留着、进构建 |
| `<名字>.runtime.js` | `<输出目录>/demo-output/` | 在正在运行的预览页里执行，用引擎 API 把同样的节点建出来 |
| `<名字>.reference.html` | `<输出目录>/demo-output/` | 网页基准：`?mode=dom` 是浏览器自己的排版（文字应该长什么样），`?mode=canvas` 是每段文字只调一次 `fillText`（平台的画布对整串文字给什么，不折行） |

- spec 的字段全在脚本开头的注释里；样例在 `assets/demo-spec.json`（11 个节点：普通 / 粗斜体下划线 / 描边阴影 / 盒子里折行 / `CHAR` / `BITMAP` / 富文本 / 输入框 / 右对齐）。
- 坐标是 Canvas 节点的坐标：原点在页面中心，y 向上。节点按锚点摆放，标签默认锚点是左上角 `(0, 1)`。
- `.scene` 是从**编辑器建出来的模板场景**克隆的（默认是 `<工程>/assets/scene.scene`，spec 里可以用 `template` 换）：场景、Canvas、相机、全局对象原样照抄，只改名字、uuid 和背景色。自己凭空拼一个场景文件很容易漏对象，克隆不会。
- 把 `.scene` 写进 `assets/` 之后编辑器不会立刻认它：下次刷新编辑器窗口或重启时才导入，导入时可能改写 meta。
- 输出目录不给就是工程目录。**先用临时目录试跑**，满意了再拷进工程。

## 3. 场景节点的三种创建方式

| 方式 | 适合什么 | 怎么做 | 要注意 |
|---|---|---|---|
| **运行时脚本**（在预览页里建节点） | 试想法、量数据、复现问题。最快，刷新页面就没，不碰工程文件 | 在预览页里执行 `<名字>.runtime.js`，或者自己写一段页面内的脚本 | 节点不持久；页面会自己刷新，刷新后重跑一遍脚本即可 |
| **生成的 `.scene`** | 这个页面以后还要用、要进构建、要给别人看 | §2 的生成器，输出拷进 `assets/` | 编辑器导入的时序见上一节；meta 可能被改写 |
| **手写 `.scene`** | 需要精确控制序列化内容 | 见 **cocos-creator-scene-authoring** | 那边有压缩 uuid 和静态 UI 的写法 |

### 3.1 运行时脚本的最小写法

下面这段在预览页里就能跑（2026-12-15 在 3.8.8 的预览页上验过）：

```js
const C = (n) => cc.js.getClassByName(n);   // 页面上的 cc 是不完整的，类要按名字取
const canvas = cc.director.getScene().getComponentInChildren(C('cc.Canvas')).node;

const node = new cc.Node('probe');
node.layer = canvas.layer;   // layer 不对的节点不会被 Canvas 的相机画出来
node.parent = canvas;        // UI 节点只有挂在 Canvas 节点下才会被画
node.setPosition(-620, 290, 0);
const ut = node.addComponent(C('cc.UITransform'));
ut.setAnchorPoint(0, 1);     // 左上角；默认是 (0.5, 0.5)
ut.setContentSize(400, 30);

const label = node.addComponent(C('cc.Label'));
label.string = '';           // Label 一建出来文字就是 "label"，先清掉
label.fontSize = 22;
label.string = 'Hello مرحبا';
label.updateRenderData(true);          // 立刻排版，不用等下一帧
label.textLayoutData.parsedString;     // 每一行的文字
label.textLayoutData.lineIsRtl;        // 每一行是不是从右到左
label.textLayout.linesWidth;           // 每一行的宽度
```

生成器给的运行时脚本多做了三件事，自己写长脚本时照抄：所有节点挂在一个叫 `zz-spec` 的根节点下，脚本开头先把上一次建的根节点删掉，所以**反复执行不会越叠越多**；背景色一起设；位图字体先加载再建标签。

执行一个脚本文件时把它包成 `return (文件内容)` 再求值：文件本身是一个调用表达式，结果就是建了几个节点；包成函数体的话拿不到返回值。

### 3.2 生成的场景怎么核对

生成器会打印场景里有几个对象、脚本里有几个节点。放进工程之后，让编辑器导入，再看预览；手写的场景文件交给编辑器之前，按 **cocos-creator-scene-authoring** 的自检清单过一遍。

## 4. 驾驭预览页

- 地址：`http://localhost:7456/?scene=<场景 uuid>`，uuid 在场景的 `.meta` 里（完整的 36 位，不用压缩形式）。端口以编辑器的设置为准，3.8 默认 7456。
- **刚打开的几秒里引擎还没起来**：这时执行脚本会抛错（`System` 没定义）或者拿到空场景。轮询，别睡固定时间：

```js
// 返回 null 表示还没好；每 1–2 秒问一次
() => {
  if (!window.cc || !cc.director || !cc.director.getScene() || typeof System === 'undefined') { return null; }
  const canvas = cc.director.getScene().getComponentInChildren(cc.js.getClassByName('cc.Canvas'));
  return canvas ? 'ready' : null;
};
```

- **页面会自己刷新**：编辑器重新编译之后预览页自动重载，之后能看到调试工具栏又出现了。重载之后运行时建的节点都没了，要重跑脚本。
- **页面上的 `cc` 是不完整的**：常用的类要用 `cc.js.getClassByName('cc.名字')` 取；模块里的其它导出要 `await System.import('cc')`，那是另一个命名空间，别和 `window.cc` 混用。
- **顶层 `const` 不能求值两次**：第二次会报已经声明过。变量要么挂到 `window` 上，要么写在一个函数里。
- **截图的尺寸会变**：画布区域比浏览器窗口小（窗口 1280×800 时画布是 1280×720，顶上是调试工具栏）；打开几秒后后备缓冲还会从 1× 切到 2×。对比两张图之前先确认它们的像素尺寸一样。

## 5. 调试技巧

### 5.1 读引擎，而不是看图

"这行字断在哪、每个字母落在哪个位置"这类问题，直接问引擎比看截图准得多、也快得多：

- `label.updateRenderData(true)` 之后看 `textLayoutData.parsedString`（每行的文字）、`lineIsRtl`（每行的方向）、`textLayout.linesWidth` / `linesOffsetX`（每行多宽、从哪开始）。
- 要一个节点在世界里的矩形：`UITransform.getBoundingBoxToWorld()`，注意它的 y 轴和浏览器坐标是反的。
- 测试里也是同一套数据：引擎仓库 `tests/ui/` 下的测试直接断言这些字段，比对着截图写断言稳。

### 5.2 挂钩画布，记下引擎到底画了什么

引擎最终都要调画布的 `fillText`。把它包一层，就能知道每一段文字是整串画的还是一个字母一个字母画的、带了什么字体和方向：

```js
window.__calls = [];
const orig = CanvasRenderingContext2D.prototype.fillText;
CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
  window.__calls.push({ text, x, y, font: this.font, direction: this.direction });
  return orig.call(this, text, x, y, ...rest);
};
// ……让引擎画一帧……
JSON.stringify(window.__calls);   // 存成证据文件
```

`measureText` 同理，可以量出引擎量了哪些串、各量了多宽。`NONE` 模式一行一次调用；`CHAR` 模式是每个缓存单位一次。记下来的调用里能直接看到控制字符的码位（比如行首有没有加 `\u200F`），这是截图看不出来的。

### 5.3 孪生：一个引擎标签，旁边放一个"裸画布"标签

要回答"是引擎排错了，还是平台画布本来就画成这样"，在同一个页面上放两个标签：一个走引擎，另一个用同样的字体、同样的字号直接调 `ctx.fillText` 画同一串文字。两个一样，问题在平台；不一样，问题在引擎。位图字体同理：引擎选的字形和直接按码位查表画出来的字形并排放。

### 5.4 对比要客观

- 基准页和引擎截图**用同一份 spec**（§2），尺寸一致（`?zoom=` 控制基准页的缩放）。
- 先判"是不是同一幅图"：逐像素比较或者算相关度，一样的直接下结论，不一样的再去看差在哪。
- 看差异之前先裁到那一块、放大 4 倍以上。
- 折行类的差异不要一行一行对：引擎和浏览器断行的位置本来就可能不同，比墨迹覆盖的范围。

### 5.5 改了引擎源码之后

自定义引擎下，**改了引擎的 TypeScript，编辑器不会自动重新编译**：预览里跑的还是旧的包。要重启编辑器才会重编，重启之后确认预览用的包里已经有了新代码（在包里搜一个新加的标识符），再开始测。改工程自己的脚本则不用，预览页会自己刷新。

量东西的时候别信配置：2026-12-15 给一个功能开关加配置，配置文件看着都对，编出来的两版包字节数一模一样——开关根本没生效。是"量出来的数不对"暴露的，不是看配置看出来的。

### 5.6 症状 → 原因 → 处理

| 症状 | 原因 | 处理 |
|---|---|---|
| 节点建出来了，画面上没有 | 没挂在 Canvas 下，或者 layer 和 Canvas 不一样 | `node.parent = canvas; node.layer = canvas.layer;` |
| 标签刚建出来闪了一下 "label"，或者多量了一次宽度 | Label 的默认文字就是 "label" | 先 `label.string = ''`，设好其它属性再给文字 |
| `cc.Label` 是 `undefined` | 页面上的 `cc` 不完整 | `cc.js.getClassByName('cc.Label')` |
| 执行脚本报 `System is not defined`，或者场景是空的 | 引擎还没起来 | §4 的轮询 |
| `Identifier 'x' has already been declared` | 顶层 `const` 求值了两次 | 写进函数里，或挂到 `window` 上 |
| 两张截图大小不一样，没法逐像素比 | 画布比窗口小（顶上有调试工具栏）；后备缓冲 1× 变 2× | 先核对两张图的像素尺寸，裁掉工具栏 |
| 运行时建的节点没了 | 页面自己刷新了 | 重跑脚本（生成器的脚本可以反复跑） |
| 输入框的文字和占位符没出来 | EditBox 的两个标签是它启用之后下一帧才建的 | 下一帧再设（`setTimeout(..., 0)`） |
| 位图字体里的 emoji 不显示（单测里用合成字体看到的，真实 `.fnt` 没单独验证） | 位图字体的字形表按码点存，查表用的键对超出基本平面的字符对不上 | 别指望位图字体能画 emoji |
| 改了引擎代码，预览行为没变 | 编辑器没重编引擎 | 重启编辑器，确认包里有新代码（§5.5） |
| 阿文"连上了"/"没连上"，两张图说法不一样 | 看的是缩略图 | 放大 4 倍以上，或打印像素图（§1） |
| 预览里对的，真机上不对 | 预览是 Chromium 的画布，真机不是 | 在目标平台上单独取证，别拿预览的结论外推 |

## 6. 怎么给 AI 交代任务

交代得越具体，返回的越少走弯路。一份好的交代包含：

1. **问题**：一句话，能证伪。
2. **范围**：哪个工程、哪个引擎、哪个平台；哪些文件可以改，哪些不能动。
3. **验收**：拿什么数据下结论（哪个字段、哪两张图、差多少算一样）。
4. **已知的事实**：已经试过什么、排除了什么，省得它重走一遍。
5. **约束**：能不能重启编辑器、能不能装到手机上、能不能提交。

一次只改一处，改完就量。AI 报告"修好了"的时候，要它给出量出来的数或者读出来的数据，而不是"看起来对了"。

## 7. 清单

- [ ] 问题写成了一句能证伪的话，平台和证据形式都定了
- [ ] spec 存成了文件，布局和基准出自同一份 spec
- [ ] 预览页等引擎起来了再执行脚本（轮询，不是睡固定时间）
- [ ] 先读了引擎的布局数据，再去看截图
- [ ] 需要的时候挂钩了 `fillText` / `measureText`，调用记录存成了证据文件
- [ ] 截图放大到 4 倍以上才下"连没连"这类结论
- [ ] 对比的两张图像素尺寸一致
- [ ] 改过引擎源码的话，重启过编辑器并确认包里有新代码
- [ ] 生成器先在临时目录里试跑，再拷进工程
- [ ] 结论里写清了是在哪个平台上验证的，哪些平台没验

## 8. 已知边界

- 这里的流程只在**编辑器预览**（Chromium）上完整走过。原生真机、小游戏上怎么取图，各平台差别很大，见 **cocos-creator-plugin** 的模拟器部分，以及目标平台的工具链。
- 基准页的 `?mode=canvas` 只画一次、不折行，是用来对照"画布对整串文字给什么"的，不是折行的基准。
- 基准页里富文本只显示去掉标记之后的纯文字，不带颜色和样式。
- 生成器的 `.scene` 进工程之后的导入时序，只在 3.8.8 上看过（刷新或重启时导入，可能改写 meta）；其它版本未验证。
