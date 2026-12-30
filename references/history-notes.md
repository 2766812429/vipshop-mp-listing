---
name: vipshop-mp-listing
description: 唯品会商家后台（store.vip.com / pos-mp-admin.vip.com）新增商品。读取上架表和嵌入产品图，核对外链实际商品和 SKU，缺图时用淘宝以图搜图，处理并上传同型号的展示图与整套详情图。展示首图和列表图对应表格实物，其余展示图与详情图可用同型号不同颜色。填写类目、品牌、属性、商家 SKU、价格与库存，校验图片，生成透明底图，保存草稿并回填备注。适用于唯品会上架、新增商品、上架表、款图、色图、透明底图、唯品价、商家SKU 或 pos-mp/product/add。
metadata:
  agent_created: "true"
---

# 唯品会商家后台 新增商品（上架）

## 适用场景

- 用户给出「上架表.xlsx」（列：品牌、外网连接、一级类目、二级类目、三级类目、图片、商家编码、唯品价），要求在唯品会商家后台按表新增商品（1 条或多条）。
- 用户提到唯品会上架 / 新增商品 / 商品添加 / 款图 / 色图 / 唯品价 / 商家SKU / `store.vip.com/index#/pos-mp/product/add`。

> **边界（2026-12 用户明确要求）**：只按上架表**新增**，不要去翻/改店里已有商品（不要点开旧商品的编辑页）；用户对本店旧商品链接比较敏感。列表页只用「查询」做新商品的保存核对即可。

> **店铺（2026-12-18 用户明确要求「要根据表格选择对应的店铺再上架」）**：商家账号下有多个店铺，**先选对店铺，再开添加页**。表格有「店铺 / 店名 / 账号」列（表头含「店铺」「店名」）→ 按该列切换；没有该列 → 按表名归属（如 `优奇.xlsx` → `优奇玩具专营店`）并和用户确认，不能沿用浏览器残留的店铺。切换用 `H.switchStore(p, "优奇玩具专营店")` / `H.getStore(p)`（右上角 `input[name=name]`）。**所有标签共享同一登录会话，切店影响所有标签**；切店后 URL 会跳 `#/store/homePage`，要重新 goto 列表/添加页。每个 worker 在 `openAddPage` 前和保存前都核对 `H.getStore(p)`。实测账号下店铺：`优奇玩具专营店`、`糖墩墩家居专营店`、`艾莱佳家居特卖旗舰店`；切错店时类目树完全不同（如优奇有母婴用品，糖墩墩没有），且多个店有同商家编码的旧商品，**不要拿别店同编码旧 SPU 当成本次结果**，核对用本次新建的 SPU/商品 ID。

> **提速与双 AI 流水线（2026-12-21 用户明确要求，开工必读）**：
> 1. **商品 ≥5 款（或无外链需大量图搜）→ 优先启双 TaskSpace 流水线**：搜图子任务/AI 独占 `vip-hunt-<MMDD>`（**默认单标签串行 `pool: 1` + 每款间隔 3–5s 防风控，只碰淘宝**，开跑前先预检登录态，每核对好 3–4 款写独立批次文件如 `ready/batch-01.json`）；上架子任务/AI 独占 `vip-listing-<MMDD>`（2–3 标签，**只碰唯品会**，只消费已核对通过的批次文件）。两空间共享 Profile 1 登录态，但标签/控制权/文件选择器完全隔离；**不要同时读写同一个 `relist-cfg.json`**，且必保留目视核对 `main`/`sku` 拼图环节。
> 2. **图片上传提速与防超限（2026-12-23 起已更新为 3MB 上限，以下旧 1MB 参数作废）**：唯品会单张上传上限现为 **3MB**，`vip-image-prep.py` 单张上限 `≤2.95MB`（`MAX_BYTES=2950*1024`），详情图宽 `640~1600px`、起始质量 `q=94`（合规 JPEG 直接原样复制不二次压缩，超 2.95MB 才降质/缩宽）；开跑前必跑 `validate-cfg.mjs`（预检拦截 `>3MB` 即 `3*1024*1024` 字节）。**不要再压到 1MB/980KB，以免损失清晰度**。
> 3. **并发与无详情图优化**：`worker-image-hunt.mjs` 默认 `pool: 1` + `itemDelayMs: 4000` 防淘宝风控（需要时可显式调高，上限 `6`）；`worker-one-shot.mjs` 并发上限已提至 `5`（默认 `3`）；`useSpuImages` 已支持 `expectDetail`（无详情图不再死等 25s 误判 fallback）。

> **跨电脑环境说明**：helpers / 脚本路径以当前加载的 skill 目录为准（使用绝对 `file://` URL 导入 `scripts/vip-helpers.mjs`，复制到工作目录的脚本按本机路径改顶部 `BASE`/`HELPER`）。若本机存在多份同步副本（如 `.dsh\skills\`、`.cc-switch\skills\`），改完一处后同步其余**存在**的副本并核对 MD5；只有一份时无需同步。Python 命令示例写作 `py -3`，若目标电脑 `py` 不可用，改用 `python`、`python3` 或本机 bundled Python（`verify-spu.mjs` 已内置自动探测）。PowerShell 没有 heredoc：把每轮脚本写成 `.mjs` 文件，再运行 `ego-browser nodejs -e "await import('file:///.../round-01.mjs')"`。

## 一、取数与字段映射

1. 用 Python（`load_workspace_dependencies` 返回的 bundled python + openpyxl；或加载 DSH `office` 技能）读 xlsx，取每行：品牌、外网连接、一/二/三级类目、商家编码、唯品价，以及可能新增的「工厂名称/工厂地址」（或「厂家/厂家地址」）、「备注」等列。
   - **列位置不固定 → 按表头文字匹配，不要写死列字母**：厂家 = 表头含「工厂」或「厂家」的列；地址 = 含「地址」的列；备注 = 含「备注」；图片 = 含「图片」；其余按列名（品牌 / 外网连接 / 一级类目 / 二级类目 / 三级类目 / 商家编码 / 唯品价）。
2. **分组规则（2026-12-20 用户明确：空行分隔 = 一个链接 = 一个 SPU）**：**空行隔开的连续有效行 = 同一商品/同一链接 = 一个 SPU，每行一个 SKU**。块内多行即使款号/型号不同也合并到一个 SPU（优奇 2-7 行 6 个书包=1 个 SPU、36-37 行两款手表=1 个 SPU）——**不要按款号拆 SPU**；一个块内颜色重复时用别名色（3119）。缺少外链的有效行仍属于所在分组。需要拆块时先和用户确认。
   - 按表格嵌图、编码、型号和商品页实际选项核对各行款式。只创建表内 SKU，按核对结果映射颜色与编码。其他颜色的同型号素材可用于后续展示图和详情图。
   - **核对/回填用 SPU 编码（`prodSpuIdSet`）**，不要用款号搜索（款号会匹配旧商品、检索不准）；表格新增「备注」「SPU」两列，逐行回填 SPU。
3. 按下面规则映射到唯品会表单：

| 上架表列 | 唯品会字段 | 填写规则 |
|---|---|---|
| 一级/二级/三级类目 | 分类 | 在分类页逐级点选，必须选到三级 |
| 品牌 | 品牌 `select[name=brandId]` | 按文本选择：`HELLO KITTY`(10001015) / `迪士尼DISNEY`(10000363) / `蜡笔小新LARBEE`(10030762) |
| 生产厂家（表格后续新增列，列名以实际为准） | 生产/经销/进口厂家 `input[placeholder="生产/经销/进口厂家"]` | 按行原样填；**列不存在/该行为空 → 问用户，不能统一填固定值** |
| 厂家地址（表格后续新增列） | 厂家地址 `input[placeholder="厂家地址"]` | 同上 |
| 商家编码 | 商家SKU `#bc-[..]` | 原样填（如 `正港-6928036264705`、`点滴-LX-0272-绿色`、`仓-DB96691A大号书包`） |
| 商家编码 | 商品款号 `#vendorOsn` | **简化**：去掉中文前缀与横杠、括号内容，保留数字/字母（`正港-6928036264705`→`6928036264705`；`仓-2556A-KU`→`2556A`；`点滴-LX-0272-绿色`→`LX0272`）。同链接多行共用一个款号；有多个候选（如 `仓-DB96691A大号书包`/`B`）时取公共部分 `DB96691`（详情图「货号」可核对：大号 DB96691、小号 DB96692） |
| 唯品价 | 唯品价 `#vps-[..]` | 原值 |
| — | 市场价 `#mps-[..]` | 唯品价 × 2（59.9→119.8，99→198） |
| — | 全国仓现货数 `#inv-[..]` | 默认 `100`（每 SKU 100，列表页现货数=SKU数×100） |
| 外网连接 | 外网链接1/2 `#ou1-/ou2-[..]` | **不填，留空**（用户明确要求） |
| 外网连接、图片 | 图片来源与款式核对 | 先看表内图：有外链→打开表内链接核对取图；**无外链→用表格图去淘宝图搜自己找同款**（见 §三.2、§三.15）；缺图或货不对版同样图搜 |

4. **厂家 / 厂家地址（必填）**：
   - 上架表后续会新增「工厂名称」「工厂地址」（或「生产厂家」「厂家地址」）列 → **有列就按该行原样填**（不同商品可能不同厂家，2026-12-17 晚版表为 I=工厂名称、J=工厂地址）。
   - **表里没有这两列时必须问用户**，拿到用户给的厂家/地址才填；**不能自己编、不能几款统一填同一个固定值**（2026-12-17 用户明确：「厂家/地址之后会在表格增加，没有厂家/地址的你要问，不能统一填」）。
5. 商品名称 / 副标题 / 属性选项需要自己判断的，按 §5/§6 规则填，最后在汇报里列出「自行判断项」。
6. 颜色映射（唯品会标准色，选项 ID 见 reference）：库洛米→紫色 1654、美乐蒂→粉红色 45754、玉桂狗/大耳狗→蓝色 1656、帕恰狗→绿色 1652、绿色→1652、蓝色→1656、粉色→45754、紫色→1654。颜色一定以 SKU 图（`valueItemImg` 按选项顺序）目视核对。
7. **目标店铺**：表头含「店铺 / 店名 / 账号」的列 → 该行（或该表）的目标店铺名；没有该列 → 按表名归属或问用户（见上方「店铺」框）；同一个工作簿跨店铺时按行分组，切店必须在开新添加页之前做。

## 二、环境准备（ego-browser 关键点）

1. 先运行 `ego-browser skill` 读最新指南（v2.3.1）。
2. 建 space：`createTaskSpace("vip-listing-<MMDD>")`；自带的 `p1` 是 WeTab 新标签页，`p1.goto` 会报 `Not allowed`。**必须** `const p = await task.newPage()` 新建可控页（p2）。
2.5 **先选店铺**：`await H.getStore(p)` 看当前店铺；不对就 `await H.switchStore(p, "目标店铺")`。切完回 `#/store/homePage`，再 `goto` 商品列表 / 添加页。**在创建任何 add worker 之前切好**——切店会影响同 space 的所有标签（新标签也继承当前店铺）。每次开表/保存前都再读一次 `H.getStore(p)`，确认是表格对应店铺。
3. 进入添加页：`H.openAddPage(p)`（先 goto 商品列表再 goto add，见 §8 的坑）。之后 `H.pickCategory(p, "母婴用品", "喂养洗护", "儿童水杯")` 一步选完三级类目并等 `addProduct` iframe。
4. 表单在跨域 iframe `pos-mp-admin.vip.com/product*`：主页面读不到，用 CDP 隔离世界：
   `H.frameCtxId(p)`（默认匹配 `pos-mp-admin.vip.com/product`）→ `H.ev(p, expr, ctx)` / `H.evj(...)`；快照：`H.snapshotFrame(p)`。
5. 在 iframe 内点击/选择/输入直接用 ego 的 `loc=css:...`、`loc=role:...`、`text="..."`；CSS 里数字 id 写 `[id="1651"]`，带方括号的 id（`bc-[1654_0]-[9246_0]`）转义成 `input#bc\-\-...` 见 §7；用 `p.fill('loc=css:input#bc\\-\\[1654_0\\]\\-\\[9246_0\\]', v)` 或 `H.setSkuField`。
6. **用户可能会抢过浏览器控制**（右下角显示「你在控制」）→ 命令报 `Control of this task space is with the user`。此时停止操作，告知用户点「交还给 Agent」，然后 `takeOverTaskSpace("vip-listing-...")` 继续（用户发消息/图片催促时可直接 takeOver 恢复）。
7. 脚本 import 辅助模块必须用**绝对 file:// URL**（相对路径会解析到 ego lite 安装目录）：
   `const H = await import("file:///C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/vip-helpers.mjs");`（或 .dsh / .cc-switch 副本，内容一致）

## 三、主流程

### 1. 选类目

`H.pickCategory(p, l1, l2, l3)`：点 `text="<一级>"` → 二级 → 三级，确认「选择的分类：A > B > C」→ 点 `loc=role:button[name="下一步，填写资料"]` → 轮询 `Page.getFrameTree` 等 `addProduct`。成功后 iframe 变 `/product/addProduct`。已知三级类目见 reference（水杯、书包等）。

### 2. 核对同款与收集图片（新标签页）

- **先看表格对应行的产品图**。普通 Excel 浮图按锚点关联行。WPS `DISPIMG` 用公式里的图片标识从 `xl/cellimages.xml` 和 `xl/_rels/cellimages.xml.rels` 对应到 `xl/media/`，提取单张后目视核对。
- **图片来源决策（按优先级）**：
  1. **表内有外链** → 用新标签页打开商品，切到对应 SKU 核对型号、角色图案、外形、容量/尺寸和结构。默认款、搜索缩略图和标题可能指向其他商品；同一链接也可能混售多个型号，逐张检查展示图和详情。能确认的图保留。
  2. **表内无外链（该行「外网连接」为空）→ 自己去找图，不要空着**：用表格该行产品图去 [淘宝](https://www.taobao.com/) 以图搜图找同款素材，走 `scripts/worker-image-hunt.mjs` 两阶段流程（见 §三.15）。**图搜候选只是候选，必须打开候选页切 SKU 目视核对同型号后才收图**。找不到可用同款素材时跳过该商品，并在备注写明原因。
  - ⚠️ 图搜上传的两大坑（2026-12-20）：**表格图必须是真实存在的 .jpg**（WPS 导出的 .png 或路径写错会「上传不上去」→ 先 PIL 转 JPEG）；**上传完成后（预览图出现、按钮文字变「搜索」）才能点搜索**，上传慢要等，否则被当成再次上传。
- **外链缺失、商品不符或图片不全时**，到 [淘宝](https://www.taobao.com/) 上传表格对应的单张产品图搜同款，逐个打开候选商品并选择正确的 SKU，确认同型号后下载展示图及完整详情。**2026-12-18 用户再次明确：「展示图和商品详情页，只要是一个型号的，就算不同颜色也可以传」** → 同型号的「全部颜色 × 全部角度/详情」都应收齐（不只是表内 SKU 的颜色）：如 3860 折叠镜梳可同时用玉桂狗/美乐蒂/酷洛米三色素材，3228 星梦双饮太空杯可同时用凯蒂猫/大耳狗/美乐蒂/酷洛米四色素材。首图/列表图仍必须是表格对应 SKU 的款式。只收录同型号、同结构、同容量的图；同链接里混卖的**其他型号**（如「闪闪太空杯」/草莓熊 620mL 与 3228 星梦 650mL）要剔除。找不到可用的同款素材时跳过该商品，并在备注写明原因。
- `H.collectTaobaoMedia(ext)`：分段滚动 20 次触发懒加载并回到顶部，返回 `{ title, thumb[], sku[], det[{url,w,h}] }`。长页先确认已经看过详情末尾，未加载全时继续分段滚动到末尾，再重新采集：
  - 主图 `img[class*="thumbnailPic"]`（1440×1440 或 1440×1920）；SKU 图 `img[class*="valueItemImg"]`（800×800，顺序与颜色选项一致）；详情图 `img.descV8-singleImage-image`（水杯）或 `img.richImg`（书包），都带 `lazyload`，不滚动只有 `g.alicdn.com/s.gif`。
- 按来源顺序收集全部有效详情。剔除异型号、重复图片、空白、平台装饰和其他平台的价格或促销说明。资质与宣传内容以对应商品的可核验资料为准。遇到 `~crop,...~` 先用 `H.uncropAliUrl` 试取原图，取不到时按顺序保留有内容的切片，包含有效内容的短片也要保留。用 `H.filterDetailImages(det, 0)` 可先过滤已识别的平台装饰图。
- 用 `H.aliCdnVariants(u)` 取原图，用 `H.downloadImage` 将核对过的图保存至 `product-images/<商品>/main|sku|detail/`，按下一节统一处理。淘宝图搜与本次同款核对实例见 `references/vip-field-map.md`。

### 3. 图片规格与 1:1 转换

| 位置 | 要求 |
|---|---|
| 商品展示图（必填，≤12张） | 800≤宽/高≤2500，**宽高比必须 1:1**，单张≤1024K，jpg/jpeg/png；>1200 自动缩到 1200，png 自动转 jpg |
| 商品列表图（必填，1张） | 建议 950×1200，宽≥632、高≥800，≤1024K，jpg/jpeg；上传后弹「编辑商品列表图」裁剪抽屉（Element UI，见 §7），点「裁剪」 |
| 商品详情图（选填，≤50张） | 宽≥640，高≤3×宽，≤1024K，仅 jpg/jpeg |

- 主图本来就是 1:1（1440×1440）直接用；3:4（1440×1920）用 `H.makeSquareDataUrl(p, dataUrl, 1920, 1920, 0.88, 36)` 补成 1:1（模糊背景铺满 + 前景按高居中）→ 实测 1920×1920、270~430KB。输出到 `square/main-0N.jpg`，`jpegSize` 校验 w===h && ≤1024K。
- 列表图取该面板首张展示图的同一文件，上传后在裁剪抽屉确认。
- **上传前统一跑 `scripts/vip-image-prep.py`**（Python + Pillow）把 `main/ sku/ detail/` 处理到 `prepared/`：WebP/PNG→JPG、非 1:1 补方图并缩到 800~1200、详情图宽<640 放大到 800、高>3×宽自动切分、>1024KB 自动压质量；原图不动。**唯品会外网详情图常见 628px 宽，低于后台要求的 640，必须先放大（实测 628 宽的 2 张详情图重试 5 次仍传不进去，n=0）。** 见 §13。


### 4. 填基本信息

用 `frameCtxId(p)` 拿 iframe ctx 后（ego 点击/填写均穿透 iframe）：
- 品牌：`await p.selectOption('loc=css:select[name="brandId"]', { label: "HELLO KITTY" })`
- 商品名称 `#title`：必填，**≤30 字符**（按 JS `.length` 算，中文 1 字算 1）、**不能带品牌名**（前端自动拼接）、**不能写颜色**、卖点关键词堆叠式（如「儿童保温杯316不锈钢双饮吸管杯带背带便携水杯」23 字 / 「儿童保温杯316不锈钢口袋杯小巧便携吸管水杯」22 字 / 「儿童书包小学生女童护脊减负轻便双肩包大容量」21 字）
- 商品款号 `#vendorOsn`、副标题 `#subTitle`（≤10 字）、产地 `#areaOutput`（`中国大陆` 或 `广东广州`）；毛重/重量/长宽高选填可不填
- 填完 `ev` 读回验证

### 5. 填商品属性（`*` 必填）

- **每个类目属性不同**（水杯 8 个复选 + 3 个下拉 + 3 个文本框；书包 9 个复选 + 9 个下拉 + 3 个文本框）。**不要照抄另一个类目的 attrId**。先读 DOM：
  - 复选项与 optionId：`[...document.querySelectorAll('input[name="checkBoxAttributeId"]')].map(h => h.value + ' => ' + h.getAttribute('options'))`（options 是 JSON：`{attrName,name,optionId}`）。
  - 每行标签：取 `document.body.innerText` 里「商品属性」→「颜色（主属性）」之间的文本（`*` 即必填，`属性必填` 是提示）。
  - 下拉按 class 唯一定位：`select[name="desc-select"].required-class-<N>`（如书包：3218 有无背部缓冲棉 / 60 类型 / 3219 有无夹层 / 201 规格 / 1525 防水强度 / 2266 适用性别 / 1647 套装 / 495 商品产地 / 3119 防伪；水杯：nth=0 国产进口 / nth=1 风格 / nth=2 防伪）。**不要用 nth 猜**（不同类目 nth 意义不同），要么读选项文本再选。
  - 文本框用 placeholder 定位：`input[placeholder="生产/经销/进口厂家"]`、`input[placeholder="厂家地址"]` 等（用 `H.ev` 列出所有 `input[name="desc-text"]` 的 placeholder）。
- 复选：`await p.click('loc=css:input[name="desc-checkbox-<attrId>"][value="<optionId>"]')`
  - ⚠️ **保存前必须补勾一遍所有复选**（2026-12-18 踩坑）：属性区加载慢时会漏勾（尤其「功能」595=54235），保存报「**商品属性必填缺失**」却看不出缺哪项。保存前用 `ev` 遍历 `w.checks`，`if(el&&!el.checked)el.click()` 补勾再保存。
- 选「其他」后填写实际弹出的别名输入框。复选项常见 `multiAttr_<attrId>_<optionId>`，下拉项常见 `singleAttr_<attrId>_<optionId>`，例如 `singleAttr_980_11921`。以页面实际 DOM 为准。
  - ⚠️ **下拉选「其他」必须填自定义值**（2026-12-18 踩坑）：如干发帽类目「材质」无珊瑚绒选项，选「其他」后不填自定义值会保存失败报「其他必须填写自定义值」。在 select 所在的 `.form-group` 内找 `input[placeholder*=自定义]` 填入实际值（如「珊瑚绒」）。配置用 `selectsCustom:{"1":"珊瑚绒"}`（key=下拉 nth）。
- 水杯容量以同款包装、参数卡或用户提供的规格为准。规格选择面板出现可编辑别名时可写实际毫升数，例如 `650mL`，并填写「具体容量」字段。
  - ⚠️ **塑料杯（糖墩墩店）规格是容量区间，没有均码（2026-12-21 实测）**：`#panel-body-size` 按钮为 401-500ml=12181 / 501-600ml=12182 等区间，**没有 9246 均码**，配置里必须显式写 `size`（如 460ml→12181、570ml→12182），否则会默认选到错误规格。属性容量另填 check `[123, …]`（401-500ml=11944 / 501-600ml=11945）。必填属性：容量/材质 974（Tritan 选「Tritan（改性PCT）」）/类型 2526（吸管杯）/适用人群 118/风格 44/食品接触层材质 3705（塑料 85090）。**食品接触层选「塑料」会触发「工业产品生产许可证编号」必填**，表里通常没有这列，必须开工前问用户拿各厂家的有效证号，不能编。 manufacturers 参考：义乌霆永 `浙XK16-204-04007`、艾可思 `粤XK16-204-05407`（均为用户确认）。
- 食品接触层材质按实物选填。选择「塑料」「纸和纸板」等选项触发许可证字段时，使用该商品的有效证号。执行标准和许可证都按商品资料或用户明确适用的范围填写。2026-12-18 本批水杯用户提供的标准为 `GB4806.9-2016 GB4806.7-2016 GB4806.11-2016 GB/T40355-2021`，证号为 `粤XK16-204-05407`。本批梳子的执行标准为 `Q/GZML 6`。下批逐款核对。
- 属性已确认填法（2026-12）：水杯=保温杯 36156 + 容量（500ml以上 45599，400-499ml 45603）+ 材质 不锈钢 11956 + 样式 弹盖 43565 + 国产 4675 + 适用场景 通用 25646 + 食品接触层材质 金属 85092 + 主年龄段 6岁以上 20612 + 内胆材质 316 70961 / 316L 70962 + 风格 卡通 5290 + 具体容量-新。书包=适用阶段/适用人群 小学 + 类型 双肩包 + 有无夹层 有 + 有无背部缓冲棉 有 + 功能 保护脊椎 + 适用年龄 6岁-14岁 + 闭合方式 拉链 + 材质 织物（聚酯纤维）+ 卡通形象 Hello Kitty + 图案 卡通 + 防水强度 防泼水 + 适用性别 女童 + 规格 大号 + 尺寸(长*宽*高cm)。全量见 reference。
- 厂家/地址只按上架表列或用户当次告知填写，**不要写死默认值**（见 §一.4）。

### 6. 销售属性 + SKU

- **颜色**：`p.click('loc=css:input#input_color')` → 面板 `#panel-body-color` 出现 → 点 `button[id="<colorId>"]`。
  - **每点完一个颜色面板就收起**：多颜色要循环「再点 `input#input_color` → 点下一个颜色」，否则报 `zero-sized bounding box`。
  - 颜色选中顺序 = SKU 行 `cid` 的序号：第 1 个颜色 `[1654_0]`、第 2 个 `[45754_1]`、第 3 个 `[1656_2]`…（`<colorId>_<index>`）。
  - **别名色模式（2026-12-18 糖墩墩关键发现）**：有的店（如糖墩墩）颜色面板**只有「其他颜色」`3119` 一个按钮**，没有标准色。此时纯靠 `3119` 无法区分多个 SKU，必须用别名：
    1. **每加一个「其他颜色」→ 立即在该 `.color-item input.input-alias` 填别名 → 按 `Tab`（blur 触发页面保存）→ 才能加下一个**。（2026-12-18 用户明确指点：先连加 3 个再改别名，第 3 个会加不上；必须先改别名再添加。）
    2. 别名按用户要求带品类，如「紫色毛巾」「蓝色干发帽」「KT毛巾粉」「KU浴巾紫」（`颜色+品类` 或可辨识简称），不要只写颜色。
    3. 填完逐个读回真实 `cid`（`3119_0`/`3119_1`/`3119_2`），按 SKU 行顺序对应商家编码，**不能只按 `3119` 区分**。
- **收起颜色面板再点规格（2026-12-18 踩坑）**：毛巾/面巾类目颜色面板有完整标准色、面板较高，会遮挡规格输入，`p.click(input#input_size)` 报 `intercepts pointer events`。填完颜色后**真实点击标题框 `input#title`**（在面板外、会被滚动到且不被遮挡，触发 blur 收起面板），再点规格。不要用 `input_color` 再 toggle（toggle 状态乱、面板可能没关反而把规格面板关掉）。
- **规格**：`p.click('loc=css:input#input_size')` → 读 `#panel-body-size button` 的 id 再点（水杯 `9246:均码`；干发帽 `9246:均码`；**毛巾/面巾类是 `11813:其他`**；书包类目有 `3957:S` `3958:M` `3959:L` `9246:均码`，**默认一律优先选 `9246` 均码，不要取第一个非 -1 按钮（会错选 S）**）。**别硬编码空值**：配置有 `size` 就用，否则优先 9246，没有再动态读 `#panel-body-size button` 里第一个 `id!=='-1'` 的按钮。规格别名（`.size-item input.input-alias`）存在时填「均码」。第一个颜色+规格选定后，再加颜色会自动带出规格行。
- **类目额外必填（2026-12-20）**：
  - 手办/模型：「执行标准」必填（通用填 `GB 6675.1-2014`）；休闲玩具无该必填项。
  - 儿童手表：还必填「进网许可证号」（通用填 `无`）、「执行标准」（通用 `GB/T 6044-2016`），以及**售后维修信息**。
    - **售后维修信息一律选「手表」模板，不再逐字段手填（2026-12-21 用户明确要求）**：在售后信息区「请选择模板」下拉选「手表」（`afterSaleSelectTmpl` 的 `option value=13277`, `templateType=6`, vendorId 1100012837），`onchange=setTemplateInfo` 会自动填充全套售后字段。做法（隔离世界即可，`ev(ctx)`）：`sel.value='13277'; sel.dispatchEvent(new Event('change',{bubbles:true}))` → 等 2s → 读回 `afterSaleTelephone` 有值（如 18132629856）即成功；同时把 bootstrap-select 显示文本设成「手表」。填充内容：质保365天/商家质保/保修凭证「凭会员下单订单日期」/维修费说明/售后联系方式/售后电话 18132629856/特殊说明/其他/价保周期10。已写进 `worker-one-shot.mjs`（`AFTERSALE-TMPL` 日志），失败才回退旧的手填 `a.*`。
    - **改已有商品（编辑页 `/product/edit`，非 iframe）**：同样用上面方法选手表模板；保存按钮 `#saveProduct` 走 `/product/saveProduct`，响应 `code:200`（msg「提交审核成功」）即落库。注意：该后台只保存填充后的字段值，**不保存模板选择本身**——重新打开编辑页下拉会回到「请选择模板」，但字段内容保留，这是正常的，不要重复纠结。批量改已有商品 SPU 时：列表页按 SPU 查 → 点 `a[onclick*="/product/edit"]` 含该 SPU 的编辑链接 → 新标签编辑页 → 选手表模板 → hook `$.ajax` 捕获 `/product/saveProduct` 响应确认 code 200。
  - 「其他」下拉/勾选必须填自定义值，且**用真实输入**（JS 赋 value 框架不认）：单选 `singleAttr_<attrId>_<optionId>`（手表：电池供电 / 无定位功能 / 无触控）、多选 `multiAttr_<attrId>_<optionId>`（电源方式其他 `multiAttr_1480_53411`）；玩具「分类」只能选其他 → 填自定义值（如 儿童相机/手持风扇/储蓄罐/面具）。
- 行生成后 `#color-size-tbody tr` 的 `td[data-cid]` / `td[data-sid]` 可读出真实 `cid/sid`。**按读回的 cid 对应商家编码**，不要靠猜：

| 字段 | input id | 值 |
|---|---|---|
| 商家SKU | `bc-[1654_0]-[9246_0]` | 上架表商家编码 |
| 市场价 | `mps-[...]` | 唯品价×2 |
| 唯品价 | `vps-[...]` | 原值 |
| 全国仓现货数 | `inv-[...]` | `100` |
| 外网链接1/2 | `ou1-/ou2-[...]` | **留空** |

- 填写用 `H.setSkuField(p, k, field, value)`（内部用 getElementById，避免 CSS 括号转义）或 `p.fill('loc=css:input#bc\\-\\[1654_0\\]\\-\\[9246_0\\]', code)`。
- `td[name=isMultiplePrice]`、`td[name=lessSalePrice]` 系统自动；城市专享默认「否」(`#isNotCityExclusive`)；尺码表默认「不使用尺码表」(`sizeTableId` 空)。

### 7. 上传图片（款图 + 色图）—— 重点：逐张上传 + 破图重传

- 面板/控件命名：款图 `panel-main` / `panel-list` / `panel-detail`，输入 `#uploadMainImage` / `#uploadListImage` / `#uploadDetailImage`，切换用 `a[href="#panel-spu-main"]`（款图 tab）→ `a[href="#panel-main"]` / `#panel-list` / `#panel-detail`。色图：`a[href="#panel-sku-<cid>"]`（如 `#panel-sku-1654_0`）→ `a[href="#panel-main-<cid>"]` 等，容器 `#panel-main-1654_0`，输入 `#uploadMainImage__1654_0`。
- **展示图每个面板最多 12 张**。款图首张用表格该组的一款对应实物图，默认取首个 SKU。每个色图的首张用表格当前 SKU 对应的实物图。**后续尽量排满核对过的同型号其他颜色和不同角度**（用户 2026-12-18 明确：「只要是一个型号的，就算不同颜色也可以传」），按来源顺序去重；图片里的额外颜色无需创建 SKU，也不改 SKU 数量/编码对应。**款图和每个色图都上传同一套扩充后的展示图与详情图**（仅首图按各自 SKU 颜色调整）。
- **列表图用各面板第 1 张展示图的同一文件**，上传后点「裁剪」。
- **详情图每个面板最多 50 张**。款图、每个色图均可按来源顺序复用整套有效详情图，**包含同型号其他颜色**（用户 2026-12-18 再次确认）。优先上传完整内容，不要只挑表内颜色的图；仅剔除其他型号、重复图、空白、平台装饰和无关资质（如非本品牌授权图）。图片预处理切片后也要计入上限；超限时优先保留完整、覆盖产品结构、功能和规格的图，记录取舍。
- 展示图按上传顺序 append：要控制第 1 张（如把产品图放最前，见 §10）必须先 `removeAllImages` 清空、再按目标顺序逐张重传。
- **批量上传 + 同款不同色省时流程（2026-12-21 用户明确指点，优先照此做）**：
  1. **商品展示图、商品详情图都可以批量上传**（一次多选文件），不用每张单独传。
  2. **先上传款图面板**（款图 tab 的展示图 / 列表图 / 详情图整套）。
  3. 切到每个颜色 tab，点面板上方的「**使用款图图片**」按钮，把款图整套图片直接套用到该色面板。
  4. 然后**只改每个颜色的首图**：商品展示图第 1 张换成该色表格 SKU 实物图（列表图同步用该色首图；详情图沿用款图整套，不用动）。
  5. 这样每色只需替换 1 张首图，不必每色重复上传整套展示图 + 详情图，可大幅提速。
  6. 批量/套用后仍必须核对各面板张数、首图与破图（`H.verifyPanels`）；有破图或漏传的再逐张补传。
- ⚠️ **上传后必须校验**（`H.uploadPanelImages(p, ctx, kind, cid, files)` 已实现；批量失败率高是 2026-12-18 的旧情况，批量后务必校验，缺/破再逐张补）：
  - 唯品会图片上传**偶发失败**：接口返回成功并生成 `http://a.vpimg2.com/upload/merchandise/pdcpos/...jpg` 的缩略图 URL，但该 URL 实际 404 → 缩略图显示破图（broken icon），**点保存会弹「异常信息：方图尺寸不符合规格」**（用户截图反馈过）。
  - **优先批量上传**（展示图/详情图一次多选）；若批量后出现破图或漏传，再改为逐张 `setInputFiles(input, [file])` 补传：每张后轮询面板 `img` 数量 +1 且最后一张 `naturalWidth > 0`（2026-12-18 曾遇 5 张一批挂 1 张，所以批量后必须校验、缺的逐张补）。
  - 破图处理：点该缩略图项里的 `.remove-pic`（`<div class="col-sm-6 col-md-1"><a class="thumbnail"><img …><span class="remove-pic fa fa-trash-o" onclick="removePic(this)">`，点击即删、无确认框）删掉 → 重新上传同一文件，最多重试 5 次（实测重试后都能成功）。`uploadPanelImages` 会自动做 `removeLastImage` + 重试；返回 `{ok,n,expected,broken,retries,fails}`。
  - 保存前对照已核对的清单复查各面板首图、列表图、图片张数与破图；`H.verifyPanels(p, ctx, panelIds, expectedCounts)` 可同时核对数量与破图。
- 列表图裁剪抽屉是 **Element UI**：`.el-drawer__container.el-drawer__open`，内含 `button.el-button--primary`（文本「裁剪」）/`button.el-button--default`（取消）。等它出现后点 primary 按钮，`#panel-list img` 才会变 1。（**不是** jQuery `.ui-dialog`，用 `.ui-dialog` 永远等不到。）
- 展示图删图：`#panel-main .main-image-div .remove-pic` 或统一 `el.querySelectorAll('.remove-pic')`；上传弹窗/校验提示是 jQuery UI `.ui-dialog`，用 `H.visibleDialogs` / `H.clickDialogButton`；crop 抽屉用 Element 按钮，别混淆。
- 截图确认上传结果：`await p.screenshot({ path })`。

### 8. 保存、核对、汇报

- 保存前用 `H.getFormState(p, ctx)` 读回全量核对：品牌、标题、款号、勾选项、下拉、文本框、颜色/规格、SKU 字段、各图片面板数量 + 破图数（`H.verifyPanels`）。
- 点 `loc=role:button[name="保存"]`（或 `H.saveProduct(p, ctx)`）→ 等 `.ui-dialog` 出现「新增商品成功！商品id为 <id>」→ 记录 id → 点「确定」→ iframe 跳 `/product/jump/save`。
  - 若弹「异常信息：方图尺寸不符合规格」= 有破图/非1:1，回到 §7 修复。
  - 若弹「**商品属性必填缺失**」= 复选属性漏勾（见 §三.5 保存前补勾）。
  - ⚠️ **资质避雷「速干」（2026-12-18 踩坑）**：标题或属性含「速干」会触发平台资质警告（要求上传检验资料）。用户未提供检验资料时，标题和功能属性里**去掉「速干」、保留「吸水」**，避免保存/审核埋雷。
  - ⚠️ **保存超时误报**：编辑页返工保存慢时 `saveProduct` 可能超时报失败，但实际已成功。超时后先查 `.el-message-box/.el-dialog` 是否含「成功！商品id」再判断，别急着重存（会重复）。
- **保存后重新进添加页**：`p.goto("...#/pos-mp/product/add")` 同 hash **不会重载 iframe**（会停在 `/product/jump/save`）→ 必须 **先 goto 商品列表页 → 等 2s → 再 goto add**（`H.openAddPage(p)` 已封装）。
- 验证：打开 `https://store.vip.com/index#/pos-mp/product/toQueryProductList`，**用 `#prodSpuIdSet`（SPU 商品编码，一行一个）填值后点 `loc=role:button[name="查询"]`**，读表格行（`H.queryListRows(p,{spu})` 已封装；款号 `#vendorOsnSet` 会搜出旧商品、检索不准，**不要用于核对**；新 SPU 刚建可能有索引延迟，可用 `#productName` 回退再按 SPU 文本过滤）：
  - ⚠️ **列表内容在 iframe 里（2026-12-18 踩坑）**：`store.vip.com/index` 只是 SPA 导航外壳，商品列表在 iframe `pos-mp-admin.vip.com/product/toQueryProductList` 中，必须用 `H.frameCtxId(p, "product/toQueryProductList")` 精确定位这个 iframe 的 ctx（默认 `frameCtxId(p)` 会匹配到第一个隐藏 frame 而读不到列表）。顶层 `p.evaluate` 读不到列表内容。页面上有「不再弹窗提醒」等浮层按钮，先关掉再操作。
  - 每行：`商品编码:SPU-…`、`所属类别:…`、标题、`唯品价`、`现货数`、`审核状态`（「待提交」）、`商品状态`（「从未上架」）。
  - ⚠️ 多个编码一次查可能漏结果（实测 8 个只回 7 个 SPU）→ **逐个 SPU 分别查最稳**；商品名称模糊查也可能查不到新商品（索引延迟），用 `H.queryListRows(p,{spu})` 或 `{name}` 回退。
  - ⚠️ **核对一律用 `#prodSpuIdSet`（SPU）**：款号会搜出旧商品（实测 DB96691 同时回 4 个 SPU，其中 2 个是本次新建、2 个是旧商品）、还会漏（实测 TGKT0171 新 SPU 查不到）→ 只用 SPU；逐个 SPU 查最稳。把 SPU 逐行回填表格新增的「SPU」列。
  - 核对：现货数应 = SKU 数 × 100（400/200/200），唯品价为表内价。
- **自动核对 + 自动回填（2026-12-21 新增，晚间增强）**：把 `scripts/verify-spu.mjs` 复制到工作目录改顶部配置区（BASE/SPACE/PAGE_LABEL）→ `ego-browser nodejs -e "await import('file:///.../verify-spu.mjs')"`：
  - 按 `relist-cfg.json` 里全部商家编码批量查列表 → 按标题匹配到 worker → 取 SPU / 唯品价 / 现货数 / 状态；新 SPU 索引延迟或**库存对不上（`stock !== skuCount×100`）时自动等待重查（最多 3 轮）**，仍不一致打印 `WARN-STOCK-MISMATCH` 提示人工复核；
  - 写 `work/verify-result.json`，并**自动探测可用 Python**（`py -3` → `python` → `python3` → `.workbuddy/binaries/python/versions/*/python.exe`）调用 `scripts/backfill-table.py` 生成 `<原表>_已上架.xlsx`（新增「备注」「SPU」列，保留 WPS 嵌图）；
  - 可放 `work/backfill-notes.json`（`{"P01":"人工补充"}`）追加备注；不想自动回填加 `--no-backfill`（ego `-e` 下参数可能拿不到，可直接注释掉脚本末尾那段）。
- **流程以「保存成功」为终点**（2026-12-17 用户明确：结尾就以保存结尾，用户自己看/自己提审）：不点「提交审核」，也不用问是否提交审核。
- 收尾：关闭外网标签页，保留商品列表页（可保留查询结果）给用户：`await task.finish({ keep: ["p2"] })`；本轮处理结果按 §三.11 回填备注并新增「SPU」列。
- **做错了要能回滚（2026-12-20）**：把误拆/重复的草稿 SPU 移入回收站——列表页勾选行 → `p.click('loc=role:button[name="删除商品"]')` 拿 `receipt.dialog`（「确定将选中商品放入回收站吗？」）→ `p.acceptDialog()`；`H.deleteProductsBySpu(p,[spu])` 已封装（只删待提交/从未上架的草稿）。删后列表缓存刷新需几秒再查。
- 向用户汇报：3 个商品的 商品id / SPU编码 / 标题 / 款号 / 颜色→商家编码→唯品价→库存 / 图片张数 / 审核状态；填写字段表（标明自己判断的：颜色、规格、名称、「其他」自定义文案、厂家信息、属性选项）；需要用户确认的问题（颜色对应、属性是否与实物一致）。

### 9. 修改已保存商品（返工：改列表图等）

- 列表页**按 SPU**（`#prodSpuIdSet`，不要用款号）查到该 SPU → 用 JS 点它的编辑链接（`a.btn-op[onclick*="/product/edit"][onclick*="SPU-…"]` 在 `ev` 里 `.click()`；用 ego css 选择器会匹配多个同 onclick 的锚点）→ 弹新标签 **`https://pos-mp-admin.vip.com/product/edit`**（POST 直开，**独立页面不是 iframe**）。
- 编辑页结构与添加页一致（同一套 `#panel-main[-cid]` / `#uploadListImage__cid` / `#color-size-tbody`…）；`H.frameCtxId(ep)` 匹配 root frame，helpers 全部可复用。
- 改色图列表图流程：`H.showImagePanel(ep,"list",cid)` → `H.removeAllImages(ep, ctx, "panel-list-"+cid)` → `H.uploadPanelImages(ep, ctx, "list", cid, [该色 sku 图])` → 全部面板 `H.verifyPanels` → 保存。
- **返工：把已保存草稿的展示图/详情图扩充为「同型号多色全套」**（2026-12-18 实测，用户要求「只要是一个型号的，就算不同颜色也可以传」后返工 P1/P3）：
  1. 正确店铺的列表页用 `#prodSpuIdSet` 精确查本次商品（`vspuid` 必须是本次商品 ID）→ JS 点该行的 `a[onclick*="/product/edit"]` → 等到新标签 `/product/edit`；等 `document.body.innerText` 含该 SPU 再操作。
  2. 编辑页没有品牌下拉（只显示文本）：`H.getFormState` 已做空值保护（此前 `#brandId` 为 null 会报 `Cannot read properties of undefined`）；自己写读状态也要用 `document.querySelector('#brandId')?.options` 防护。
  3. 对**款图 + 每个色图**的 `panel-main[-cid]` 与 `panel-detail[-cid]` 逐个 `H.removeAllImages` 清空；**不要动 `panel-list[-cid]`**（列表图仍是该面板第 1 张展示图时无需改）。清空后 `H.verifyPanels` 确认全为 0。
  4. `H.showImagePanel(ep, kind, cid)` → `H.uploadPanelImages(ep, ctx, kind, cid|null, files)` 重新逐张上传：款图与每个色图用同一套 `main`（每色首图按该 SKU 颜色，其后混排同型号其他颜色/实拍）与同一套 `detail`；每次返回 `ok:true` 再继续。编辑页上传偶发失败率更高（实测 168 张总重试 20~22 次，全部最终成功），`uploadPanelImages` 自带破图检测 + `removeLastImage` 重试；若 `ok:false`，先 `verifyPanels` 看缺失张数，再补传缺的清单文件。
  5. 全部面板 `H.verifyPanels`（核对 n=清单张数、无破图、每张 `naturalWidth>0`）→ 点「保存」→ 等 `.ui-dialog`「**更新商品成功！商品id为 <id>**」→ 确定 → 跳 `/product/jump/edit`。保存前检查标题、SKU、价格库存未被改动。
  6. 列表页最终复核：SPU、商品 ID、唯品价、现货数（=SKU数×100）、待提交/从未上架 不变。
- 保存弹窗是「**更新商品成功！商品id为 <id>**」→ 确定 → 跳 `/product/jump/edit`（不是 jump/save）。
- 批量改多个商品：每改完一个 `ep.close()`，再在列表页换下一个 **SPU** 查。

### 10. 透明底图（从商品图生成）

- 位置：`商品图片` → `透明底图` subtab（款图 `a[href="#panel-bottom"]`，色图 `a[href="#panel-bottom-<cid>"]`），面板 `panel-bottom[-<cid>]`，最多 1 张、可选（无红 *）。页面要求「100K-600K 透明底 png，尺寸无限制」。
- 流程（**helpers 已封装**，直接调 `H.*`，别手点）：
  1. `const r1 = await H.startTransparentGen(p, ctx, cid)`（cid = 色图 `"1654_0"`、款图 `null`/`""`）：切透明底图 tab → 点「从商品图生成」→ 抽屉 `#tab-main` 商品展示图 → 选第 1 张原图（色图 = 该色 SKU 图；款图 = 展示图第 1 张）→ 点「开始生成」。返回 `{ok, items}`。
  2. `const r2 = await H.waitTransparentResult(p, ctx)`：等约 10~40s（轮询 `使用此图` 数 > 0 且文本不含「生成中」；中途别重复点，按钮会变「终止生成」）→ `{ok:true, useBtns:3}`（「生成结果」3 个候选 + 3 个「使用此图」）；失败/超时 → `{ok:false, ...}`。
     - 常见候选问题：空占位（`static/img/empty.png` / 空棋盘格）、带背景道具/文字标签、主体被截断。
  3. `await H.zoomCandidateShot(p, ctx, "cand-<name>.png")` → `read_image`（DSH）看放大的候选图 → 选一张最好的（单件完整、干净、无文字/道具）→ `const r3 = await H.useTransparentCandidate(p, ctx, idx, cid)` → 面板出现 1 张图（`naturalWidth` 415~1090 都算成功），抽屉自动隐藏。
     - **默认选最后一张候选（2026-12-18）**：3 个候选中**中间第 2 张常是空白占位图**，默认取 `useBtns-1`（最后一张，通常是干净产品图）比取中间稳；用 `work/trans-pick.json` 可按 `<name>-spu`/`<name>-skuN` 逐面板指定候选 idx 覆盖。用户会在截图上箭头指明要哪张，以用户为准。
     - ⚠️ **应用后必须校验破图 + 自动重试（2026-12-18 踩坑）**：`useTransparentCandidate` 返回 ok 不代表图有效，要 `panelImageState(p, ctx, "panel-bottom[-cid]")` 看 `naturalWidth>0`、`broken.length===0`。若破图：`removeAllImages` 删掉 → `showImagePanel(p,"bottom",cid)` → 重新 `startTransparentGen` 生成 → 换下一个候选再试，最多 3 轮（实测款图 spu 曾破图一次，重试候选 2 成功）。
     - **生成失败 / 无可用候选 → 跳过**，不要卡住；**并记下来，备注列要写**（§11）。
  4. `verifyPanels` 把 `panel-bottom*` 也带上再保存。
  - 底层细节（需要自己做时）：抽屉 `.el-drawer.rtl.cut-out-select-drawer`（Element 抽屉，不是 .el-dialog/.ui-dialog）；tab `#tab-main`；原图 `.imgs-content .choose-item`（选中 class 变 `choose-item is-choosed`）；按钮文本「开始生成」/「使用此图」。
  - 放大截图原理（`zoomCandidateShot` 内已实现）：用 CDP `Page.captureScreenshot` 的 `clip` 取 `.el-drawer__body` 下半区（整页 `p.screenshot` 缩太小看不清）。
- 首张使用表格对应款的完整实物图，方便从商品图生成透明底图。已授权返工时，如原首张为海报或特写，按 §三.7 的顺序重传展示图，列表图也换成新首图，再生成透明底图并保存。
- **失败策略（2026-12-21 用户明确）**：透明底图是选填项——**款图（spu）生成失败 1 次就跳过**，不再空等 3 轮；SKU 色仍最多 3 轮。失败结果必须写进上架表备注（`work/trans-<name>.json` 由 `backfill-table.py` 自动生成「款图生成失败已跳过（选填）」等文字）。
- 踩坑：编辑页里款图 tab 的 `a[href="#panel-spu-main"]` 可能被 `li#li-spu` 挡住（ego click 报 `li intercepts pointer events`）→ 用 `ev` 里 `document.querySelector('a[href="#panel-spu-main"]').click()`。

### 11. 回填上架表（备注列）

- 本轮处理后按行回填现有「备注」列，缺列时加在当前最右列之后；**并在其后新增「SPU」列（2026-12-20 用户要求：新增一列写对应 SPU，按 SPU 核对而不是款号）**。无异常可留空。
- **备注只显示问题，不写确认类流水账（2026-12-21 用户明确要求，覆盖旧写法）**：用户嫌原来备注（图搜同款标题/链接、图片张数、SKU 颜色映射明细、透明底图、列表核对结果）太长太乱，要求「只用显示问题就行，比如哪个是自己编的、哪个信息缺失随便写的」。按三段式写，每段只列需人工核对的项：
  - `【自拟·待核对】`——AI 自己编的：标题/副标题、颜色对应或别名命名、款号与颜色映射（写明按什么推断、非表格原始数据）。
  - `【按图片显示填写】`——材质/类型/规格/风格/适用人群/食品接触层等**按产品图或同款参数判断**的属性，直接写「按产品图/同款参数显示填写」并带依据（如「容量570ml按图搜参数卡」「材质Tritan按产品图 Tritan奶瓶级材质」）。**不要写「类目通用填写、未与实物核实」**——用户 2026-12-21 明确指出这是「随便写」，这些属性本就是按产品填的，备注要体现依据而不是自我否定。
  - `【信息缺失·待确认】`——真正缺依据或有冲突的：执行标准未填/取自类目模板（非实物标注）、许可证号沿用别批需核对、容量表格值与图搜值冲突等。
  - 同 SPU 的多个 SKU 行写相同备注。三段都无内容时可留空。旧版 `【自拟项·待确认】` 统一口径与三段对齐；`【无详情图】` 若仍需要可保留在段内。
- **「无详情图」必须在备注里写清楚（2026-12-20 用户明确要求）**：凡没上传详情图（只上了表格实物图当展示/列表图）的 SPU，其所有行的备注开头统一加 **`【无详情图】`** 并写明原因（图搜无同款素材/未采到）+「仅上传表格实物图（每色1张）作展示图/列表图，未上传详情图（选填）」；有详情图的写明「详情图 N 张/面板」。口径：按最终合并后的 SPU 统计（如 2-7 行合并成一个 SPU，只要该 SPU 有详情图，块内各行都算有）。
- 写入方式：**优先用脚本自动回填（2026-12-21 新增）**：`py -3 "C:\Users\27668\.gemini\config\skills\vipshop-mp-listing\scripts\backfill-table.py" "<原表.xlsx>" --cfg "<BASE>/relist-cfg.json" --verify "<BASE>/work/verify-result.json" --out "<BASE>/<表名>_已上架.xlsx"`（通常由 `verify-spu.mjs` 自动调用）。脚本按 worker 的 `rows` 把「备注」「SPU」写到该块所有行，备注自动汇总：图搜来源/缓存、SKU 颜色映射、展示/详情图张数、**透明底图失败项（`work/trans-<name>.json` 里 status=skip 的会自动写成「款图生成失败已跳过（选填）」等）**、执行标准/许可证、列表核对结果、`【自拟项·待确认】`；原表不动，zip 手术只改 sheet1.xml（保留 cellimages/media）。人工补充写 `work/backfill-notes.json`（`{name: "..."}`）或 worker `_note`。
- 手工写入方式（无脚本时）：WPS DISPIMG 工作簿用 `zipfile` 只改 `xl/worksheets/sheet1.xml`（在每行 `</row>` 前插入 `<c r="K2" s="1" t="inlineStr"><is><t>…</t></is></c>` + `L` 列 SPU；表头行加 K1「备注」L1「SPU」；XML 转义 `& < >`）。校验：除 sheet1.xml 外所有条目逐字节一致，`DISPIMG` 公式仍可解析。
- **返工后要同步更新备注**：把「展示图 N 张、详情图 M 张（同型号多色：…）」写清楚；用户要求「同型号不同颜色也可以传」时备注里注明。
- 普通 xlsx 可用 bundled Python + openpyxl 更新。WPS `DISPIMG` 嵌图工作簿定点更新对应的 `xl/worksheets/sheetN.xml`，保留 `xl/cellimages.xml`、`xl/drawings/`、图片关系和 `xl/media/`。同一表可能同时包含单元格嵌图和浮图。写入前后核对 ZIP 图片相关条目与内容，确认公式和绘图锚点仍能解析到原图片。
- **WPS 正打开该 xlsx 时文件被锁**：`os.replace` 会报 `PermissionError: [WinError 5] 拒绝访问`。**不要强行改/关用户的 WPS**；把改好的工作簿另存为新文件（如 `优奇_已上架.xlsx` / `优奇_已上架_完整版.xlsx`），在汇报里说明原表被 WPS 打开所以另存，并保留原文件不动。再次更新时用 `zipfile` 读改写，先写临时文件再尝试 `os.replace`；被锁就继续另存新名。更新后校验：仅 `xl/sharedStrings.xml` 变化，`xl/media/*`、`xl/cellimages.xml`、`xl/drawings/*`、`xl/worksheets/sheet1.xml` 与原始备份逐字节一致，DISPIMG 公式仍在。
- ⚠️ **绝不要用腾讯文档/本地预览编辑器保存回填表（2026-12-21 踩大坑）**：用户预览打开 `_已上架.xlsx` 后，编辑器会自动保存，把 WPS 的 `xl/cellimages.xml` + `xl/media/*` 嵌图整套转成 `xl/richData/*`，WPS `DISPIMG` 公式全部变成 `#VALUE!`，产品图全丢；且编辑器写入常只落在文档实例、磁盘 mtime 不变（点 Ctrl+S 也不落盘）。**对策**：① 回填/改备注一律用 `zipfile` 直接改磁盘文件，不用编辑器/表格 MCP 写；② 若嵌图已被编辑器破坏，从**原始表**重建：读原始表 sheet1.xml，写入备注/SPU 两个 inlineStr 列，其余 ZIP 条目原样复制（保留 cellimages/media），`os.replace` 覆盖；③ 校验：`xl/cellimages.xml` 存在、`DISPIMG` 计数 >0、图片单元格不是 `#VALUE!`、mtime 已更新。参考本工作目录 `work/rebuild-final.py`。
- **多价格 SKU 核对（已修复）**：`verify-spu.mjs` 的 `parseRow` 正则已支持价格区间 `([\d.]+(?:-[\d.]+)?)`（如 `29.9-69.9`），不再把多价格 SPU 误判为 `CHECK`。

### 12. 多标签并行上架（商品多时）

**可行，已实测（2026-12-17）**：同一 space 里 `task.newPage()` 开多个标签都打开添加页，各自 iframe 独立（`H.frameCtxId(page)` 互不干扰）；`Promise.all` 并发 `pickCategory`（两个类目）+ `fill` 实测 OK，2 套「选类目+进编辑页+填标题」6s 完成（串行约 10s）。表单状态各自独立，互不覆盖。

**并发做法（worker 池）**：

```js
const task = await useTaskSpace("vip-listing-...");
const M = 2;                       // 并发标签数：建议 2~3（同 space 最多 5 页，要留 p2 列表页）
const workers = [];
for (let i = 0; i < M; i++) workers.push(await H.newAddWorker(task)); // { page, ctx }，已打开 #/product/add
const queue = [...products];       // 上架表解析出的商品数组（每个含 类目/SKU/图片目录）
async function run(w) {
  while (queue.length) {
    const prod = queue.shift();    // 一个商品只归一个 tab
    try {
      w.ctx = await H.pickCategory(w.page, prod.l1, prod.l2, prod.l3);
      // … 填表 / 颜色规格 / SKU / 图片(逐张校验) / 透明底图 / 保存 —— 全部把 p 换成 w.page、ctx 换成 w.ctx
      if (!saved) { /* 失败记录 */ }
      w.ctx = await H.openAddPage(w.page); // 保存后 iframe 停在 /product/jump/save，接下一单先重进添加页
    } catch (e) { console.log("worker 失败", prod.name, String(e).slice(0, 200)); }
  }
}
await Promise.all(workers.map(run));
```

**规则 / 注意**：
1. **一个商品只归一个 tab**：同一 SPU 绝不在两个 tab 同时编辑/保存（后保存会覆盖先保存）。
2. **共享只读准备先做**：下载淘宝图、方图/方图转换、目录结构由主控先一次性准备好，各 tab 只读本地文件。
3. **透明底图等待最值得并行**：每张「开始生成」要等 10~40s。tab A 点完开始生成后**先别等**，切去操作 tab B/C 的填表/传图，过一会再回 A 轮询 `使用此图` → 截图 → 选图 → 点使用此图。截图文件名按 tab/颜色区分（`tb-<cid>-cand.png`），别互相覆盖。
4. **保存**：各 tab 可各自保存；怕风控/并发问题就串行点保存（哪个 tab 先完成先存）。保存弹窗「新增商品成功！商品id为 <id>」照旧。
5. **并发默认 3（2026-12-21 起）**：`worker-one-shot.mjs` 不写 `relist-pool.json` 时默认 `min(3, 款数)` 并行（多款自动开标签，单款仍 1 个）；`table-to-config.py` 生成的 `relist-pool.json` 也默认 3（单块为 1）。想串行写 `{"concurrency":1}`。图片上传偶发 404 由 `uploadPanelImages` 逐张校验重试兜底；最多 4 并发 / space 总页数 ≤ 5~6（含列表页）。
6. **错误隔离**：每个商品 try/catch，失败记下来（可重试一次），别让一个 tab 的异常拖死整个池；结束后逐个 `page.close()`，最后 `finish({ keep: ["p2"] })`。
7. **2026-12-17 再跑一轮（重新上架，2 tab）实测**：fill（整张表 2/4 色 SKU）+ upload（P1 155 张 / P2 63 张，`Promise.all` 并发）全成功、几乎无重试；透明底图可**两两成对**：tab A、B 各开一个 tab 的「开始生成」→ 同时等到结果 → 各自 clip 放大截图 → 分别选 → 同时点「使用此图」；剩下单独一个再单独做。P3 复用已保存完的 tab（`openAddPage` 重进）继续。三个商品 2 轮跑完（P1+P2 并行 → P3）。
8. **【已不推荐，保留备查】三段式模板脚本**：`scripts/worker-fill.mjs` / `scripts/worker-upload.mjs` / `scripts/worker-save.mjs`（2026-12-17 实战版）——并行请直接用 `worker-one-shot.mjs` + `relist-pool.json`（见 §三.14）——复制到工作目录，改文件顶部 `base`/`IMG`/`SPACE` 常量 + 准备 `relist-cfg.json`（worker 字段说明见脚本头注释）→ 按 fill → upload → 透明底图 → save 顺序跑，`relist-run.json` 的 `names` 控制跑哪些 worker。


### 13. 图片预处理（`scripts/vip-image-prep.py`）

上传前跑一次，把抓下来的外网图统一成后台能直接收的 JPG（Python 3 + Pillow，本机已装）：

```powershell
py -3 "C:\Users\27668\.gemini\config\skills\vipshop-mp-listing\scripts\vip-image-prep.py" "G:/.../product-images/P1-梳子"
py -3 "C:\Users\27668\.gemini\config\skills\vipshop-mp-listing\scripts\vip-image-prep.py" "G:/.../product-images"   # 批量：自动找含 main/sku/detail 的子目录
# 路径指向你读取的那份技能副本即可（.workbuddy / .dsh / .cc-switch 内容一致）
```

- 输入目录约定：`main/`（主图）、`sku/`（颜色图）、`detail/`（详情图），可选 `square/`。
- 输出：`<商品目录>/prepared/{main,sku,detail}/` + `report.json`（逐张记录 原尺寸/格式 → 新尺寸/体积/质量）。原图不动。
- 上传模板用 `colorSkuFiles` 指定 `prepared/sku/` 下各 SKU 的首图文件名，顺序与 `colors` 一致。用 `displayFiles` 和 `detailFiles` 列出相对 `prepared/` 的已核对图片，例如 `main/front-blue.jpg` 和 `detail/spec-01.jpg`。按来源顺序列全有效详情（包括预处理切片）；没有某类补充图时对应列表填 `[]`。脚本按商家编码读取页面真实 `cid`，首图和列表图自动选对应文件，后续展示图与整套详情按清单复用。
- 模板适用于空图片面板，上传前逐个核对文件和面板上限。中断时，先核对已成功的图片及顺序，再用 `H.uploadPanelImages` 续传缺少的同一清单文件；首图错误时重建对应面板。旧 `mainDir`、`details` 配置仍可运行，新商品用显式清单。
- 规则：`main`/`sku`/`square` → 1:1、800~1200、JPEG（非 1:1 用模糊背景补方图）；`detail` → 宽<640 放大到 800、高>3×宽纵向切分（`xxx-01.jpg`、`xxx-02.jpg`）、≤1024KB；已合规的 JPEG 原样复制；透明 PNG 白底合成。
- 实测：这是 2026-12-18 踩到的坑——唯品会详情图 628px 宽 < 640，上传面板连续失败（n=0）；跑本脚本放大到 800 后可直接上传。

### 14. 一键上架单款脚本（`scripts/worker-one-shot.mjs`）—— 推荐首选

**2026-12-18 糖墩墩 8 款 20 SKU 实战跑通**，把 §三.5~§三.10 的所有踩坑修复都内置了。**商品多、类目属性复杂时优先用这个，而不是三段式 worker-fill/upload/save**。

- 内置修复：别名颜色（每加一个先改别名再 Tab）/ 收起面板再点规格 / 动态规格按钮 / selectsCustom 自定义值 / 逐 SKU 价格（市场价自动=vps×2）/ **上传失败最多 3 轮自动补传** / **透明图破图自动重试其他候选** / **保存前补勾复选属性** / 控制权三态接管判断（每步前重新探测）。
- 用法：复制脚本到工作目录，改顶部配置区（`HELPER` 路径 / `BASE` 工作目录 / `IMG` 图片根 / `SPACE` 任务空间 / `PAGE_LABEL` tab），准备 `relist-cfg.json` 和 `relist-run.json`，然后单 tab 串行跑：
  ```bash
  ego-browser nodejs -e "await import('file:///.../worker-one-shot.mjs')" -- P1
  # 批量：for p in P1 P2 P3; do ego-browser nodejs -e "await import('file:///.../worker-one-shot.mjs')" -- $p; done
  ```
- worker 配置两种颜色模式二选一：
  - **别名色模式**（重复色 / 只有「其他颜色」3119）：`skus:[{code,alias,vps},...]` + `colors:[[alias,code],...]`（**必需**，上传面板按它找 cid）+ 可选 `colorBtn`（默认 3119）；alias 用「颜色+品类」。
  - **标准色模式**：`colors:[[colorId,code],...]` + `sku:{mps,vps,inv}`（单行价格）或 `skus` 逐 SKU 价。
  - 通用字段：`name, cat, brand, title, osn, sub, area, checks, selectsClass`（按 `required-class-N` 选，推荐）/`selectsNth`, `customs:{"singleAttr_980_11921":"儿童相机",...}`（「其他」的自定义值，key=实际输入框 id）, `afterSale:{days,nature,cert,maint,contact,tel}`（仅儿童手表必填）, `texts, displayFiles, detailFiles, size`（默认优先 9246 均码）。
  - **2026-12-20 新增修复**：默认规格优先 `9246` 均码；`customs` 与售后字段用 `p.fill`+Tab 真实输入；`ensureControl` 遇到用户接管会轮询等 90s 而非直接失败；每款开始前 `dismissDialog()`；类目树未加载出目标一级类目时等待/重进；`zoomCandidateShot` 截图超时 try/catch 不中断。
  - 跑法小坑：ego `-e` 模式下 `-- P1` 参数拿不到 → 用 `relist-run.json` 的 `names:["P1"]` 控制（或逐个改写）。SKU 多时单款 10min+ 会被前台超时切后台：先用 SPU 查列表确认是否已 SAVE；没存再补跑（上传前会自动校验已有图片，无需重传）。
- 每款跑完从输出读 `ONE-SHOT-DONE <name> OK <id>` 记录商品 ID；失败 `ONE-SHOT-FAIL` 看原因，已完成款重跑不会重复上传（上传前自动校验面板）。
- 透明图候选挑选可用 `work/trans-pick.json` 逐面板指定；破图重试逻辑已内置，一般无需人工干预。
- **透明底图失败策略（2026-12-21 优化）**：款图（spu）是选填项，**失败 1 次就跳过**（`transSpuAttempts` 默认 1，不再空等 3 轮）；SKU 色仍最多 3 轮（`transSkuAttempts` 默认 3）。每款结果写 `work/trans-<name>.json`（含 `label`/`status`/`attempts`/`tried`），失败会打印 `TRANS-NOTE`，并由 `backfill-table.py` **自动写进上架表备注**（如「透明底图：款图生成失败已跳过（选填）；其余已生成」）。
- **保存结果落盘**：`work/one-shot-results.json`（每款 `{ok,id,error,at}`），核对/汇报直接读，不用翻日志。
- **提速 / 多款并行（2026-12-20 新增，2026-12-21 更新）**：单款慢在「逐张上传 ~1s/张 × 面板数」+「透明图 10~40s/面板」的等待。
  - **默认并发 3**（多款时自动 `task.newPage()` 开 N-1 个新标签共享 names 队列；每款全程同一标签；`relist-pool.json` 可覆盖为 1~5）。实测 3 款 47 分钟里的上架阶段约 13 分钟 → 并发 3 + 批量上传/使用款图图片后可压到约 5 分钟。
  - **上传走批量 + 「使用款图图片」**（见 §三.7 2026-12-21 用户指点）：展示图/详情图批量上传；先传款图整套 → 各色 tab 点「使用款图图片」→ 只改每色首图。
  - `w.zoomShot:true` 才截图放大候选（默认跳过：省 ~1-3s/面板，也避免 P19/P12 那种 CDP 截图超时中断）；破图重试逻辑不变。
  - 上传单张的轮询/确认等待已从 550ms+1200ms 收紧为 350ms+600ms（`uploadPanelImages` opts.pollMs/postMs 可调），单张约 1s；失败仍自动重试/补传。
  - 实测若还想更快，最大头是「详情图 × 每个色图面板」（如 6 SKU 书包 175 张里 126 张是详情图）；详情图选填，可与用户确认「详情只上款图/只上少量」来砍 60%+ 上传量。
  - **店铺守卫（2026-12-20 实测新增）**：并行/新标签时店铺可能是别的店（实测 3 标签首跑全挂在 `pickCategory`：店铺是「艾莱佳家居特卖旗舰店」，类目树没有文教用品/母婴用品）。现在有 `relist-store.json`（`{"store":"优奇玩具专营店"}`，或 `relist-pool.json` 的 `store` 字段）时，one-shot 开工前 `INIT` 与每个 worker 开始前都会 `getStore` 核对、不对就 `switchStore` 切回（串行链避免多标签同时切；切完回列表页）。实测首跑 `INIT STORE-SWITCH 艾莱佳家居特卖旗舰店 -> 优奇玩具专营店` 后 3 标签 2 分 09 秒全部保存成功。
  - **保存串行锁（2026-12-20 已内置）**：`doSave` 走 `withSaveLock`，多标签并行时同一时刻只有一个标签在点保存，其余排队等（日志 `SAVE-LOCK wait` / `SAVE-LOCK start +Nms`）；某款保存失败不影响后续排队。失败款会打印 `ONE-SHOT-FAIL` 并把标签带回列表页，可单独重跑该款（上传前自动校验已有图片，不会重复传）。收尾会自动关闭并行新开的临时标签，只留 PAGE_LABEL。
  - **开跑前先预检配置**：`node "C:/Users/27668/.gemini/config/skills/vipshop-mp-listing/scripts/validate-cfg.mjs" "<工作目录>"`（检查字段/title 长度与品牌词/价格=唯品价×2/图片文件存在与张数上限/手表售后与电话格式/自定义值 id 形态/run 名单命中）→ 通过再跑，省得跑到一半才挂。
  - 其他可选开关：`detailOnColorPanels:false`（详情图只上款图面板，色图面板不传详情，可少传 60%+ 图；⚠️ 2026-12-20 实测休闲玩具别名色款开它保存会报「色图【其他颜色（尼克橙色相机）】：商品详情图不能为空!」→ 去掉该开关重跑即可；不确定的类目别开）；`skipTrans:true`（不做透明底图）；`sku.mps/inv` 缺省时分别按 唯品价×2 / 100 回退；别名模式不写 `colors` 也能从 `skus` 自动派生；`colorSkuFiles` 缺省默认 `sku-01..0N`。

### 15. 无外链自动图搜采图（`scripts/worker-image-hunt.mjs`）

**表格某商品「外网连接」为空时，用表格产品图自己去淘宝找同款图片。** 2026-12-20 用户明确要求：无外链不要空着，要自己去找图；2026-12-21 提速改造：**自动匹配候选 + 并行扫描/采集 + 款号缓存 + 详情图只下前 N 张**。自动命中后仍建议抽看主图/SKU 拼图确认型号。

- 辅助函数（`vip-helpers.mjs`）：`taobaoImageSearch(p, task, imagePath)`（上传表格图→触发图搜→定位结果页→返回候选）、`collectTaobaoSearchCandidates(p)`（候选链接去重）、`saveTaobaoMedia(media, outDir, {concurrency, maxDetail})`（**并发下载**到 `main/sku/detail/`，过滤装饰图并只取前 `maxDetail`（默认 18）张详情；会先清空旧 `main/sku/detail` 防止混图）。
- 用法（**阶段用 cfg.phase 控制**，ego `-e` 下 argv 可能拿不到参数）：
  1. 准备 `image-hunt-cfg.json`：
     ```json
     { "phase": "search", "pool": 1, "itemDelayMs": 4000, "downloadConcurrency": 5, "maxDetail": 18,
       "workers": [{ "name": "P01", "tableImage": "...jpg", "hint": "凯蒂猫 酷洛米 暖手宝 充电 2000 hw8",
                     "cacheKey": "hw8", "minSku": 2,
                     "match": { "must": ["hw8","2000"], "any": ["凯蒂猫","酷洛米","暖手宝"], "anyMin": 2, "minSku": 2, "maxScan": 3 } }] }
     ```
     `table-to-config.py` 会自动生成 `cacheKey`（如 `hw8`/`10607`/`2105`）、`minSku`（=块内 SKU 行数）和默认 `hint`（品牌+类目+款号 token）；`match` 可省略，脚本会从 hint 自动推导（带数字的英文/型号 token 作 must，如 `650ml`/`10607`/`570ml`/`2105`/`hw8`/`2000`；中文词作 any，至少命中 2 个）。`url` 填了跳过图搜。
  2. **搜索 + 自动匹配**（`phase:"search"`）：`ego-browser nodejs -e "await import('file:///.../worker-image-hunt.mjs')"`。
     - 串行图搜（避免淘宝结果标签串台）→ 按 hint 加权排序候选 → **默认单标签串行（`pool: 1`）+ 间隔 `itemDelayMs`（默认 4000ms）防风控**，自动扫前 `maxScan` 个候选：打开候选页滚动采集标题/参数/主图/SKU图/详情图 → `evaluateMatch` 校验 must 型号/容量、any 关键词、`minSku`、主图/详情图数量；
     - **第一个精确匹配即停**，立即下载素材到 `product-images/<name>/tb/`、写缓存，并记 `chosen/autoMatched/collected`；
     - 未命中则 `chosen` 留空、`scanned` 里留每个候选的匹配原因，人工从 `candidates` 选一个填 `chosen`。
  3. **采集**（`phase:"collect"`）：已自动采集的复用；缓存命中直接复制；其余并行 lane 采集 + 并发下载 → 写 `image-hunt-manifest.json`。
  4. **缓存（按款号）**：`~/.vipshop-listing-cache/hunt/<cacheKey>/`（`meta.json` + `media/`）；下次同款号直接命中跳过图搜（`--no-cache` 或 `cfg.noCache:true` 可禁用；`cfg.forceSearch:true` 强制重搜）。
  5. **拼图确认**：`py -3 "C:\Users\27668\.gemini\config\skills\vipshop-mp-listing\scripts\hunt-sheets.py" "<BASE>"` → 只生成 `work/sheet-<name>-main.jpg` 和 `sheet-<name>-sku.jpg`（**详情图不做拼图**，按顺序取过滤后的前 N 张；如需剔除平台价格条/榜单/残条，写 `work/detail-exclude.json`：`{"P01":[1,4,7]}` 或文件名）。
  6. 之后跑 `table-to-config.py "<原表>" --out "<BASE>" --validate`（自动并入 `tb/` 图、**并行预处理**、重建配置、跑预检）→ `worker-one-shot.mjs` 上架。
- 核对规则：自动匹配只是提速，命中结果在 `image-hunt-result.json` 的 `chosen/autoMatched/autoPicked/scanned` 可查；上架前抽看 main/sku 拼图确认同型号；同型号不同颜色都可能收（首图/列表图仍用表格对应 SKU 实物，见 §三.2）；找不到同款素材就跳过并在备注写明。
- **自动匹配 must 别用容量词（2026-12-21 实测）**：淘宝标题普遍不写容量，`must:["570ml"]`/`["460ml"]` 会导致全军覆没（4 个候选全因「缺型号/容量」落空）。must 用表内款号数字（如 `2610`）或角色词，容量只放 hint 不设 must；候选再靠「角色+结构」any 词和 SKU 图数量 picking。
- **同款识别以包装/参数卡文字为准（2026-12-21）**：表格图包装上的系列名（如「三丽鸥家族系列 米乐双饮太空杯」）是锁定同款的关键词，比角色或容量更准。P03 曾误选「艾可思 320ml 口袋杯」（角色对但容量/杯型不符），靠包装文字改选「米乐双饮太空杯」才对。采图后必须抽看 main/sku 拼图与表格实物逐项比对（杯型、盖子结构、容量、角色），不一致就换 chosen 重采；换候选时同时改 `cacheKey`（如 `3565`→`3565b`）绕开缓存。
- 图搜入口 DOM（2026-12-20 实测可用流程）：点 `.image-search-icon-outerMode` 打开「按图片搜索」面板（`div.image-search-context-wrapper-active`，可见）→ `waitForFileChooser` + 点 `#image-search-upload-button` → `chooser.setFiles(表格图.jpg)` → 轮询到预览 `.image-search-success-img` 出现且 `#image-search-upload-button` 文本变「搜索」→ 再点它提交（多数会新开结果标签，URL 带 `localImgKey=…`）→ `collectTaobaoSearchCandidates` 取候选。表格图先用 PIL 转 JPEG（PNG 传不上）；上传慢要等；每个结果页都是标签页，采完 `page.close()`（脚本已自动关闭）。
- **淘宝降风控策略（2026-12-21 实测，必读）**：
  - **默认单标签串行（`pool: 1`）+ 打开每款前间隔 3–5 秒**（`worker-image-hunt.mjs` 已将默认改为 `pool: 1`、`itemDelayMs: 4000`）。**不要 3 个标签同时并发打开淘宝/天猫商品页**——2026-12-21 实测 `batch-03` 并发开 3 个标签直接触发 `login.taobao.com/havanaone/login/login.htm` 登录风控跳转；改为单标签串行 + 4.5s 间隔后 4 款全部零拦截完成。
  - 优先复用**同一个已登录淘宝标签**顺序打开候选页，不要反复新建/关闭大量标签页。
  - 一旦跳转至 `login.taobao.com` 或出现验证码/滑块，**立即停止**，不重试、不绕过；请用户手动完成一次登录/验证后再续跑。
- **双 AI / 双 TaskSpace 流水线（2026-12-21 新增，≥5 款优先启用）**：`ego-browser` 支持按用户明确指令同时运行多个独立 TaskSpace（共享 Profile 1 登录态，但标签/控制权/文件选择器完全隔离）：
  1. **搜图 AI**：独占 `vip-hunt-<MMDD>`（**1 个淘宝标签串行 + 3–5s 间隔防风控**，只碰淘宝），专跑图搜 → 扫候选 → 下载 → **目视核对 `main`/`sku` 拼图**剔除错图/大促条 → 每完成 3–4 款写一个独立批次文件（如 `ready/batch-01.json`）。
  2. **上架 AI**：独占 `vip-listing-<MMDD>`（2–3 个标签，只碰唯品会），只消费已核对通过的批次文件做预处理 → 填表 → 批量传图 → 透明底图 → 保存 → 核对 SPU（**不要两个 AI 同时读写同一个 `relist-cfg.json`**；搜图 AI 不碰唯品会，天然避免切店冲突）。
  3. **交接单标准格式（`ready/batch-XX.json`）**：搜图 AI 按此字段交接，上架 AI 直接消费无需重读原图/重猜参数：
     ```json
     {
       "batch": "batch-01",
       "products": [
         {
           "name": "P01",
           "status": "ready",
           "chosenUrl": "https://detail.tmall.com/item.htm?id=...",
           "tbTitle": "淘宝/天猫原标题",
           "capacity": "如 530ml/780ml",
           "material": "如 Tritan / PC / PP",
           "type": "如 吸管杯 / 儿童杯 / 随手杯",
           "mainCount": 3,
           "skuCount": 5,
           "detailCount": 0,
           "mainExclude": [],
           "skuExclude": [],
           "detailExclude": [],
           "isApprox": false,
           "sharedWith": [],
           "notes": "核对说明（如同款一致、跨款共用链接、近似款提醒）"
         }
       ]
     }
     ```
  4. **桌面端无详情区快速降级（2026-12-21）**：`H.collectTaobaoMedia` 滚动 4 次仍无详情容器且高度停涨时自动早退（返回 `noDetailDom: true`），避免无意义长滚动增加风控；若该款最终 `detailCount=0`，备注开头标 `【无详情图】`。
  5. **适用阈值**：1–4 款的小表直接单 AI 顺跑；≥5 款（或无外链需大量图搜）优先启双 TaskSpace 流水线，既重叠等待时间又守住「必看拼图核对同款」的底线。

### 16. 表格 → 配置生成器（`scripts/table-to-config.py`）—— 建议开工第一步

**2026-12-20 新增，拿 1219 优奇表反验：15 块/37 SKU 全部识别，14 块与最终人工配置逐字段一致（剩 1 块是最终配置历史缺失）**。把「读表 → 按空行分组 → 导表格图 → 建图片目录 → 写配置骨架」这些搬运全自动化，人只做判断：**图搜选款 + 填属性**。

- **三层分工（不同类目互不影响）**：
  1. 生成器（与类目无关）：解析 xlsx 嵌图（DISPIMG 单元格图 + 浮动图）按行导出 `work/table-images/rowNN.jpg`，**并自动生成全表缩略图拼图 `work/table-sheet.jpg`**（开工前 1 分钟扫一眼查品牌一致性/误合并/缺图）；按空行切块 `P01…`；每块取表里的 `类目/品牌/工厂/唯品价/商家编码` → 建 `product-images/<PXX>/{main,sku,detail}`（`sku-01..` 按行序，`main-01`=首行图；已有 `tb/` 图搜素材会自动并入 main-02../detail-01..，可用 `work/detail-exclude.json` 剔除详情序号）→ **并行调 `vip-image-prep.py`** → 写 `relist-cfg.json` / `image-hunt-cfg.json`（含 `cacheKey`/`minSku`）/ `relist-run.json` / `relist-pool.json`（默认并发 3）/ `work/table-to-config-report.md`。
  2. 类目模板（随类目变，`references/category-templates/*.json`）：按三级类目匹配（`match.cat` 全路径或 `match.cat3`）。`defaults` 放该类目固定项（checks / selectsClass / customs / afterSale / texts / size / sub / brand / **orgTexts：按厂家名匹配预填执行标准等**）；`need` 放按款才能定的项，生成器**只把 defaults 未预填的项写成 `_todo`**（已预填的不再重复提示）。**已沉淀 6 个模板：bag（书包）/ toy-leisure（休闲玩具）/ watch-kids（儿童手表）/ figure（手办模型）/ handwarmer（暖手宝/暖脚宝）/ plasticcup（塑料杯）**。
  3. 校验（`validate-cfg.mjs` 已扩展）：任何字段值含 `TODO` 一律 ERR（`未填 TODO → title` 等），`_todo` 原样提醒；开跑前必然被拦住。`table-to-config.py --validate` 生成完自动跑一遍。
- **用法**：
  ```
  py -3 "C:\\Users\\27668\\.gemini\\config\\skills\\vipshop-mp-listing\\scripts\\table-to-config.py" "G:/.../1219优奇(1).xlsx" --out "G:/.../上架优奇"
  # 可选：--prefix P（默认）｜--only P01,P03｜--map mycols.json（改列名映射）｜--fresh（不保留已有值）
  #       --no-images / --no-prep｜--pool N（默认 3）｜--run-all｜--store "优奇玩具专营店"｜--validate（生成后自动预检）
  ```
- **模板复用（2026-12-21 优化）**：同类目第二次直接命中模板，defaults + orgTexts 自动预填，报告只列真正还需人工判断的项（标题/款号/颜色/容量/材质/类型/许可证号等）；暖手宝、塑料杯模板已沉淀，下次同类目无需再 probe。
- **生成器不猜的（必须补 TODO）**：`title`（30 字内标题）、`osn`（款号）、`colors`/`skus.alias`（颜色 ID 或别名）；类目模板 `need` 里的按款项。
- **幂等重跑**：再跑一次会**保留 `relist-cfg.json` 里已填的值**（title/osn/colors/checks/selectsClass/afterSale/texts…按 key 合并），只刷新 `rows`、图片清单、`colorSkuFiles` 与 `_todo`；图搜采集完 `tb/` 后再跑一次即可把新图接进 `displayFiles`/`detailFiles` 并重新预处理。`--fresh` 可强制重建。
- **列识别**：按表头文字自动匹配（品牌/外网连接/一/二/三级类目/类目/图片/商家编码/唯品价/库存/款号/商品标题/工厂名称/工厂地址/店铺·店名）；找不到用 `--map` 指定；`商家编码`+`唯品价` 是必需列。**店铺**：表里有唯一「店铺/店名」列会自动写 `relist-store.json`，没有该列就用 `--store "优奇玩具专营店"` 写；one-shot 靠它自动核对/切回店铺（见 §三.14 店铺守卫）。
- **新类目怎么办**：模板没匹配到 → 该块 `_todo` 会写「未匹配类目模板 → 先跑 probe-attrs.mjs」。用 `scripts/probe-attrs.mjs`（在工作目录放 `work/probe-cats.json`：`{space,page,cats:[[一级,二级,三级,key],...]}`）把该类目属性探测成 `work/attr-probe-<key>.json`，再在 `references/category-templates/` 新增同名模板（对照 field-map §20~§22 的选项 ID），下次同类目 0 人工。**注意探测只覆盖属性区，手表「售后维修信息」这类独立区块要另外看。**
- 推荐顺序：放表 → `table-to-config.py`（自动，可带 `--validate`）→ 图搜（§15：`phase:"search"` 自动匹配/缓存 → `hunt-sheets.py` 抽看 main/sku → 未命中再人工填 `chosen` + `phase:"collect"`）→ 填 `_todo` → 再跑一次 `table-to-config.py --validate` 接图并**并行预处理** → `validate-cfg.mjs` 0 error → `worker-one-shot.mjs`（**默认并发 3**）→ `verify-spu.mjs` 自动按 SPU 核对并回填 `_已上架.xlsx`（§8/§11）。

## 四、踩坑速查

- `p1.goto` 报 `Not allowed` → 用 `task.newPage()` 新建页。
- **店铺错 → 全错**：右上角 `input[name=name]` 是账号店铺切换下拉（选项如 优奇玩具专营店 / 糖墩墩家居专营店 / 艾莱佳家居特卖旗舰店），点开 `.el-select-dropdown__item` 选。所有标签共享同一登录会话，切店会影响所有标签；必须**先切好店再开 add 页**（切完会跳到 `#/store/homePage`，重新 goto 商品列表/添加页）。用 `H.getStore(p)` 核对、`H.switchStore(p, name)` 切换。错店时类目树不同（可能找不到「母婴用品」）；别店可能也有同商家编码的旧 SPU，核对时认准本次新建的 `vspuid`（商品 ID）。
- 编辑页没有 `#brandId` 下拉 → `H.getFormState` 已修复空值保护（旧版会报 `Cannot read properties of undefined (reading 'undefined')`）；自己写读状态也要 `document.querySelector('#brandId')?.options` 防护。
- 主页面 `evaluate` 读不到 iframe 内容 → CDP `Page.createIsolatedWorld` + `Runtime.evaluate(contextId)`（`H.frameCtxId/ev/evj`）。
- CSS 数字 id 非法（`#1651`）→ `[id="1651"]`；带 `[]` 的 id → `getElementById`（`H.setSkuField`）或转义 `bc\\-\\[...\\]`。
- `text=母婴用品` 可直接点 iframe 内列表项；匹配多个会报错，用引号精确匹配 `text="白色"`。
- 多颜色：每点完 `#panel-body-color button[id=...]` 面板即收起 → 再点 `#input_color` 才能选下一个；否则 `zero-sized bounding box`。
- 规格选项按类目不同（水杯只有 9246，书包有 S/M/L/均码）→ 先读 `#panel-body-size button`。
- 图片上传成功后**破图**、保存弹「方图尺寸不符合规格」→ §7 逐张重传 + `naturalWidth>0` 校验 + 点 `.remove-pic` 后重试。
- 款图及各色图的列表图 = 该面板展示首图；改已保存商品见 §三.9。
- 列表图裁剪抽屉是 `.el-drawer__container.el-drawer__open button.el-button--primary`，不是 `.ui-dialog`。
- 保存成功后去添加页停在 `/product/jump/save` → 先过一下列表页再进 add（`H.openAddPage`）。
- 淘宝图 URL：`_.webp` 为转换后缀，`_q50.jpg` 是压缩版；详情切片先尝试原图，优先保留全部有内容的图片（§三.2）。
- 用户抢控制：`Control of this task space is with the user` → 等用户「交还给 Agent」，`takeOverTaskSpace(name)` 后继续。
- 先看表格产品图再核对外链，**无外链/缺图/不符时用表内图去淘宝图搜自己找同款（§三.15）**；商家编码 `仓-` 与供应商编码如 `点滴-` 均原样填写。
- 图搜入口（2026-12-20 修订）：点「搜同款」图标 `.image-search-icon-outerMode` 开面板 → 真实点击 `#image-search-upload-button` 走文件选择器上传**真实存在的 .jpg** → **等预览出现且按钮文本变「搜索」**再点提交 → 结果多在新标签（`localImgKey=…`）。PNG/路径写错会「上传不上去」；候选须目视核对同型号，别直接收。
- 类目不同属性全变：先 `ev` 读 `checkBoxAttributeId` options、`select[name=desc-select]` 值与 `input[name=desc-text]` placeholder，再逐项选（详见 reference 书包类目）。
- 透明底图：抽屉是 `.el-drawer.rtl.cut-out-select-drawer`（`#tab-main` + `.choose-item` + 「开始生成」+ 3 个「使用此图」）；直接用封装 `H.startTransparentGen → H.waitTransparentResult → H.zoomCandidateShot → H.useTransparentCandidate`；候选中常有空占位/带字幕/残影，要看放大图选最干净完整的；生成失败/无候选跳过**并在备注列写一笔**。
- 编辑页款图 tab `a[href="#panel-spu-main"]` 被 li 挡住 → 用 `ev` JS `.click()` 切 tab。
- 多标签并行（§12）：同 space 里一个标签只做一个商品；并发 2~3 起步（上限 5 页）；同一 SPU 不可双 tab 编辑；保存后该 tab 接下一单先 `openAddPage`；透明图生成等待期间切去操作别的 tab。
- 回填备注前确认工作簿嵌图格式，按 §三.11 保留图片和关系。
- 编辑页返工扩充图片：只清 `panel-main[-cid]` + `panel-detail[-cid]`，保留 `panel-list[-cid]`；所有面板统一用同一套同型号多色展示图/详情图。编辑页上传重试率比添加页高（实测 168 张约 20~22 次自动重试，全部成功）；保存后弹出「更新商品成功！商品id为 <id>」并跳 `/product/jump/edit`。
- WPS 正打开 xlsx 时 `os.replace` 会 `PermissionError: [WinError 5]` → 不关用户 WPS，另存新文件名（如 `优奇_已上架_完整版.xlsx`）并在汇报说明；校验只有 `xl/sharedStrings.xml` 变化，`xl/media/*`、`xl/cellimages.xml`、`xl/drawings/*` 逐字节不变。
- **别名色必须「加一个→改别名+Tab→再加下一个」**（2026-12-18）：先连加 3 个「其他颜色」再统一改别名，第 3 个加不上；别名按用户要求带品类（「紫色毛巾」）。alias 用真实 `p.fill`+`p.press('Tab')`，别用 JS 直接赋 value（不触发 blur 保存）。
- **毛巾类颜色面板遮挡规格**：填完颜色真实点 `input#title` 收起面板再点规格；不要 toggle `input_color`（会把规格面板一起关掉，SKU 行生成 `rows=[]`）。
- **下拉选「其他」不填自定义值** → 保存报「其他必须填写自定义值」；在 `.form-group` 内找 `input[placeholder*=自定义]` 填实际值（如材质珊瑚绒）。
- **保存报「商品属性必填缺失」但看不出缺哪项** = 复选漏勾（属性区加载慢），保存前补勾所有 checks（见 §三.5）。
- **透明图中间候选常空白**：默认选最后一个候选；应用后必查 `panelImageState` 的 `naturalWidth>0`，破图删掉重生成换候选（见 §三.10）。
- **列表核对读不到内容**：列表在 iframe `product/toQueryProductList`，用 `frameCtxId(p,"product/toQueryProductList")`，顶层 evaluate 读不到；先关浮层弹窗按钮。
- **自动补传**：单张图重试 7 次仍可能缺，清空该面板重传（`worker-one-shot.mjs` 的 doUpload 已封装最多 3 轮）。
- **保存超时误报**：编辑页保存响应超时不代表失败，先查弹窗是否含「成功！商品id」再决定，别重复保存。
- **2026-12-20 优奇实战补充**：①**核算/查询只用 `prodSpuIdSet`（SPU）**，款号会搜出旧商品；刚建 SPU 有索引延迟，可用 `productName` 回退；②**删除商品=移入回收站**：列表页勾选行 → 点「删除商品」→ `p.click` 返回 receipt.dialog「确定将选中商品放入回收站吗？」→ `p.acceptDialog()`，等几秒刷新；③**规格选 9246 均码**（别取第一个按钮 S）；④**图搜上传必须是存在且非 PNG 的 .jpg**（PNG/路径写错会「上传不上去」），流程是：点 `.image-search-icon-outerMode` 开面板 → `waitForFileChooser`+点 `#image-search-upload-button` → `chooser.setFiles(jpg)` → 等预览出现且按钮文案变「搜索」→ 再点 `#image-search-upload-button`（可能新开标签）；⑤新增行前 `dismissDialog()` 防止遗留弹窗让 fill 超时；⑥用户中途接管/切店会让类目树变成别店（无「母婴用品」）→ 每次 `H.getStore` 核对并 `switchStore` 回目标店。
- **淘宝弹登录/验证风控（2026-12-21）**：并发开 3 个标签同时打开淘宝/天猫商品页易触发 `login.taobao.com` 跳转；改用**单标签串行（`pool: 1`）+ 每款间隔 3–5s（`itemDelayMs: 4000`）**，复用同一已登录标签，遇到验证/登录页立即停手让用户处理。
- 完整的一键流程与所有修复见 `scripts/worker-one-shot.mjs`（§三.14），商品多/类目复杂时优先用它。

## 五、资源

- `references/vip-field-map.md` — 页面结构、水杯/书包/休闲玩具/儿童手表/手办模型类目字段与属性选项 ID、颜色选项、图片控件、上传校验、透明底图 DOM、列表 SPU 查询与回收站删除、空行分组与 SPU 对照、淘宝以图搜图实测流程、备注列写法速查。
- `references/CHANGELOG.md` — 技能变更记录（每次按经验改了什么）。
- `scripts/vip-helpers.mjs` — 全部 helper（用绝对 `file://` URL 导入）：iframe 上下文、CDP evaluate、弹窗/轮询、JPEG 尺寸、1:1 方图、图片下载、淘宝媒体采集、逐张上传+破图重传（`uploadPanelImages`）、面板校验（`panelImageState`/`verifyPanels`/`removeBrokenImages`/`removeAllImages`/`removeLastImage`/`showImagePanel`）、`openAddPage`/`pickCategory`/`setSkuField`/`saveProduct`/`newAddWorker`、**多店铺**（`getStore`/`switchStore`）、**透明底图**（`startTransparentGen`/`waitTransparentResult`/`zoomCandidateShot`/`useTransparentCandidate`）、**淘宝图搜采图**（`taobaoImageSearch`/`collectTaobaoSearchCandidates`/`closeTaobaoOverlay`/`saveTaobaoMedia`）、**列表/删除/规格**（`LIST_FRAME`/`queryListRows`/`deleteProductsBySpu`/`getSkuSizes`）。
- `scripts/vip-image-prep.py` — 上传前图片预处理（格式/1:1方图/详情图宽度·切分/体积压缩），见 §13。
- `scripts/worker-one-shot.mjs` — **【推荐首选】一键上架单款**（fill→上传自动补传→透明图破图重试→保存前补勾，内置全部踩坑修复），参数化配置、支持别名色/标准色两种模式，见 §三.14。
- `scripts/worker-image-hunt.mjs` — **无外链自动图搜采图**（search 图搜候选 → 人工核对选 chosen → collect 采集下载），配合 `taobaoImageSearch`/`collectTaobaoSearchCandidates`/`saveTaobaoMedia`，见 §三.15。注意 `SEARCH_PAGE` 别用列表页占位（默认 p2 是唯品会列表页，实际跑时改成独立的淘宝标签，如 p7）。
- `scripts/table-to-config.py` — **表格 → 配置生成器**（纯 Python + openpyxl/Pillow）：xlsx 嵌图导出 / 空行分组 / 建图片目录 + 预处理 / 生成 relist-cfg 骨架（套类目模板 + `_todo`）/ image-hunt-cfg / 幂等合并保留已填值，见 §三.16。
- `references/category-templates/*.json` — **类目属性模板**（`bag` / `toy-leisure` / `watch-kids` / `figure` / `handwarmer` / `plasticcup`）：固定属性 + 按款 `need` 提示；新类目用 `probe-attrs.mjs` 探测后照样新增。
- `scripts/probe-attrs.mjs` — 新类目属性探测（读 `work/probe-cats.json`，输出 `work/attr-probe-<key>.json` + 截图）。
- `scripts/validate-cfg.mjs` — **relist-cfg.json 预检**（纯 Node，无需浏览器）：字段/title/价格/图片文件与上限/手表售后/自定义值 id/run 名单/并行度 + **`TODO` 未填检测**；`node validate-cfg.mjs "<工作目录>"`。
- `scripts/worker-fill.mjs` / `worker-upload.mjs` / `worker-save.mjs` — 三段式 worker 模板（**已不推荐，保留备查**；并行请用 worker-one-shot.mjs + relist-pool.json）。
