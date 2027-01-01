---
name: vipshop-mp-listing
description: 唯品会商家后台（store.vip.com / pos-mp-admin.vip.com）新增商品。读取上架表和嵌入产品图，核对外链实际商品和 SKU，缺图时用淘宝/1688 以图搜图（两平台交替混合防风控），处理并上传同型号的展示图与整套详情图。展示首图和列表图对应表格实物，其余展示图与详情图可用同型号不同颜色。填写类目、品牌、属性、商家 SKU、价格与库存，校验图片，生成透明底图，保存草稿并回填备注。适用于唯品会上架、新增商品、上架表、款图、色图、透明底图、唯品价、商家SKU 或 pos-mp/product/add。
metadata:
  agent_created: "true"
---

# 唯品会商家后台 新增商品（上架）

> **边界**：只按上架表**新增**，不改店里已有商品。列表页仅用「查询」核对新商品。以**保存草稿成功**为终点，**不点「提交审核」**。

## 一、核心硬规则

1. **款内严格按序、款间允许分片并行（适用边界）**：单个 worker 内部 SKU 严格按「颜色外层 × 尺码内层」顺序填写、单个页面内表单与保存严格串行；**不同 worker / 不同链接之间允许多子代理分片并行**（见第 2 条）。只有当多个 worker 共享同一个 TaskSpace 或同一个 `page` 标签时，才必须走串行锁按 `P01→P02→…` 顺序执行，严禁乱序抢同一标签。
2. **尽可能派多个子代理并行处理**：运行环境支持子代理且任务可拆时，默认主动并行。2 个可独立处理的工作单元优先用 2 个子代理，3 个及以上优先从 2～3 个子代理起步。主线程统一发布分工、目标店铺和批次计划，集中复查和汇总结果。
   - **按独立工作分片**：按商品或图片目录并行做资料核对、图片处理和预检。即使只有一款，也可并行安排表格核对和独立图片处理。存在依赖的步骤先完成前置工作，同一商品的表单填写、上传和保存由同一个子代理负责。
   - **上架分片共享队列**：多个商品上架时，优先用 `split-listing-stages.py` 生成独立配置和共享 `stageCoordDir`，让上传和抠图错开。每个子代理用独立 TaskSpace、页面和 `workDir`，统一目标店铺。遇到共享页面、店铺冲突或运行环境未提供子代理时，按实际可用能力安排。
   - **≥3 款**时**严禁主线程单干**，必须主动拆出多个并行子代理：
     - **图片下载/预处理/搜图阶段**：按每 2–3 款拆 2–3 个子代理并行（各自独占 `vip-hunt-pXX-MMDD` TaskSpace 或互不重叠的 `product-images/<ID>/` 目录）。
     - **上架保存阶段**：2 款及以上且可独立操作时用 `build-jst-multisize-cfg.py --split N`、`build-color-galleries.py --split N` 或拆分 `all-workers.json` 生成独立 `cfg-a/b/c.json`（各自独立的 `workDir` 和 `space`），**派多个上架子代理各自独占独立 TaskSpace（如 `vip-yyf-a` / `vip-yyf-b`）并行填表、传图、生成透明底图并保存草稿**；不再只开 1 个主线程串行跑完。
     - **单款内** `work/ready-PXX.json` 的 `skus[]` 统一字段：`code`、`color`、`size`、`vps`、`inv`。
   - **多子代理并行铁律（2026-12-28 实测）**：
     1. 每个子代理**独占 TaskSpace**（不可共用 `space`）且**独占 `workDir`**（否则 `multisize-results.json` 互相覆盖）；`imgRoot` 图片目录可只读共享。
     2. 所有并行 worker 的 **`store` 必须统一**（`ensureStore` 切店会影响同会话所有标签）；绝不触碰浏览器里其他任务的空间或标签。
     3. 子代理 Bash 前台超时上限 10 分钟，长任务必须 `run_in_background: true` 配合 `TaskOutput(block=true, timeout=600000)` 循环等待，**不得 kill**。
     4. 款号 `osn` 带批次号（如 `玉元坊-全棉新批1`）以便核对和 `verify-spu.mjs` 精确查询。
     5. **主线程独立复查必做（2026-12-31 实测）**：子代理回报张数全绿仍可能存在跨色串图（如续跑后 `same_list=True`，后 2 色残留第 1 色图）。复查必须做两项硬校验：**① 跨色 URL 查重**（各色展示图/列表图/透明底图均不与第 1 色重复）；**② 拼图目视检查**全部透明底图（有图≠抠干净）和每色首/中/尾图。全部通过后才 `task.finish({keep:[]})` 关闭自己的空间；跨轮核对与交付汇总由主线程统一执行。
     6. **并行提速与避雷（2026-12-31 实测）**：
        - **WeTab 等新标签页插件兼容**：`task.page("p1")` 会被 CDP 扩展安全限制拦截；启动任务空间后先用 `task.newPage()` 开空白页再打开商家后台。
        - **单张破图快修**：5 路并行共享 `stageCoordDir` 队列仍偶发「透明图任务过多」或 CDN 瞬时 `naturalWidth=0`；**严禁清空整个面板**，只删破图那 1 张后用 `setInputFiles('loc=css:input#uploadMainImage__<cid>', [file])` 直接补传。
        - **弹窗叠加防误判**：保存前先清掉残留弹窗；保存超时或报错弹窗叠加时，先查全部可见弹窗和 URL 是否已跳转 `/product/jump/`，**严禁盲目重复点保存**。
3. **店铺守卫**：先核对/切换目标店铺（如 `优奇玩具专营店` / `糖墩墩家居专营店` / `艾莱佳家居特卖旗舰店`）再开添加页；每个 worker 开表前和保存前均核对 `H.getStore(p)`。切店会影响同会话所有标签。
4. **详情图门禁**：`detailCount=0` 不得直接上架；先排查是否淘宝「访问异常」风控（`abnormal:true`），冷却降速重试；确认确实无图才备注 `【无详情图】` 并写原因。
5. **图片上传只修单张**：批量/逐张上传后用条件轮询等加载完成；失败**只删并重传失败那张**，再 `reorderImageTo` 拖回原位，**严禁清空整个面板**。
6. **上传报错弹窗快速检测**：每次轮询同步检查可见弹窗（如「`预览图无法加载(可能格式不对)，上传失败`」），出现即记录文案、点「确定」关闭、将该图重存为标准 RGB JPEG 后只重试该张，**严禁傻等到超时卡死**。
7. **透明底图必传**：款图和每个 SKU 色都必须生成并通过 `naturalWidth > 0` 校验后才允许保存；**偶发某个颜色透明底图失败（如 `no-generate-btn`）时，严禁重开页面**，须保留当前已填好的表单页，只针对失败的单个 `cid` 单独重试生成透明底图（`startTransparentGen` → `waitTransparentResult` → `useTransparentCandidate`）或按 `work/trans-<name>.json` 局部重试，**不得用 `skipTrans` 绕过**。
8. **图片体积与尺寸（以唯品会后台实测规则为准，2026-12-31 截图确认）**：商品展示图 `800px ≤ 宽/高 ≤ 2500px`、宽高比 `1:1`、**单张上限 5MB**（预处理控制在 `≤4.95MB`，支持 `jpg/jpeg/png`，最多 `12` 张）；商品详情图宽度 `≥640px`、高度 `≤ 宽度×3`、**单张上限 3MB**（预处理控制在 `≤2.95MB`，仅支持 `jpg/jpeg`，最多 `50` 张）。
9. **交付物必须 3 份独立文件**（禁止合并成多 Sheet 汇总表）：
   - **上架回填表**（`<原表名>_已上架.xlsx`）：只含原表数据 + `SPU/保存ID` + `备注` 单 Sheet。
   - **商家编码成本表**（`<原表名>_商家编码成本.xlsx`，原表有「成本」列必出）：Sheet1 严格两列 `商家编码 | 成本`，Sheet2 `成本明细参考`。
   - **ERP 货品导入表**（`.xls` 旺店通 60 列模板）：当前目录缺模板时先搜近期上架目录（如 `艾莱佳拖鞋上架` / `家纺上架`）；复制后**先清空第 2 行起全部旧数据行**再写入本次编码；剔除 `仓-` 开头；仅填 `商家编码`/`货品编号`/`货品名称`/`规格名称`（均为商家编码，文本格式）、`品牌`、`零售价=0`，其余留空；用 `win32com.client.Dispatch('Ket.Application')` 写入并用 `xlrd` 回读校验总行数 = `1 + 本次唯一编码数`。

## 二、字段映射与类目避雷

- **按表头匹配列**（不写死列字母）；空行隔开的连续有效行 = 一个 SPU。同一块内出现不同厂家/价格/款号必须拆分；残行按空行处理并在备注写明。
- **常用品牌 `select[name=brandId]`**：`HELLO KITTY`(10001015) / `迪士尼DISNEY`(10000363) / `蜡笔小新LARBEE`(10030762) / `艾莱佳`（以下拉为准）。
- **厂家/地址/执行标准**：先查工厂信息库 `py -3 "<skill>/scripts/lookup-factory.py" <简称> --json`（69 家已收录，自动带出全称/地址/执行标准/许可证号）；未命中或标 `warn/incomplete` 必须问用户，禁止编造。
- **标题规范**：① **22–30 字符**（禁止写太短如 10–14 字丢搜索词，按 `核心品类 + 季节 + 人群/性别 + 材质/卖点 + 场景 + 年龄段` 组满）；② 不含颜色词；③ 不含品牌名与 IP/角色词（如三丽鸥/凯蒂猫/迪士尼/库洛米等）；④ 不含供货/批发词（`批发/跨境/外贸/一件代发/控价`）；⑤ 收口在完整词尾（禁止硬截断成 `...中大童毛`）；⑥ 与类目属性一致，不含极限词与功效敏感词（如抗菌/防螨/护颈/助眠）；⑦ **无检验资料严禁出现「防滑」「速干」**。拆多链接时标题须差异化。
- **SKU 与价格**：商家编码 `#bc-[..]` 原样填（含中文前缀），**长度尽量控制在 ≤40 字符**（避免下游打单/ERP 系统无法识别；家纺套件类过长编码可去掉末尾重复尺寸如 `200*230床单230*245`、`150*200床单160*230`，保留款色与核心规格并保证全部 SKU 唯一无重名）；款号 `#vendorOsn` 默认去中文前缀/横杠/括号（家纺按用户规则允许中文+横杠）；唯品价 `#vps-[..]` 原值；市场价 `#mps-[..]` = 唯品价 × 2；现货数 `#inv-[..]` 默认 `100`；外网链接 `#ou1-/ou2-[..]` 留空。
- **标准色参考与颜色/尺码文案优化规范**：库洛米→紫 `1654`、美乐蒂→粉 `45754`、玉桂狗/大耳狗→蓝 `1656`、帕恰狗→绿 `1652`；重复色/长别名用「其他颜色 `3119`」+ `.input-alias`（**禁止含空格**）。优化颜色文案时推荐采用卖点写法 **`色名●角色【卖点】`**（或 `款式●角色【卖点】`，如 `奶油白●凯蒂猫【大容量】`、`梦幻紫●库洛米【护脊】`、`甜美粉●美乐蒂【轻便】`），**卖点词可自由发挥，不必千篇一律写【新款】**，**字数尽量精简（建议 ≤12 字）**，且避免直接用与系统标准色名重名的词（如 `粉红色`）。优化尺码文案时结合核心参数与简短卖点（无空格，**字数不要太长，建议 ≤15 字**，避免前端折行臃肿），例如书包可写 **`29×17×45cm【大容量】`**，水杯可写 **`600ml【双饮便携】`**，简洁吸睛又一目了然。
- **重上/复刻原商品属性一次配全**：从原商品编辑页读取时，除复选属性和自定义文本外，**必须一并提取所有 `select[name="desc-select"]` 下拉属性值**并映射进 `cfg.json` 的 `attr`，避免保存时弹出「`【商品属性】必填属性缺失，请补充`」。若用 `worker-multisize.mjs` 复刻上架，推荐设 **`save: false`** 先一次性跑完填表、传图与透明底图，再在当前表单页补选全部 `desc-select` 下拉属性后保存草稿，零弹窗中断更稳。
- **类目关键点**（模板在 `references/category-templates/*.json`）：
  - **收纳包袋 `storage-bag`（糖墩墩 `日用家居 > 居家收纳2 > 收纳包袋`，`categoryId=390828`）**：糖墩墩无「儿童书包」类目，书包可暂挂此类目；**市场价上限 `400.0`**（如唯品价 `219.9` 时勿按 ×2 填 `439.8`，改填 `399.0`）；品牌下拉仅 `HELLO KITTY`(10001015) / `迪士尼DISNEY`(10000363)（须填完整文本，勿简写 `迪士尼`）；必填：`974`材质、`595`功能、`2532`类型、`44`风格、`47`适用场景、`73`季节、`生产/经销/进口厂家`、`厂家地址`、`执行标准-旧`、`3119`防伪=否。
  - **家居拖鞋 `home-slipper`**：标题和功能属性勿勾「防滑 13534」；**每色详情图必填**（先传款图整套 → 各色 `useSpuImages(..., {expectDetail:true})` → 只替换各色首图和列表图）；长尺码用最接近标准码 + `.input-alias`；部分颜色缺码（非全笛卡尔积）时缺码格留 `inv=0` 占位，编码只填真实 SKU。
  - **塑料杯 `plasticcup`**：食品接触层选「塑料」(`85090`) 触发「工业产品生产许可证编号」必填；规格为容量区间（无 `9246` 均码），须显式写 `size`（`401-500ml=12181`、`501-600ml=12182`、`601-1000ml=50320`、`201-300ml=12179`）。
  - **儿童手表 `watch-kids`**：售后维修模板 `afterSaleSelectTmpl` 选 `13277`（手表）。
  - **婴童床品/家纺 `infant-bedding`**：厂家=`青岛嘉乐兴贸易有限公司`、地址=`青岛香港中路100号中商大厦1009室`、执行标准-旧=`GB/T22796-2021`；冬(`73=454`)+保暖(`20118`)+卡通(`20193`)+男女通用+填充物无(`9623`)；面料按图包材质识别（牛奶绒或全棉，`11903` 其他+自定义值）；套件分类 `980=19570` + 主分类 `四件套`；每链接最多 6 色；尺码别名与编码尺码段去掉「（含标）」「【适合…】」等备注但保留【床单款】等款式词；尺码按钮 `0.9m=11803 / 1.2m=11805 / 1.5m=11807 / 1.8m=11808 / 其他=9246`；商家编码开跑前一次定死，推荐格式 **`<厂家名>-<类型>-<精简颜色>-<尺码>`**（如 `玉元坊-40支全棉-蝴蝶结美乐蒂-1.2m床单款三件套`，去掉 `-基础` 等冗余后缀，总长 ≤40 字符、无空格、全局唯一；避免二次返工）。

## 三、标准工作流

### 批次计划、图片清单与计时

- 上架前先执行 `py -3 "<skill>/scripts/plan-listing-batch.py" plan "<上架表.xlsx>" --store "<目标店铺>" --supplier "<找家纺zhaojiafang.json>" --timing-dir "<本批计时目录>" --out "<本批计划.json>"`。多个供应商链接可重复传 `--supplier`。计划列出原表行、售价列、商品分组、SKU、匹配的花型/规格、供货状态和异常。两列同名售价有冲突时报告具体行和列，计划退出码为 2。核对 `ok` 和 `issues` 后继续按下文生成可运行配置和类目属性。
- 为图片工具传 `--cache-dir "<跨批图片缓存目录>"`，并在分片配置和复查配置用同一 `cacheDir` 路径。找家纺复用官方 ZIP 和已验证的提取图，`vip-image-prep.py` 按原图内容和处理参数复用预处理结果。图片内容核对按平台缓存验证信息复用缩略图，平台未确认资源未变时重新读取。同一轮可复用重复的内容比较。
- 多色多码 worker 在预检写入 `image-plan-PXX.json`，列明款图及各花型面板的有序素材。按此清单上传，绑定后台颜色 ID 后写入保存结果，继续供保存后复查使用。运行 `precheckOnly:true` 可离线生成并校验清单。
- 多色多码先用 `py -3 "<skill>/scripts/split-listing-stages.py" "<cfg.json>" --split 2 --out "<本批新的分片目录>"`。`--split` 支持 2 或 3，输出 `shards.json`、独立工作配置及共享 `stageCoordDir`。启动各 worker 前统一选择店铺并确认每个独立 TaskSpace/页面已就绪。上传和透明底图是两个独立队列，同阶段一次处理一组，跨阶段允许重叠。记录各队列等待和整批耗时，方便比较 2 路和 3 路。正常结束或抛错时自动释放当前阶段，若进程被强制终止，先确认原进程已结束，再用新的协调目录运行恢复分片。
- 款图详情与色图详情按**图片内容及顺序**判定是否一致，相同才使用「使用款图图片」。等到预期图数与预览稳定后检查复制来源，复制出现不确定状态时保留面板，供局部复查。不同花型详情仍按原有素材单独上传。
- 图片批传和保存采用状态轮询。透明底图等待展示图可见、按钮可用、候选可使用和落图稳定。保存后复查按查询表格的更新继续，库存同步中的商品稍后重查，已经匹配的商品不重复查库存。一个批次进程内只复用相同素材、相同平台图片且已通过的上传比对，保存后新开页仍执行独立复查。
- 同一批的图片下载、预处理、规划、分片 worker 和复查都指向同一个计时目录。Python 工具传 `--timing-dir`，分片和复查配置设 `timingDir`。用 `py -3 "<skill>/scripts/plan-listing-batch.py" timing "<本批计时目录>" --out "<耗时报告.json>"` 汇总。整批耗时取首段开始到末段结束，工作时段和每阶段时段均合并并行重叠。各阶段可彼此重叠，直接读取报告的整批耗时。

### 1. 读表与建配置
```powershell
py -3 "<skill>/scripts/table-to-config.py" "<上架表.xlsx>" --out "<工作目录>" --store "<目标店铺>" --validate
```
导出嵌图与 `work/table-sheet.jpg` 缩略图拼图（开工前必看，防误合并/异款混放/缺图），套用类目模板与工厂信息库，生成 `relist-cfg.json`、`image-hunt-cfg.json`、`relist-store.json` 及 `work/table-to-config-report.md`。

### 2. 图片采集（按优先级）
1. **缓存复用**：查 `~/.vipshop-listing-cache/hunt/<款号>/`，命中则跑 `hunt-cache-to-tb.py "<BASE>"` 零浏览器搬运。
1a. **跨店从已有店铺取图与资料（如优奇 → 糖墩墩）**：**先在来源店铺一次性采完并下载到本地，再切到目标店铺上架**（切店会影响同会话全部标签）。列表页 `#vendorBarcodeSet` 分批查出 SPU → 页面内只读 `POST /product/detail`（`prodSpuId=<SPU>`）批量拉取 HTML 解析标题、厂家/地址/执行标准（顺手聚类检查错别字）、SKU 对应 `cid`、展示/列表/详情图 URL → 多线程并发下载至非系统盘（如 `I:`）并校验尺寸与体积。
2. **聚水潭外链（`*.scm121.com/channel/goodsDetailNew/...`）**：直接跑 `scripts/fetch-jst-batch.mjs` 一次性提取 `osn`、`title`、`colorImgs`、`mainImgs`、`detailImgs` 与完整 `skus`（输出 `jst.json` + `jst-skus.json`），随后按 2–3 款/组**派多个子代理并行下载并跑 `vip-image-prep.py`**；配置用 `scripts/build-jst-multisize-cfg.py --split N` 生成分片 `cfg-a/b.json`，再**派多个独立 TaskSpace 子代理并行上架**。
3. **91家纺外链（`detail.91jf.com/goods/...`）**：优先「本商品图下载」（脚本 `scripts/download-91jf-images.py`）；如有全系列包才按花型拆 `detail-by-color/<颜色别名>/` 配 `colors[].detailDir`。注意剔除前部异品推荐图。
3a. **找家纺外链（`detail.zhaojiafang.com/goods/...`）**：用 `download-zhaojiafang-images.py "<链接>" --out "<工作目录>"` 先读取商品元数据。生成 `zhaojiafang.json`（花型、规格、SKU 供货状态、官方色图、候选详情和图包地址）。按表格逐一匹配规格，仅处理确认需要的花型。可给脚本添加 `--color "<花型名或ID>"`（可重复）选择性提取，已有图包传 `--zip "<图片包.zip>"`。同一 SKU 商品的官方全量包缓存在工作目录，流式写入磁盘后只解包所选花型的 `1440/<花型>/`，候选实拍需要看拼图选图，官方色图与首图仍按链接实物核对。若页面需要浏览器读取，可将 `__NEXT_DATA__.props.pageProps.goodsInfo` 存为 `{"goods":...,"detail":[...]}` 后传 `--snapshot`。候选详情须剔除异品推荐图。
3b. **家纺本地图包（找家纺/供应商 RAR 解压包，含 `主图/` `属性图/` `详情图/`）**：**每色商品展示图直接取该色 `属性图/` 前 12 张**（`主图/<颜色>.jpg` 作首图/sku 色图，`属性图/1.jpg` 常与主图重复；展示图硬上限 12 张/面板）。用一键脚本生成 SKU 色图、`main-by-color/<颜色>/`、详情图、`sizes/skus/rows` 和分片配置：
```powershell
py -3 "<skill>/scripts/build-color-galleries.py" --xlsx "<上架表.xlsx>" --pkg "<图包解压目录>" --out "<BASE>" --split 3 --store "<目标店铺>" --space-prefix "vip-yyf" --fabric "全棉" --titles-json "<差异化标题数组.json>"
```
   - 每个链接最多 6 色（`--max-colors` 默认 6，分组数与 `--split` 分片数独立，如 5 组可 `--split 3` 得 2+2+1），款号自动带序号（`--osn-prefix` 可指定批次如 `玉元坊-全棉新批`）；标题默认 21 字前缀加 A/B/C 字母后缀凑足 22 字，更推荐用 `--titles-json` 传人工打磨的 5 个差异化标题；输出图片根为 `<out>/images`（即各分片 `cfg.json` 的 `imgRoot`），`shard-N/cfg.json` 各自独立 `workDir` 和 `space`；`prepared/main` 和 `prepared/detail` 目录也会生成（即使走 `mainDir` 也必须存在）。
4. **淘宝/1688 图搜（无外链/缺图）**：
   - 首选 `scripts/worker-image-hunt-mixed.mjs`（淘宝+1688 交替混合，各平台每批最多搜 2 次，风控自动切平台）。
   - 单平台用 `scripts/worker-image-hunt-safe.mjs`（图搜上限 4 次/批、指数退避冷却 `work/hunt-risk-state.json`、`sharedGroups` 同款复用、CDP 曲线鼠标点击）。
   - 采集用 `H.downloadTaobaoImages(page, outDir)`；`abnormal:true` 属平台风控，立即停手冷却 10–20 分钟再单标签 8–12s 慢速补采；`noDetailDom:true` 才是页面结构无详情。
   - 拼图核对：`hunt-sheets.py "<BASE>"`。

### 3. 预处理与预检
- `py -3 "<skill>/scripts/vip-image-prep.py" "product-images/<PXX>"`：输出 `prepared/{main,sku,detail}/`（`main/sku` 1:1 800~2400、`detail` 宽 640~1600、单张 `≤2.95MB`）。
- `node "<skill>/scripts/validate-cfg.mjs" "<工作目录>"`：拦 TODO、标题超长/违禁词、价格异常、缺图或 `>3MB`。

### 4. 上架保存草稿
- **一色一码**：`scripts/worker-one-shot.mjs`（默认 `concurrency:1`）。
- **多色多码**：`scripts/worker-multisize.mjs`（支持 `3119` 颜色别名、重复尺码按钮、合并单元格 `td[data-cid]` 继承、空展示图/详情图面板优先批量选图（`batchImages:false` 可改用逐张上传）、颜色专属 `detailDir`）。
  - **批传核验与补救**：先读取平台图、比对内容和顺序，再补确认缺失的单张、移除破图并调整对应位置。比对不明确、遇到重复或面板仍在变化时保留现场。列表图仍走单图裁剪。图片比对依赖 Python 3 和 Pillow。
  - **每色专属展示图 `mainDir`（尽量取满 12 张，不强制顶格）**：`colors[].mainDir`（相对 `prepared/` 或绝对路径）指定该色专属展示图目录，最多取前 12 张自然排序；未填时自动探测 `prepared/main-by-color/<去空格颜色别名>/`，找不到再退回色图+通用图。**数量上按用户规则「尽量就行」**：图包有多少张就传多少张，不足 12 张只打印 `WARN-MAIN-COUNT` 提示、**不拦截保存**；仅当某色一张展示图都没有（默认 `minMainPerColor=1`，可显式调大）或显式指定的 `mainDir` 目录不存在时才报错。`precheckOnly:true` 可只跑本地预检不连浏览器。
  - **商家编码重复（`BARCODE_DUP`）与可选换前缀**：默认平台保存草稿阶段不拦截重复商家编码，但**提交审核/上架环节可能校验**。保存返回明确编码重复（`saveProduct` 返回 `code:"BARCODE_DUP"` 或弹窗含编码+重复词，非模糊超时）时，若配置了 `codeFallbackPrefix`（如 `"玉元坊B"`），worker 会**在原表单就地换码**为 `<prefixClean>-<原码去掉首段>` 并回读校验后重试一次保存（不重开页、不重传图）；未配置则如实报错，不擅自换码。
  - **最终编码落盘 `finalCodes`**：`multisize-results.json` 每个成功 worker 记录 `finalCodes`（最终实际上传编码）和 `codePrefixUsed`。`export-sku-cost.py` 与 `export-erp-goods.py` 均优先读取 `finalCodes`，`verify-spu.mjs` 也会自动合并 `finalCodes`。
- **表单关键点**：表单在跨域 iframe `pos-mp-admin.vip.com/product*`，用 `H.frameCtxId(p)` + `H.ev`；选「其他」后必填自定义值 `singleAttr_*`/`multiAttr_*`；保存前补勾复选属性；`bc.id` 解析 key 用 `bc.id.slice(3)`。

### 5. 核对与回填交付
- **核对**：`scripts/verify-spu.mjs`（`?cfg=` 参数化，无需改源码；按已知 `spu` → `osn`（`#vendorOsnSet`）→ 商家编码（`#vendorBarcodeSet`）优先级查询；自动合并 `multisize-results.json` 的 `finalCodes`；跨轮合并结果，库存短时少计自动重查最多 4 轮；输出 `<workDir>/verify-result.json` 字段含 `spu/price/stock/status/listStatus/ok`；仅显式 `backfill:true` 才调用回填，并自动把含 `finalCodes` 的合并配置写为 `work/verify-merged-cfg.json` 传给回填与成本导出）。
- **保存后图片复查**：多色多码 worker 将每个面板的有序素材清单 `imagePlan` 写入 `multisize-results.json`。多个分片时，在 `verify-cfg.json` 设置 `resultDirs` 为各分片工作目录数组。验证器按 SPU 查询并只读打开详情编辑页，复查展示图、详情图与列表图。列表图按后台图片比例中心裁剪后比对内容。异常报告含面板、花型、图序和预期素材。有素材清单的商品须通过复查才允许自动回填；历史结果没有素材清单时可继续原有列表核对。
- **回填**：`scripts/backfill-table.py`（`zipfile` 定点改 `sheet1.xml` 保护 WPS 嵌图；多个 worker 共享 `rows` 时自动用 `；` 合并多个 SPU；`--slim` 读 `work/slim-notes.json` 三段式备注；完成后若原表有成本列会自动调 `export-sku-cost.py`）。
- **成本表**：`scripts/export-sku-cost.py`（优先用 `finalCodes`；多尺码优先按 `w.rows` 与 `sizes` 位置 `i % len(sizes)` 精确匹配原表行，失败再模糊匹配；Sheet1 `商家编码|成本` 严格两列按编码去重，第 1 列设文本格式 `@`，Sheet2 为明细）。
- **ERP 导入表**：`scripts/export-erp-goods.py`（`--tpl` 默认优先用技能内置 `references/erp-wdt-template.xls`（60 列仅表头 OLE2），也支持 `--codes-from` 直接读成本表 Sheet1；写入前用 `ws.Rows("2:...").Delete()` **物理删除**旧数据行而非仅清空内容，防止 BIFF 维度虚高导致 `xlrd.nrows` 变大；写后校验 `nrows == 1 + len(final_rows)`）。
- **交付与大文件管理（2026-12-31 补充）**：大图包（数 GB ZIP/RAR）及全部解压、预处理、交付文件优先放到**非系统盘**（如 `I:` 盘），尽量不占 C 盘；**3 份独立交付表**（回填表、成本表、旺店通 60 列 ERP `.xls` 表）必须等**商家编码最终落盘复核通过后**再导出，并用 `xlrd` 校验 ERP `.xls` 总行数 = `1 + 唯一编码数`。
- **清理图包（2026-12-31 用户明确要求）**：全部新 SPU 独立复查通过且 3 份交付表格导出校验完毕后，**记得删除本次下载的原始图包（`.zip`/`.rar`）以及解压/预处理产生的临时图片目录**（如 `raw-*`、`images`、`detail-web`、`yituo-*`、`trans-png`、`cache`、`parallel-*`、`shard-*` 等），**仅保留最终交付表格**（及少量轻量回溯 JSON 如需）。切勿在保存和复查完成前提前删图，也勿误删交付表格或其他历史批次文件。
- **删旧草稿（须二次复查）**：`H.deleteProductsBySpu(p, [spu])`。批量删除后平台偶发异步残留（实测 1 次删 5 条后第 1 次复查仍剩 1 条），**必须新开标签页确认 `SPU数量: 0` 后才可重上**。

### 6. 已保存商品/草稿返工（只改图 或 按指定 SPU 修改商家编码）
- **适用场景**：① 草稿已保存成功，但用户发现展示图太少/图色不符、详情图错漏等，需要原地改图而**不能删了重上**（避免改 SPU、改编码或丢草稿状态）；② 用户**明确指定 SPU 列表**要求优化已有商品的商家编码（`vendorBarcode`，如超 40 字符导致下游系统无法识别）。
- **脚本**：`scripts/worker-edit-images.mjs`（`?cfg=` 参数化）：
  1. 列表页按 `#prodSpuIdSet` 精确查 SPU → JS 点击 `a[onclick*="/product/edit"]` → 等待**新开独立标签页** `/product/edit`（编辑页根 frame 就是表单，不是内嵌 iframe；通过对比 `task.tabs()` 新 label 获取 `ep`）。
  2. 按 `colors[].alias` 匹配页面颜色 `data-cid`，默认只替换款图 `panel-main`（取 `mainFiles` 或第 1 色 `mainFiles`）和各颜色 `panel-main-<cid>`；`replaceDetail:true` 时才改详情图面板；**绝不碰列表图 `panel-list` 和透明底图 `panel-bottom`**。
  3. **保存前图片加载门禁（2026-12-30 实测）**：保存前必须等 `[id^="panel-main"] img, [id^="panel-list"] img, [id^="panel-bottom"] img, [id^="panel-detail"] img` **全部**满足 `complete && naturalWidth > 0`，否则 `getSquareImages()`/`getProductImages()` 会上报 `"0x0"` 触发误报「**方图尺寸不符合规格**」；另校验未改详情图张数不变且无破图、透明底图 `n>=1` 无破图、SKU 编码/价格/市场价/库存与载入时完全一致。
  4. 保存识别「**更新商品成功**」/「商品id为」弹窗或 URL 含 `/product/jump/`（`saveProduct` 同样已兼容「更新商品成功」）；只对「商品资料不全/处理失败」等 20 秒重试一次，**严禁重复盲点保存**。
  5. 每组写 `<workDir>/edit-result-<name>.json` 并在 `finally` 关闭编辑标签页。多组返工可派多个子代理（各自独占 `space` + `workDir`，用 `names` 分片），全部完成后主线程独立重开至少 1 组（优先用户截图那组）核验面板 `n` 与 `naturalWidth` 并截图确认。
- **批量修改已有 SPU 商家编码（2026-12-30 实测）**：
  1. **只读批量拉取与复核**：在 `pos-mp-admin.vip.com` 页面上下文用 `POST /product/detail`（`application/x-www-form-urlencoded`，参数名 `prodSpuId=<SPU>`）批量获取 HTML 解析全部 SKU（颜色/商品SKU编码/商家SKU/尺码/价格），免开多标签、零副作用。
  2. **规则校验**：先筛选超限项（如 `>40` 字符；未超限保持原样），生成优化前后对照计划并校验 **全部 SKU 唯一无重名**（家纺套件长编码可去掉末尾重复尺寸如 `200*230床单230*245` / `150*200床单160*230`）。
  3. **打开编辑页防拦截**：非用户手势下直接调列表页 `formToPost('/product/edit', spu)`（`target="_blank"`）易被 Chrome 拦截弹窗导致超时；改用 `target="_self"` 在当前页提交表单或 `page.click` 点真实「编辑」按钮。
  4. **修改与防局部落盘（2026-12-31 并行实测）**：改商家编码优先开多个独立 TaskSpace **原地并行改**（5 路并行实测单链 20–45 秒/60 SKU，远快于删重建）。保存前先等全部面板图片加载完毕（`complete && naturalWidth > 0`，防误报「方图尺寸不符合规格」），修改 `input[name="vendorBarcode"]`（派发 `input`/`change`/`blur`）后，**优先用真实点击 `page.click('loc=css:button#saveProduct')`**（比纯 JS `btn.click()` 更稳，JS 点击偶发超时未落盘）。**保存后必须立即用只读 `POST /product/detail` 校验全部编码是否已真正落盘**；若报错或超时，不能假设已回滚或已失败，须按服务端实际结果继续处理。
  5. **审核状态变化提醒**：原本「审核通过」的商品点「保存」后会变为「**待提交**」。默认**不自动点「提交审核」**（避免审核中锁定，便于用户先核对优化明细表），并在汇报中提示用户可在商品列表筛选后全选点「批量提交资料审核」；同时导出独立的优化明细 `.xlsx`（含汇总、已优化明细、全部 SKU 核对表）。

## 四、高频踩坑速查

| 现象 | 原因与处理 |
| --- | --- |
| `p1.goto` 报 `Not allowed` | 必须 `task.newPage()` 新建页 |
| `Control of this task space is with the user` | 停下请用户点「交还给 Agent」，确认后接管 |
| `add page iframe not ready` | 查 ownership，关多余标签只留 `p2`，重开列表页并退回串行 |
| 保存报「商品资料不全 / vSkuId=...」 | 后台异步未同步；**保留当前页不重开**，关弹窗等 15–20s 再点保存 |
| `saveProduct` 超时 | 先 `H.visibleDialogs(p)` 查「新增/更新商品成功」或 URL `/product/jump/`，勿重复点保存 |
| 编辑页点保存提示「更新商品成功」但脚本判失败 | 编辑页弹窗文案是「更新商品成功！」不是「新增商品成功！」；`saveProduct` 已兼容，`worker-edit-images.mjs` 亦识别 URL `/product/jump/` |
| 每色商品展示图只有 3 张或图色不符 | 旧逻辑 `sku图 + prepared/main 通用图` 导致；优先用 `colors[].mainDir` / `prepared/main-by-color/` 放该色属性图（尽量取满 12 张，不够就有多少传多少，不强制拦截张数）；已存草稿用 `worker-edit-images.mjs` 返工 |
| 商家编码重复被弹窗拦截 | 草稿阶段一般不查，提审/上架才查；仅在明确编码重复时返回 `BARCODE_DUP`，可选配 `codeFallbackPrefix` 就地换前缀重试一次，并用 `finalCodes` 导出成本/ERP 表 |
| 并行子代理互相覆盖结果或串店 | 必须每子代理独占 `space` 和 `workDir`，统一 `store`；主线程复查后再 `task.finish` |
| 透明底图显示破图 / 库存少计 | 刚生成 CDN 未同步或列表缓存；隔几分钟进编辑页复查，保存一次即刷新 |
| 编辑页保存报「方图尺寸不符合规格」且重开后部分字段已变 | 页面多张图未加载完就点保存，`getSquareImages()`/`getProductImages()` 上报 `"0x0"`；**且后端会局部落盘前面颜色的改动**。须先等所有面板 `img` 满足 `complete && naturalWidth > 0` 再保存；报错后必须重查 `POST /product/detail` 核实服务端实际状态 |
| `formToPost('/product/edit', spu)` 无新标签/弹窗超时 | 非用户手势的 `target="_blank"` 表单提交易被浏览器拦截；改为 `target="_self"` 当前页提交，或用 `page.click` 点真实「编辑」按钮 |
| 商家编码超 40 字符导致下游系统无法识别 | 上架前控制 `code` ≤40 字符（`validate-cfg.mjs` 会告警提示）；家纺长编码可去掉末尾重复尺寸如 `200*230床单230*245` / `150*200床单160*230` 并校验无重名；已审核通过商品编辑保存后状态变「待提交」，勿擅自点提交审核 |
| 编辑页保存后列表仍显旧值 | SPA 缓存未刷新；开新标签页或 `reload()` 再查 |
| `preview` 误进预览页 | 必须选 `a[onclick*="/product/edit"]` |
| `button[id="10983"] matched 0 elements` | 小码按钮在后台不存在；改用已验证的 `10986`–`9340` 并保留完整尺码别名 |
| `别名不能与标准名称相同，请优先选择标准名` | 2 字标准色名撞系统名；别名加「款」或卖点标签（如 `咖色`→`咖色款`） |
| 编辑页改颜色/尺码别名后 SKU 数翻倍 | 唯品会编辑页修改 `input.input-alias` 保存后会将新别名**追加**而非覆盖，旧别名与 `均码` 仍残留；**严禁原地改别名**，直接删掉草稿全新重上 |
| 保存报错弹窗（如市场价超限）后出现重复 SPU | 报错时后端仍可能残留 `0元/0库存` 废草稿；补跑成功后按 `vendorOsnSet` 查重，删除废草稿后二次复查确保无异步残留 |
| `品牌选择失败` / `市场价不满足范围限制[0.0,400.0]` | 品牌下拉须用完整文本（如 `迪士尼DISNEY`）；糖墩墩 `收纳包袋` 市场价上限 `400.0`（超过改 `399.0`） |
| `SKU行数不符` | 后台表格为全笛卡尔积；缺码格补 `inv=0` 占位，编码只填真实 SKU |
| `zipfile.is_zipfile()` 误判 `.xls` | 看前 8 字节是否为 `d0cf11e0a1b11ae1` 或用 `xlrd` 实测 |
| COM 写 `.xls` 误关用户 WPS | `tasklist` 用 `gbk` 解码；若启动前 `et.exe` 已在运行，**不调 `app.Quit()`** |
| PowerShell 无 heredoc / `ego-browser` 不继承环境变量 | 每轮写成 UTF-8 `.mjs` + JSON 参数文件导入执行 |
| 预览卡「正在打开文档…」转圈 | 旧预览锁死；用全新干净文件名生成新版并让用户关旧预览标签 |

## 五、资源与多端同步

- **scripts/**：`vip-helpers.mjs`、`fetch-jst-batch.mjs`、`download-jst-images.py`、`build-jst-multisize-cfg.py`、`build-color-galleries.py`（家纺本地图包→每色12张展示图+尺码配置+分片）、`export-batch-summary.py`、`table-to-config.py`、`lookup-factory.py`、`vip-image-prep.py`、`download-91jf-images.py`、`download-zhaojiafang-images.py`、`compare-vip-images.py`、`vip-image-compare.mjs`、`verify-saved-images.mjs`、`validate-cfg.mjs`、`worker-one-shot.mjs`、`worker-multisize.mjs`、`worker-edit-images.mjs`（已存草稿只改图返工）、`worker-image-hunt-mixed.mjs`、`worker-image-hunt-safe.mjs`、`hunt-sheets.py`、`hunt-cache-to-tb.py`、`verify-spu.mjs`（参数化核对+可选回填）、`backfill-table.py`、`export-sku-cost.py`、`export-erp-goods.py`、`probe-attrs.mjs`。
- **references/**：`category-templates/*.json`（8 个模板）、`factory-info.json`（69 家）、`erp-wdt-template.json` + `erp-wdt-template.xls`（旺店通 60 列仅表头 OLE2 空模板）、`vip-field-map.md`、`CHANGELOG.md`、`history-notes.md`。
- **本机多端副本同步**：真实主目录为 `C:/Users/27668/.cc-switch/skills/vipshop-mp-listing`（`.workbuddy`、`.codex`、`.workbuddy-ai` 下的同名目录是指向它的 Junction，改主目录即同时生效，切勿对 Junction 重复复制导致冲突）。其余 **11 处真实独立副本**：`C:/Users/27668/` 下 `.dsh`、`.gemini/config`、`.claude`、`.gemini`、`.qwen`、`.trae`、`.trae-cn`、`.codebuddy`、`.agents`、`.openclaw`、`.augment` 各自的 `skills/vipshop-mp-listing`。改主目录并测试通过后，先备份这 11 处将被覆盖的旧文件到 `%TEMP%`，再复制变更文件（排除 `__pycache__`）并逐文件核对 MD5 完全一致。

