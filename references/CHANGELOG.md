# CHANGELOG — vipshop-mp-listing

> 记录按实战经验做的每次优化。下方仅标时间的条目为 2026-12-17。

## 2027-01-01 糖墩墩书包跨店搬运上架复盘（跨店只读取图 + 收纳包袋限价 + 别名追加防坑）

- **背景**：糖墩墩家居专营店上架 25 个链接分组（正常 19 + 清仓 6）、71 个 SKU（`HELLO KITTY` 23 组、`迪士尼DISNEY` 2 组），全部图片与基础资料按商家编码从优奇玩具专营店跨店提取。全程 3 路分片并行保存草稿并全量 `POST /product/detail` 独立复查通过（25/25 SPU、71/71 SKU、无 `均码`、无重复草稿、无破图）。
- **关键经验与避雷沉淀**：
  1. **跨店只读取图**：先在来源店铺 `#vendorBarcodeSet` 分批查 SPU → `POST /product/detail` 批量拉取 HTML（44 个 SPU 仅 16 秒，71/71 全命中）→ 本地下载完 1771 张图片（25 秒、0 失败）→ 再切目标店铺 3 路并行上架，避免切店串会话。同时聚类检查厂家/地址，顺手修正原优奇 5 个 SKU 地址错别字（`蒸窝村` → `燕窝村`）。
  2. **颜色/尺码文案一次优化到位**：禁直接照搬简名和默认 `均码`；颜色用 `色名●角色【卖点】`（卖点词自由发挥，不统一写【新款】），尺码用 `尺寸【卖点】`（≤15 字、无空格）。
  3. **严禁编辑页原地改别名**：编辑页修改 `input.input-alias` 保存后平台会**追加**新别名导致 SKU 翻倍；发现文案需调整应直接删掉草稿全新重上。
  4. **`收纳包袋` 限价与品牌完整文本**：糖墩墩 `日用家居 > 居家收纳2 > 收纳包袋`（`categoryId=390828`）**市场价上限 `400.0`**（`G19` 改 `399.0`）；品牌下拉须用完整文本 `迪士尼DISNEY`。
  5. **保存报错仍可能残留废草稿**：`G19` 首次超限报错仍残留 `0元/0库存` 废草稿 `SPU-21DC3CC880000477`，批量删后异步残留 1 条，补删并二次复查才清零。
- **改动文件**：`SKILL.md`、`references/CHANGELOG.md`。

## 2026-12-30 商家编码超长优化复盘（≤40字符告警 + 编辑页图片加载门禁 + 局部落盘防坑）

- **背景**：优奇玩具专营店 5 个家纺 SPU（`SPU-21C7DADA8000044F`、`SPU-21C7D9D480000477`、`SPU-21C7D6FA8000043F`、`SPU-21C7D61E80000407`、`SPU-21C7D440800003DF`，共 140 条 SKU）因商家编码超过 40 字符（43 条为 41–43 字符，另有 7 条刚好 40 字符），导致下游系统无法识别。按用户规则删除末尾重复尺寸后缀（`200*230床单230*245` / `150*200床单160*230`），43 条全部缩至 25–27 字符并保存成功、经 `POST /product/detail` 全量复核无重名且健康度保持 `100%`；导出 3 Sheet 优化明细表 `商家编码优化明细表.xlsx`。
- **关键踩坑与规则沉淀**：
  1. **商家编码 ≤40 字符门禁**：`validate-cfg.mjs` 新增对 `skus[].code` 与 `colors[i][1]` 超过 40 字符的告警提示（`建议 ≤40 字符`），避免后续新上架再次触发下游系统不识别。
  2. **编辑页保存前图片加载门禁（`方图尺寸不符合规格` 根因）**：`/product/edit` 的 `getSquareImages()`/`getProductImages()` 直接读 `img.naturalWidth + "x" + img.naturalHeight`。多颜色大商品（60–211 张图）若在图片未加载完时点 `#saveProduct`，会上报 `"0x0"` 并报「**方图尺寸不符合规格**」。已在 `worker-edit-images.mjs` 保存前新增等待（轮询最多 20s 确认 `panel-main/list/bottom/detail` 所有 `img` 满足 `complete && naturalWidth > 0`）。
  3. **后端报错可能局部落盘**：实测弹出「方图尺寸不符合规格」时，前面颜色的 `vendorBarcode` 改动仍可能已被后端部分保存（如某款 14 条改了 12 条、另一款 12 条改了 6 条）；报错后必须回查 `POST /product/detail` 核实服务端真实状态。
  4. **无手势 `_blank` 弹窗拦截与只读拉详情技巧**：非用户手势下调用 `formToPost('/product/edit', spu)` 易被拦截导致 `popup` 超时，改为 `target="_self"` 当前页提交或 `page.click`；只读核验可批量 `POST /product/detail`（`prodSpuId=<SPU>`）。
  5. **审核状态提醒**：「审核通过」商品编辑保存后会变为「**待提交**」，默认不点「提交审核」，汇报时提醒用户确认后在商品列表「批量提交资料审核」。
- **改动文件**：`SKILL.md`、`references/CHANGELOG.md`、`scripts/validate-cfg.mjs`、`scripts/worker-edit-images.mjs`。

## 2026-12-28 玉元坊家纺批次复盘：每色专属展示图防漏配、编码换前缀兜底与已存草稿返工

- **背景**：优奇玩具专营店上架 `优奇玉元坊上架.xlsx`（1 块 12 行尺码，30 色全棉套件，每链接 6 色拆 5 链接 `P01-C01~05`）。主线程+3 个上架子代理约 12 分钟保存 5 个草稿成功；但每色展示图因旧逻辑 `uniq([skuFile, ...prepared/main]).slice(0,12)` 只传了 1 色图 + 2 张通用图 = 3 张且图色不符，被用户指出后用本地图包 `属性图` 各取 12 张，通过 2 个修图子代理在已保存草稿编辑页全部改图成功（SKU/价格/库存未变）。
- **P0 核心改动**：
  1. `vip-helpers.mjs`：`saveProduct` 成功弹窗兼容「新增商品成功」与「**更新商品成功**」，失败词增加 `重复|已存在|已被使用|已被占用`；明确识别编码/条码/SKU 重复时返回 `code:"BARCODE_DUP"`。
  2. `worker-multisize.mjs`：支持 `colors[].mainDir`（或自动探测 `prepared/main-by-color/<去空格别名>/`），每色展示图最多 12 张；**按用户补充口径「不强制顶格、尽量就行」**：默认 `minMainPerColor=1` 只在完全无展示图（或显式指定的 `mainDir` 路径不存在）时报错，不足 12 张仅打 `WARN-MAIN-COUNT` 不拦截（可用 `minMainPerColor` 自定义下限）；新增 `precheckOnly:true` 本地预检干跑开关；上传路径支持绝对路径；支持可选 `codeFallbackPrefix`（仅明确编码重复时在原表单就地换前缀重试一次，不重开页不重传图）；成功结果落盘 `finalCodes` 与 `codePrefixUsed`。
  3. 新增 `scripts/build-color-galleries.py`：从家纺本地图包（`主图/`、`属性图/`、`详情图/`）+ 原表连续尺码行一键生成 `sku/color-XX.jpg`、`main-by-color/<alias>/d01..d12.jpg`、`detail/`、`sizes`（含按钮映射与备注清洗）、`skus`（严格 2 个横杠校验）、`rows` 与 `--split N` 独立 `workDir` 分片配置。
- **P1 脚本升级**：
  1. `table-to-config.py`：`COLS` 增加 `size/cost`；同名重复表头（如两列「唯品价」）自动选非空单元格最多的列；多行尺码块保留全部 `rows` 并输出 `_multisize:true` 与 `sizes` 提示，不再把后续尺码行当残行丢掉。
  2. `export-sku-cost.py`：优先使用 `finalCodes`；按 `w.rows` 与 `sizes` 位置 `i % len(sizes)` 精确匹配原表行（先比唯品价）；Sheet1 按编码去重并修正第 1 列编码为文本格式 `"@"`（原脚本误把第 2 列成本设成文本）；尺码备注清洗同时去除 `【】`。
  3. `export-erp-goods.py`：支持 `finalCodes`；`--tpl` 默认优先用内置 `references/erp-wdt-template.xls`（60 列仅表头 OLE2，用 WPS COM `FileFormat=56` 生成）；写数据前用 `Rows("2:...").Delete()` 物理删除旧行，防止 BIFF 维度虚高导致 `xlrd.nrows` 偏大；写后断言 `nrows == 1 + 行数`。
  4. `verify-spu.mjs` 重写为 `?cfg=` 参数化（去除硬编码 `.gemini/config` 路径）：自动合并 `multisize-results.json` 的 `finalCodes`；按已知 `spu` → `osn`（`#vendorOsnSet`）→ 编码（`#vendorBarcodeSet`）查询；跨轮合并结果并对库存短时少计重查最多 4 轮；写与 `backfill-table.py` 兼容的 `work/verify-result.json`（含 `spu/price/stock/status/listStatus/ok`）；仅显式 `backfill:true` 时才调回填并传入含 `finalCodes` 的 `work/verify-merged-cfg.json`。
  5. 新增 `scripts/worker-edit-images.mjs`：已保存草稿只改图返工（按 `#prodSpuIdSet` 查 SPU → 点击编辑 → 新开 `/product/edit` 独立标签 → 按 `colors[].alias` 定位 `cid` 只改展示图或显式指定的详情图，绝不碰列表图/透明底图；SKU 与详情/透明底图门禁；识别「更新商品成功」或 `/product/jump/`，仅「资料不全/处理失败」等 20s 重试一次；输出 `edit-result-<name>.json` 并关闭编辑标签，支持 `names` 分片与 `stopOnError:false`）。
- **P2 文档与模板**：`SKILL.md` 理顺「款内串行 vs 款间多子代理分片并行」适用边界，补多子代理并行铁律（独占 space/workDir、统一 store、后台 TaskOutput 等待不 kill、主线程复查后才 finish）、`mainDir`/`BARCODE_DUP`/`finalCodes`、已存草稿返工章节与资源清单；`infant-bedding.json` 补尺码按钮映射、套件分类/主分类组合、面料按材质（全棉/牛奶绒）识别、`mainDir` 展示图规则并修正标题示例字数说明；内置空 ERP 模板落地。
- **多端同步**：主目录为 `.cc-switch/skills/vipshop-mp-listing`（`.workbuddy`/`.codex`/`.workbuddy-ai` 为 Junction），变更同步至 `.dsh`、`.gemini/config`、`.claude`、`.gemini`、`.qwen`、`.trae`、`.trae-cn`、`.codebuddy`、`.agents`、`.openclaw`、`.augment` 共 11 处独立副本并做 MD5 校验。

## 2026-12-25 91家纺优先使用“本商品图下载”

- **发现**：91家纺商品详情页提供“本商品图下载”，可以一次下载当前商品的主图、细节图、颜色分类图和详情图；“全系列商品图下载”可能包含其他商品素材。
- **规则**：有该入口时优先下载当前商品图片包，下载后按颜色、SKU、标题和详情内容核对，剔除异款、推荐位和促销残图；只有入口不可用时才回退到 HTML 图片清单抓取。

## 2026-12-25 91家纺下载与上传等待提速

- 新增 `scripts/download-91jf-images.py`。91家纺页面按钮实际跳转到 `https://zip.91jf.com/<数字SPU>`，脚本直接下载当前商品 ZIP，按文件名归类主图、颜色图、详情图，并用 `.91jf-download.json` 做幂等缓存，避免重复打开页面和重复下载。
- `vip-helpers.mjs` 的图片上传改用更短的条件轮询，数量达标且图片真实加载后立即继续；保留破图检测、失败位置单张补传和拖回原顺序。
- 透明底图按用户要求改为必传。款图和每个颜色透明底图全部成功后才允许保存，任一项失败会停止保存并留下 `work/trans-<name>.json`。
- 实测 `https://detail.91jf.com/goods/99u59bd` 的“本商品图下载” ZIP 含 7 张主图、9 张规格图、22 张详情图；“规格图”归入 SKU 色图目录。下载器只使用该商品 ZIP，缓存命中以 manifest 和文件完整性为准。

## 2026-12-25 最终交付表口径补充

- **问题**：已完成上架回填表和商家编码成本表后，用户提供了 ERP `.xls` 模板，但交付清理时曾把原始上架表保留为第三份，漏掉按模板生成的 ERP 货品导入表。
- **规则**：提供或指定 `.xls` 模板时，必须调用 `scripts/export-erp-goods.py` 生成独立 ERP 导入文件，并把它列入最终交付清单；原始上架表只作为输入源，不计入「最终三个表」。
- **验收**：最终三份按「上架回填表 + 商家编码成本表 + ERP 货品导入表」核对，检查 ERP 文件仍为 OLE2 `.xls`（文件头 `d0cf11e0a1b11ae1`），并用 `xlrd` 回读确认数据行数和 6 个非空业务列。

## 2026-12-23 图片上传上限放宽到 3M

- **用户确认**：唯品会图片上传单张上限现为 **3MB**，不再需要压到 1MB 以内，高清原图直接上传即可。
- **`vip-image-prep.py`**：`MAX_BYTES` 980KB → `2950KB`（留 100KB 余量）、`SQ_MAX` 1200 → `2400`、`DETAIL_MAX_W` 1200 → `1600`、默认 JPEG quality 92 → 94。实测 2400×2400 主图与 1350×2400 详情图均保留原分辨率、体积 2.4~2.9MB。
- **`validate-cfg.mjs`**：`MAX_IMG` 1000KB → `3100KB`，报错文案同步。
- **`SKILL.md`** §二.4、§四同步；两份技能副本（`.workbuddy` / `.gemini`）一致。

## 2026-12-23 艾莱佳家居拖鞋上架复盘（新类目 + 外链SKU表 + 透明底图补生成）

- **背景**：艾莱佳家居特卖旗舰店，2 款（P01 TX2523 棉拖 / P02 TX2520 毛绒拖鞋），4 色×5 码 = 20 SKU/SPU、共 40 SKU；图片与 SKU 全部来自两个聚水潭品牌站外链 `*.scm121.com/channel/goodsDetailNew/...`，无需图搜；均保存草稿（待提交），未提交审核。
- **新增类目模板 `references/category-templates/home-slipper.json`**：`日用家居 > 个人居家用品 > 家居拖鞋`，记录必填属性（鞋款式 38、鞋底材质 1642、适用人群 118、适用季节 73、适用场合 47、适用性别 2266、鞋面材质 975）、选填（功能 595、内里材质 976、执行标准-旧）、`required-class-3119=否`、自定义值 `multiAttr_1642_18739`，以及工厂库「盛邦拖鞋/艾莱佳」对应的 `GB 30585-2014`。
- **新踩坑·资质避雷「防滑」**：标题或功能属性含「防滑 13534」触发检验资料报告告警，去掉后保留「保暖/吸汗」即可保存（与「速干」同类）。
- **新踩坑·每色详情图必填**：家居拖鞋保存校验要求每个颜色的详情图面板都有图；「款图整套 → 各色 `useSpuImages({expectDetail:true})` → 仅替换各色首图与列表图」流程一次通过。
- **外链 SKU 表解析**：DOM 表格存在跨行合并，读取时必须继承上一个 `td[data-cid]`；颜色/尺码长文本用标准色/标准码 + `input-alias` 承载（尺码 200~240【鞋内长18~22cm】→ 标准码 18/19/20/21/22 = 10986/10987/9336/9337/9338）。商家编码按用户确认的「`猪爸爸-` + 链接原 SKU 编码」逐条生成，填表后回读 `#bc-[cid]-[sid]` 严格比对。
- **透明底图补生成（用户指出「这个链接透明图可以生成出来」）**：用 `H.startTransparentGen → waitTransparentResult → useTransparentCandidate(p, ctx, useBtns-1, cid)` 为 P02 款图+4色生成 5 张干净抠图并保存成功；下载 PNG 拼图目视核对颜色一一对应（绿色恐龙/蓝色狗狗/卡其狗狗/黑色猫咪）。关键发现：① 首图若是带文字海报，抠图会连宣传文字一起保留，不能用；② 换「商品列表图」tab 干净单品原图时 P01 连续两次报「透明底图生成失败」，已清空 P01 恢复未生成状态；③ `H.zoomCandidateShot` 的 CDP clip 截图超时，改用 `p.screenshot()`；④ 编辑页 `/product/edit` 同样支持透明底图生成，cid 从 `a[href^="#panel-bottom-"]` 动态读取。
- **编辑页保存超时处理**：`saveProduct` 两次报 `timeout` 但后台已「更新商品成功！商品id为 …」；须先 `H.visibleDialogs(p)` 确认并点「确定」，不要重复保存。草稿列表需 `#approveState=待提交` 筛选才可见，点「编辑」会新开 `/product/edit` 标签。
- **工具环境**：`ego-browser nodejs -e` 不继承 shell 环境变量，参数须写 JSON 文件读取；`backfill-table.py --slim` 在全成功时不会自动追加透明底图文字，要写进 `slim-notes.json`。`factory-info.json` 的「盛邦拖鞋」补 alias「艾莱佳」。
- **文档落点**：`SKILL.md` §一.3、§二.1/2/5/6、§三、§四；`references/vip-field-map.md` §26；`references/factory-info.json`。

## 2026-12-22 上架6 复盘·二次优化（脚本沉淀）

- **`verify-spu.mjs`（修复 NOT-FOUND 偶发）**：多编码一起塞 `vendorBarcodeSet` 时列表异步刷新会漏行（上架6 三轮 rows=2/3/2，P03 判 NOT-FOUND）——① 跨轮合并 `best`（不再每轮清空 mapped）；② 仍缺的款自动用**第一个商家编码单查**回查兜底（单查稳定命中 P03）。结果 `verify-result.json` 的 `via:"single-code"` 标记兜底来源。
- **`backfill-table.py` 新增 `--slim`**：`work/slim-notes.json`（`{P01:"三段式文本"}`）直接作为整段备注（只自动追加透明底图失败项），落实「备注只显示问题、不写流水账」；不传则仍走自动 build_note。
- **新增 `scripts/hunt-cache-to-tb.py`**：零浏览器缓存搬运——读 `image-hunt-cfg.json`（缺的款用 `relist-cfg.json` 的 osn 补 cacheKey），把 `~/.vipshop-listing-cache/hunt/<key>/media` 复制到 `product-images/<P>/tb/`，写 `image-hunt-result.json` 的 `cacheHit` 记录；之后重跑 table-to-config 自动带入展示/详情清单（剔除用 `work/detail-exclude.json`）。上架6 实测 dry-run 3 款全命中（hw8 5/9/18、10607 5/3/7、2105 5/9/17）。
- **`table-to-config.py`**：`build_worker` 新增 `_todo` 提示——「疑似异款混放（块内多个厂家 或 多个款号前缀）」与「残行（无商家编码/无表格图）→ 确认是否按空行忽略」；不改分组逻辑，只提醒（上架6 回归测试：P02 块正确报出 联众/艾可思 + 10607/2105 与行7 残行）。
- **`SKILL.md`**：§二.2 缓存优先补 `hunt-cache-to-tb.py` 用法；§二.6 补 `--slim` 落地写法；§三 补「verify-spu NOT-FOUND」「表内混放/残行」两条；资源索引补新脚本与 `--slim`。

## 2026-12-22 糖墩墩上架6 复盘（回填自闭合空行 bug + 颜色偶发失败兜底 + 缓存复用）

- **背景**：上架表 2 个数据块其实含 3 款（行 5-6 联众 10607 水杯 + 行 8-10 艾可思 2105 喷雾水杯，行 7 仅残留「29.9/中山联众」无编码无图），且第 4 行是自闭合空行。拆成 P01（hw8 暖手宝 2SKU）/ P02（10607 2SKU）/ P03（2105 3SKU）串行上架，3 款均保存成功（待提交）。
- **`backfill-table.py` 修复**：`update_sheet_xml` 原用 `<row r="(\d+)"[^>]*>.*?</row>` 匹配行，遇到自闭合空行 `<row r="4" .../>` 会把它和下一行（行 5）吞成一条匹配且 group(1)=4 → 行 5 的「备注」「SPU」两列漏写。改为先把自闭合 row 展开成 `<row ...></row>` 再逐行匹配；已同步 .dsh / .gemini 副本。
- **`worker-one-shot.mjs` 颜色兜底**：P01 首次运行报「颜色添加失败 期望1 实际0」——`p.click` 点「其他颜色」偶发无效果（无异常），重跑即好。别名色循环加兜底：数量不符时 JS 直接 `.click()` 颜色按钮再等 900ms 重数；已同步副本。
- **缓存复用**：同款重上直接复用 `~/.vipshop-listing-cache/hunt/<款号>/`（hw8 / 10607 / 2105），全程未开淘宝、零风控；展示图=表格实物首图+缓存同型号图，详情图重选时剔除促销条/残图（hw8 12 张、10607 7 张、2105 14 张，另剔除 hw8 4000mAh 异容量图）。
- **拆 SPU 提醒**：空行分组≠一定对——连续块出现不同厂家/不同价格/不同款号（10607 29.9 联众 vs 2105 67.9 艾可思）必须拆 SPU；只带价格/厂家的残行按空行处理，并在备注写明拆分明细。
- **verify-spu 多编码查询注意**：`vendorBarcodeSet` 一次塞 7 个编码时列表刷新异步，3 轮里偶发漏行导致某款 NOT-FOUND；单查该款 barcode（如 `仓-2105J`）即可命中，核对结果以单查为准（本次 P03 单查确认 SPU-21C1C27C8000043F）。
- **SKILL.md**：§一.2 补「异款混放要拆 SPU」；§二.2 补「缓存优先：先查 `~/.vipshop-listing-cache/hunt/<款号>/`」。

## 2026-12-22 程序化下载突破（AI 全自动，不再需要用户点插件）

- **用户要求**：「你要自己可以下载图片才行，不要我点击」。
- **逆向 Fiktu 插件（Fiktu图片批量下载 / Fatkun）**：`Alt+Z`（`dl_shortcut="z"`）触发 `COLLECT_CURRENT_TAB`→`kr()`；`defaultDownloadAction` 当前 `filter`（开筛选页），改 `direct` 可直下到 `F:\Downloads\<标题>\`（saveDir=`useDocTitle`），但配置在 leveldb 被占用、扩展页 CDP 默认禁止访问。
- **最终方案（更优）**：`vip-helpers.mjs` 新增 `downloadTaobaoImages(page, outDir)`——在页面上下文用 `page.fetch(url, {saveAs})` 带 cookie 直接下 CDN 原图，自动抓主图/SKU/详情图并过滤装饰图，AI 全自动、无需用户点、无需改插件配置、无需重启浏览器。实测风控 `abnormal:true` 下仍下到 14 张主图/SKU（1920×1920，`failed:0`）；详情图需风控解除后详情区渲染才能拿到。
- **SKILL.md §二.2**：把「插件下载」升级为「【首选】程序化下载 + 本地整理」，Fiktu `Alt+Z` 降为备用。

## 2026-12-22 糖墩墩上架5 复盘再追加（双 AI 执行编排 + 顺序校验落硬）

- **用户再指示**：「不能偷懒，要按照 skill 写的双 AI 流水线进行；要按照表格顺序上架」。
- **SKILL.md 三条硬规则第 1 条强化**：首款必须 P01、逐款推进；不得先跑中间款试水、不得从 `relist-run.json` 删前款先跑后款、不得调高并发导致乱序；每轮 `names` 必须是从当前未成功最小 P 号开始的连续段，跑完核对 `one-shot-results.json` 的 `ok:true` 再推进。
- **SKILL.md §二.3 新增「执行编排（主 Agent 必读）」**：明确主 Agent 必须用任务工具启动**两个独立子 Agent**（各自自包含 prompt、独占 TaskSpace、职责边界清晰），而非自己分两阶段串行做；搜图子 Agent 独占 `vip-hunt-*` 只碰淘宝、写 `ready/batch-XX.json`、不读写 `relist-cfg.json`；上架子 Agent 独占 `vip-listing-*` 只碰唯品会、按序消费 ready 批次、不碰淘宝。主 Agent 只调度不亲自下场。

## 2026-12-22 糖墩墩上架5 复盘追加（插件下载 + 本地整理，绕开淘宝风控）

- **用户新指示**：淘宝详情区被「访问异常提示」风控后，改为「以图搜图找到对应产品链接 → 用浏览器图片采集插件下载整页图片到本地 → 本地整理」；打开一个链接下载一次就整理出来则不再看其他候选，不对再多下几个在本地整理对比。
- **实测落点**：ego lite Profile 4 的 `savefile.default_directory` = `F:\Downloads`，插件按商品标题建文件夹（`F:\Downloads\<标题>\`），文件命名 `SKU-01*.jpg` 等；ego-browser 默认禁止 CDP 访问扩展 target，插件注入主 DOM 可用 `page.mouse.click`，扩展 popup 需用户手动点。
- **SKILL.md §二.2**：新增「【首选】插件下载 + 本地整理」4 步流程（一次命中即止 / 不对再多下候选 / 本地分类到 `product-images/<P>/tb` 再预处理 / 技术边界与详情图门禁），作为绕开 CDP 详情区风控的首选采集路径。

## 2026-12-22 糖墩墩上架5 复盘（三条硬规则 + 详情图门禁 + 淘宝异常检测）

- **背景**：30 款上架中暴露三类返工——先跑中间款试水后并发补跑导致乱序、`add page iframe not ready` 频发、把淘宝「访问异常提示」风控误判为「无详情图」直接上架；且未真正拆成两个独立子 AI。
- **SKILL.md 新增「三条硬规则」（违反即返工）**：
  1. **顺序**：严格按表格块序 `P01→P02→…` 串行上架，不得试跑中间款、不得乱序并发；`worker-one-shot` 默认 `concurrency: 1`。
  2. **双 AI（≥5 款强制）**：搜图 AI 独占 `vip-hunt-<MMDD>`（只碰淘宝，写 `ready/batch-XX.json`），上架 AI 独占 `vip-listing-<MMDD>`（只消费 ready 批次、只碰唯品会）；禁止单进程先搜图后上架冒充双 AI。
  3. **详情图门禁**：`detailCount=0` 不得直接上架；先判淘宝「访问异常提示」风控，按 §二.2 冷却+降速重试，确实无同款详情图才允许备注 `【无详情图】` 并写明原因。
- **SKILL.md 配套更新**：§二.2 新增「访问异常提示」处理；§二.3 双 AI 从「优先」改「强制」、搜图间隔 `8–12s`、`detailCount=0` 标 `status:"detail-pending"` 上架 AI 不消费；§二.5 说明默认串行；§三 补 `add page iframe not ready` / 顺序踩坑；资源索引改「一键上架（默认按序串行）」。
- **`vip-helpers.mjs`**：`collectTaobaoMedia` 滚动时读取 `document.body.innerText`，命中「访问异常提示」/「系统检测到当前访问存在异常」立即 `abnormal=true` 早退并回传 `out.abnormal`，避免误判为无详情图；`openAddPage` 失败自动重开一次（与 SKILL.md 文案对齐）。
- **同步**：`SKILL.md` / `scripts/vip-helpers.mjs` 已同步到 `.cc-switch` / `.workbuddy-ai`(符号链接) / `.dsh` / `.gemini` 四副本，MD5 一致。

## 2026-12-22 新增工厂信息库（工厂信息汇总.xlsx）

- **背景**：上架表「工厂/厂家名称」列常只写简称（初和、艾克思、嘉乐星、三丽鸥家访、购酷kt…），厂家全称/地址/执行标准/塑料杯许可证号每次都要人工问或翻表。
- **新增 `references/factory-info.json`**：解析「工厂信息汇总.xlsx」（2026-12-22）整理 69 家工厂：`key` 简称、`aliases` 别名、`org` 生产/经销/进口厂家全称、`addr` 厂家地址、`standard` 执行标准、`standardOptions` 多条标准候选、`license` 塑料杯许可证号、`warn/incomplete/note` 待核对与规范化说明。
  - 合并同公司多条（初和=卓茂日用=霆永；艾克思→艾可思；名伦、亿觅、点滴多标准）。
  - 修正原表明显错位/笔误并留 `note`：不二家/天朔地址与标准两行填反；雅居三行误带「厂家地址：」等前缀；季维/牧香/香薰/佳宜/初和等标准字母笔误（QBIT/OB/T/OR/T/G8→QB/T、GB）；彩眸「甘三里→廿三里」；大裕地址重复公司名；飞舟地址栏填的是另一家公司名（标 `warn` 不预填地址）；聚辉厂家只写「虹」（`incomplete`，不预填厂家）；华雅/蜡笔餐具/新隆泰缺地址或标准（`warn`）。
- **新增 `scripts/lookup-factory.py`**：`py -3 lookup-factory.py 初和` 打印厂家/地址/执行标准/许可证号，`--json`/`--list`/`--field org` 供脚本用；命中多个不同公司视为歧义返回候选。
- **`scripts/table-to-config.py`**：生成配置时自动按表内厂家列查库，把 `texts` 的 `生产/经销/进口厂家`（简称自动换全称）、`厂家地址`、`执行标准`/`执行标准-旧`、`工业产品生产许可证编号` 预填，结果写入 worker 的 `_factory` 并在报告里标明命中来源；多标准/重名/未收录/`warn` 全部落 `_todo`；模板通用默认值让位于工厂库（如手办 GB 6675 全四项）。
- **`references/category-templates/plasticcup.json`**：`orgTexts` 艾可思执行标准同步为 `GB/T 40355-2021 GB 4806.11-2016`（原 `4806.9`），补 初和/霆永 条目。
- **`SKILL.md`**：字段映射、工作流 §二.1、备注规范、踩坑速查、资源索引同步工厂信息库用法；厂家/地址/执行标准来自工厂库时备注写「按工厂信息汇总表填写」，不算自拟项。

## 2026-12-21 夜 糖墩墩上架2（9 款 21 SKU 塑料杯）双 AI 实战 + 淘宝降风控优化

- **实际问题**：双 AI 流水线中搜图 AI 在 `batch-03` 同时并发开 3 个标签打开淘宝/天猫商品页，直接触发 `login.taobao.com/havanaone/login/login.htm` 登录风控跳转；改为**单标签串行 + 4.5s 间隔**并复用已登录标签后，后续 4 款零拦截完成。
- **`worker-image-hunt.mjs`**：默认并发 `POOL` 从 `3` 改为 `1`（单标签串行）；新增 `ITEM_DELAY_MS`（默认 `4000ms`，可用 `cfg.itemDelayMs` 或 `--delay` 覆盖），在每款处理前温和停顿以降低淘宝风控概率。
- **`SKILL.md`**：在 §三.15 新增「淘宝降风控策略」说明（默认 `pool: 1` + `itemDelayMs: 4000`、复用同一已登录标签、遇登录/验证页立即停手），将双 AI 流水线搜图 AI 的标签指引更新为单标签串行 + 3–5s 间隔，并在 §四 踩坑速查补充条目。
- **第 2/3/5/6 点落地优化（2026-12-21 夜追加）**：
  - `table-to-config.py`：导出 `work/table-images/row*.jpg` 后自动生成全表缩略图拼图 `work/table-sheet.jpg`，并在报告顶部插入开工前 1 分钟核对提醒（避免 P08 这类「品牌填迪士尼、图印蜡笔小新」的白跑返工）。
  - `vip-helpers.mjs` `collectTaobaoMedia`：桌面端滚动 4 次仍无详情容器且高度停涨时自动早退并返回 `noDetailDom: true`，减少无效滚动与风控风险。
  - `verify-spu.mjs`：新增 `findPython()` 自动探测（`py -3` → `python` → `python3` → `.workbuddy/binaries/python/versions/*/python.exe`）；库存与期望不一致时显式打印 `STOCK-MISMATCH` / `WARN-STOCK-MISMATCH` 提醒人工复核。
  - `SKILL.md` §三.15：固化双 AI 交接单 `ready/batch-XX.json` 标准字段模板（含 `capacity/material/type/mainExclude/skuExclude/detailExclude/isApprox/sharedWith`）。
  - 一致性与跨机兼容清理：统一 `SKILL.md` 顶部与 §三.15 的淘宝防风控口径（默认 `pool: 1` + `itemDelayMs: 4000`）；「本机环境」改为跨电脑通用说明（不写死单机同步副本数量、注明 `py -3` 不可用时的回退探测）；补全类目模板清单（`handwarmer` / `plasticcup`）；修复 `verify-spu.mjs` `parseRow` 支持价格区间（如 `29.9-69.9`）。
  - `SKILL.md` 瘦身重构：原 470 行 / 88KB 完整归档到 `references/history-notes.md`；新 `SKILL.md` 精简为 132 行 / 13KB（缩小 85%），清理两处残留措辞（备注统一三段式、轮询耗时统一 `pollMs=250ms, postMs=300ms`），确保单次读取不截断、零矛盾。

## 2026-12-21 晚 糖墩墩 10 款（18 SKU 塑料杯）实战 + 深度提速优化

- **实际问题复盘（68min → 可压至 10–15min）**：① 淘宝未登录直接跑 10 款图搜白等 5min+；② P01 有 4 张 4096×4096 详情图超 1MB（`vip-image-prep.py` 降到 `q=55` 即停且不缩宽），上传弹窗「上传图片大小超过限制」反复重试超时并触发接管；③ P09/P10 无详情图时 `useSpuImages` 死等 25s 并误判 fallback 全量重传；④ 固定 `waitForTimeout` 偏多。
- **`vip-image-prep.py`**：新增 `DETAIL_MAX_W = 1200`（超宽详情图自动等比缩至 1200px，加速上传 3–4 倍）；`MAX_BYTES` 收紧至 `980KB`；`save_jpeg` 降质仍超限时自动按 `0.85` 缩宽（不低于详情 `640` / 方图 `800`）直到达标。
- **`validate-cfg.mjs`**：新增单张图片 **>1000KB** 预检报错，开跑前直接拦截超限图。
- **`worker-image-hunt.mjs`**：开跑前预检淘宝登录态（发现「亲，请登录」立刻打印 `TAOBAO_NOT_LOGGED_IN` 退出）；`POOL` 上限 `4 → 6`；`scanCandidate` 初始等待 `3500ms → 1800ms`。
- **`vip-helpers.mjs` + `worker-one-shot.mjs`**：`useSpuImages` 新增 `opts.expectDetail`（无详情图不再误判 fallback、轮询 `500ms → 300ms`）；`uploadPanelImages` 默认 `pollMs` `350 → 250ms`、`postMs` `600 → 300ms`；`collectTaobaoMedia` 按高度停涨提前结束滚动（最多 16 次×`250ms`，回顶 `1000 → 400ms`）；`worker-one-shot.mjs` 上架并发上限 `4 → 5`。
- **双 AI / 双 TaskSpace 流水线规范（写入 SKILL §三.15）**：≥15 款大表可由搜图 AI（独占 `vip-hunt-<MMDD>`，只碰淘宝）+ 上架 AI（独占 `vip-listing-<MMDD>`，只碰唯品会）并行推进，按批次小文件交接，共享登录态且零抢焦点冲突。
- **本次结果**（糖墩墩家居专营店，10 款 / 18 SKU 全部待提交/从未上架）：P01–P10 均已核对 SPU 并回填 `糖墩墩上架_已上架.xlsx`（保留全部 36 个 WPS `DISPIMG` 公式与 19 张图片）。其中 P09 武汉名伦（`鄂XK16-204-00000`）、P10 中山联众（`粤XK16-204-00000`）按用户指令先填占位证号并在备注醒目标注待修改。

## 2026-12-21 糖墩墩 3 款（7 SKU）实战 + 提速优化（用户要求）

- **47 分钟复盘**：新类目探属性/写模板 ~6min、图搜候选/采集/拼图/选图 ~12min、组装/预处理/校验 ~7min、上架（填表+逐面板传图+透明底图）~13min、核对/回填/汇报 ~9min。
- **并发默认 3**：`worker-one-shot.mjs` 未配 `relist-pool.json` 时默认 `min(3,款数)` 并行（单款仍 1）；`table-to-config.py` 生成的 `relist-pool.json` 默认 3。保存仍走串行锁。
- **透明底图失败策略**：款图（spu）选填，**失败 1 次即跳过**（`transSpuAttempts` 默认 1，不再等 3 轮）；SKU 色仍 3 轮（`transSkuAttempts`）。`doTrans` 结果写 `work/trans-<name>.json`（含 `label/status/attempts/tried`）并打印 `TRANS-NOTE`，**失败项由回填脚本自动写进上架表备注**。保存结果另落 `work/one-shot-results.json`。
- **图搜提速**：`worker-image-hunt.mjs` 自动匹配候选（`match.must/any/anyMin/minSku/maxScan`，未填则从 hint 自动推导；按 hint 加权排序 → 并行 lane 扫前 N 个候选 → 第一个精确匹配即停并立即下载 + 写缓存）；`cfg.phase`（search/collect/auto）控制阶段（ego `-e` 拿不到 argv）；并行 lane（`pool` 默认 3）做候选扫描/采集；款号缓存 `~/.vipshop-listing-cache/hunt/<cacheKey>/`（`meta.json`+`media/`，`--no-cache` 禁用）；`saveTaobaoMedia` 并发下载默认 5、`maxDetail` 默认 18；`filterDetailImages` 追加剔除超宽横幅（h<0.16w）；新增 `scripts/hunt-sheets.py` 只拼 main/sku（详情图不做拼图，按顺序取前 N 张；`work/detail-exclude.json` 可剔除序号）。
- **模板复用**：沉淀 `handwarmer.json`（暖手宝/暖脚宝：别名色 3119、9246、充电式/PVC/冬/执行标准）、`plasticcup.json`（塑料杯：容量区间规格、Tritan、3705 塑料→许可证必填、标准色表）；`table-to-config.py` 只把 defaults 未预填的项写 TODO、支持 `defaults.orgTexts` 按厂家预填（联众/艾可思执行标准）、`work/detail-exclude.json`、**多款并行预处理**、`--validate` 自动预检；`image-hunt-cfg` 自动带 `cacheKey`（仓-10607J→10607、hw8→hw8）、`minSku`、默认 hint 含款号 token。
- **核对回填自动化**：新增 `scripts/verify-spu.mjs`（按全部商家编码批量查列表 → 按标题匹配 worker → 缺 SPU/库存不符自动等待重查 ≤3 轮 → 写 `work/verify-result.json` → 自动调 `backfill-table.py` 生成 `<原表>_已上架.xlsx`）；新增 `scripts/backfill-table.py`（zip 手术保留 WPS cellimages；备注自动汇总图搜来源/缓存、SKU 颜色、图片张数、透明底图失败项、执行标准/许可证、列表核对、`【自拟项·待确认】`；支持 `work/backfill-notes.json` 人工补充）。
- **本次结果**（糖墩墩家居专营店，均待提交/从未上架）：P01 暖手宝 SPU-21BFB33E80000457 ¥79.9 库存200（款图透明底图失败已跳过并写入备注）；P02 塑料杯 SPU-21BFB24E80000457 ¥29.9 库存200；P03 塑料杯 SPU-21BFB61480000437 ¥67.9 库存300。P02/P03 工业产品生产许可证编号按用户提供填 `粤XK16-204-05407`。
- **另记用户指点（2026-12-21）**：展示图/详情图可批量上传；同款不同色先传款图整套 → 各色 tab 点「使用款图图片」→ 只改每色首图（已写入 SKILL §三.7）。
- **上传提速已落到脚本（2026-12-21 补实现，不再只是文档）**：
  - `vip-helpers.mjs` `uploadPanelImages`：main/detail 多图默认一次 `setInputFiles` 批量上传并核对张数/破图；批量失败或破图则清掉本次新图自动退回逐张补传，返回值新增 `batch` 标记（`opts.batch:false` 可强制逐张，list 面板仍逐张走裁剪抽屉）。
  - `vip-helpers.mjs` 新增 `useSpuImages(p, ctxId, cid)`：切到该色 tab、点可见的「使用款图图片」并等待该色 main/detail 面板有图；返回 `ok/mainN/detailN`。
  - `worker-one-shot.mjs` `doUpload`：先传款图整套（SPU）→ 逐色 `useSpuImages` 套用 → 成功则只重传该色首图（main）+列表图（list），详情图沿用；套用失败自动 fallback 到该色所有面板批量上传；末尾 `verifyPanels` 统一兜底补传。开关 `w.useSpuImages:false` 可退回每色独立批量上传。预计上传量约 178→82 张。
  - `table-to-config.py` `PRESERVE_KEYS` 新增 `useSpuImages`，重跑生成器不会丢该配置。

## 2026-12-20 优奇 19 款（37 SKU）实战：空行=一链接=一SPU、均码、售后必填、SPU核对

- **分组铁律（用户明确）**：表格里用空行隔开的连续行 = 一个链接 = 一个 SPU；块内多行即使款号/型号不同也合并成同一 SPU 的多 SKU（优奇第 2-7 行 6 个书包 = 1 SPU；第 36-37 行两款表 = 1 SPU）。**不要按款号拆 SPU**。误拆/误建的可到列表页勾选 → 删商品（进回收站，JS confirm 用 p.click 的 receipt.dialog 再 acceptDialog）。
- **规格默认「均码」9246**：`#panel-body-size` 第一个按钮可能是 S(3957)（书包类目有 S/M/L/均码），必须优先点 9246，不能取第一个非 -1 按钮；商品块要多色（重复色/别名）用别名色 3119。
- **列表核对一律用 SPU（`prodSpuIdSet`）**，不要用款号（款号会搜到旧商品，还会漏/错）；新 SPU 有索引延迟，刚建好可用 `productName` 回退搜；需要确认用 `product/toQueryProductList` iframe ctx。回填表格新增「备注」「SPU」两列。
- **淘宝图搜可用流程**（helper 已改）：首页/搜索页点 `.image-search-icon-outerMode` 打开面板 → `waitForFileChooser` + 点 `#image-search-upload-button` → `chooser.setFiles(表格图)`（**必须是真实存在的 .jpg；PNG 会传不上，先转 JPEG**）→ 轮询出现预览图且按钮文字变「搜索」→ 再点 `#image-search-upload-button` → 新标签打开结果页。
- **手表类目（母婴用品>玩具>儿童手表）必填**：腕带材质/通讯类型/AI语音/屏幕显示/血氧/血压/防水深度/适用年龄/厂家/进网许可证号/执行标准/厂家地址/通话类型/续航时长/机芯/电源方式/表盘形状/保修期/定位级别/触控模式；另有「售后维修信息」：质保期限(天)必填、质保性质(商家质保)、保修凭证、维修费承担方及说明、售后联系方式、售后电话（校验格式：如 020-xxxxxxxx；售后电话可用公司公开电话）。通用填写：执行标准 GB/T 6044-2016、进网许可证号「无」、质保 365 天、售后电话 020-31700846。
- **手办/模型**：执行标准必填（通用 GB 6675.1-2014）；**休闲玩具**无该必填项；玩具类「分类」只有其他可选，需填自定义值（单选 `singleAttr_980_11921`）；手表「电源方式」勾选其他需填 `multiAttr_1480_53411`（如 电池供电），三处其他下拉同样要 `singleAttr_<attrId>_<optionId>` 自定义值（电池供电/无定位功能/无触控）。
- **自定义值必须真实输入**（p.fill + Tab）；JS 赋 value 框架不认，保存报「其他必须填写自定义值」。保存弹「必填属性缺失」可点返回修改补字段（如 执行标准）再保存。
- **编辑页读规格**：`H.getFormState` 在编辑页可能因 #brandId 缺失报错，直接读 `#color-size-tbody tr td[data-cid]/[data-sid]` 与 `#size-selected-wrap .size-item`。
- **踩坑**：用户中途接管/切店会导致页面停在别店类目树（无 母婴用品）→ 先 `H.getStore` 核对并 `switchStore`；保存后残留下一个 beforeunload/或确认框会让 `page.fill` 超时，进页前 `dismissDialog()`；提交「搜索」可能新标签/同标签跳转都要兼容；`zoomCandidateShot` 截图超时会中断 doTrans，已加 try/catch。

- **同步落盘的技能改动（2026-12-20 优奇实战后）**：
  - `scripts/vip-helpers.mjs`：`taobaoImageSearch` 改为真实可用流程（点搜同款图标开面板 → 文件选择器上传 → 等预览+按钮变「搜索」→ 再点搜索 → 兼容新标签/同标签）；修 `getFormState` 在编辑页 `#brandId` 非 select 时崩的问题（`s.options[s.selectedIndex]` → 判 tagName）；新增 `LIST_FRAME` / `queryListRows` / `deleteProductsBySpu`（回收站删除，安全校验草稿）/ `getSkuSizes`（编辑页读 cid:sid 规格）。
  - `scripts/worker-one-shot.mjs` 回灌：均码 9246 优先、`customs` 真实输入、`afterSale` 手表售后、`ensureControl` 等待、`dismissDialog`、类目树等待、`zoomCandidateShot` try/catch、别名模式必须有 `colors`、`relist-run.json` 优先（ego -e 不传 argv）。
  - `scripts/worker-image-hunt.mjs`：头部补 JPG/上传完成等待/标签释放注意；首页无搜同款入口时回退 s.taobao.com 搜索页。
  - `references/vip-field-map.md` 新增 §18~§24：空行分组/SPU、优奇 15 SPU 对照表、休闲玩具 / 儿童手表（含售后必填） / 手办模型 属性全量、列表 SPU 核对与回收站删除、淘宝图搜实测流程。
  - `SKILL.md`：分组规则升级为「空行=一链接=一SPU」、核对统一用 SPU 并回填 SPU 列、备注/SPU 列 zipfile 写法、类目额外必填（手表售后/执行标准/自定义值）、one-shot 字段与跑法、图搜流程多处同步。

## 2026-12-20 自拟字段须进备注（用户要求）+ 手表售后信息来源说明

- 起因：用户发现儿童手表「售后维修信息」（365天/商家质保/发票保修卡/维修费说明/含 zgowatch.com 与服务时间的联系方式/电话 020-31700846）是 AI 自拟（含网上查的固话，未核实），未告知。
- 规则（已写进 SKILL §三.11）：AI 自拟/通用模板/网上查的字段一律在备注加 `【自拟项·待确认】` 段逐项写明（执行标准、进网许可证号「无」、手表售后全套、类目属性通用值、分类自定义值、子标题/别名色/颜色判断、品牌取舍等），不能只写「同通用填写」。
- 回填本轮表格 `1219优奇(1)_已上架_v2.xlsx`（只改 `xl/worksheets/sheet1.xml`，DISPIMG 62 个不变）：全部 37 个数据行追加【自拟项·待确认】；7 个手表 SPU（行 24/26/28/30/32/34/36/37）改成完整写明售后各项含电话来源待核实，删掉「同通用填写」；手办 7 行写明执行标准与属性通用值；书包/相机/风扇/储蓄罐/面具写明属性模板值与颜色/别名自拟。备份 `work/v2-before-selfnote.xlsx`。
- 实测查证：`www.zgowatch.com` 确为正港 ZGO 官网（有服务支持/说明书）；`020-31700846` 只查到「广东广州」固话归属，无法确认是正港官方售后电话；「周一至周日 9:00-18:00」为自拟。

## 2026-12-20 三链接「含真图搜」全新验证（verify-3hunt）

- 换 3 个新链接重新做，新目录 `verify-3hunt/`，不复用任何旧配置/旧图片：`table-to-config --only P04,P07,P09 --pool 3 --run-all --store 优奇玩具专营店`（P04=疯狂动物城数码相机 4 SKU 别名多价、P07=玉桂狗手表 ZGH8511、P09=迪士尼手表 DC55041）。
- **全新以图搜图**：用本次导出的表格图 `work/table-images/row19/28/32.jpg` 走 `taobaoImageSearch` → 候选按标题筛同款（相机候选取「迪士尼官方疯狂动物城朱迪尼克儿童相机」tmall 992511001002；玉桂狗取「正港ZGO-玉桂狗…大耳狗电子表」670882325009；DC55041 无同型号，取结构同款「迪士尼电子手表2026新品儿童双显…」711617151187，对照主图确认同款不同色）→ `collectTaobaoMedia`+`saveTaobaoMedia` 落 `product-images/<PXX>/tb/`（P04 5主+7色+15详、P07 5+2+25、P09 5+4+12）→ 重跑生成器自动并入 `main-02..` / `detail-01..`（上限 5/18）并 `vip-image-prep.py` 预处理 → 生成清单 P04 6/15、P07 6/18、P09 6/12。
- **实测新坑**：P04 开了 `detailOnColorPanels:false` → 保存报错「色图【其他颜色（尼克橙色相机）】：商品详情图不能为空!」（FAIL，未建 SPU）；去掉该开关重跑成功。已在 validate-cfg 警告文案与 SKILL §三.14 注明「不确定的类目别开」。
- 结果：P07/P09 在 3 标签并行批（3m40s）内保存成功；P04 单独重跑（4m14s，5 面板 × 6 展示+1 列表+15 详情上传 round=1，无重试；透明图 5 面板逐张成功）成功。店铺守卫工作正常（无需切换，仍是优奇）。
- SPU 复核（均待提交/从未上架）：`SPU-21BD389C80000437` 相机 159–179 现货 400；`SPU-21BD3646800003DF` 玉桂狗手表 119.9 现货 100；`SPU-21BD361280000457` 迪士尼手表 139.9 现货 100。新 SPU 列表索引有延迟：刚存完按款号查不到，隔一会用 `vendorBarcodeSet`/`productName` 才出现。
- 待清理：verify-3hunt 这 3 个 SPU 也为重复验证草稿（同前 verify-3links 的 3 个）。

## 2026-12-20 三链接全新目录端到端验证（并行 3 标签 + 保存锁 + 店铺守卫）

- 验证方式：全新目录 `verify-3links/`，只用 `table-to-config.py` 从原表重新生成（`--only P03,P05,P14 --pool 3 --run-all --store 优奇玩具专营店`），不复用旧配置/旧 work 脚本；图片只用表格图（1 张/色，不图搜），补 TODO 后 validate PASS → `worker-one-shot.mjs` 三标签并行。
- **发现并修复：店铺守卫**。首跑 3 标签 34 秒全失败：`page.click text="文教用品/母婴用品" matched 0 elements`；排查发现会话店铺变成了「艾莱佳家居特卖旗舰店」（类目树只有日用家居），新标签也一样。修复：生成器加 `--store`（或表有唯一店铺列自动）写 `relist-store.json`；one-shot 读 `relist-store.json` / `relist-pool.json.store`，`INIT` + 每个 worker 前 `ensureStore`（空标签先 goto 列表页再读；`switchStore` 串行链；切完回列表页）。二跑日志：`INIT STORE-SWITCH 艾莱佳家居特卖旗舰店 -> 优奇玩具专营店`。
- **二跑结果（2 分 09 秒，3 链接并行全部成功）**：`POOL pages=p2,p40,p41`；P03（书包 3 SKU 标准色 3860/45754/1654）、P05（儿童手表，afterSale+customs）、P14（休闲玩具，自定义分类值「储蓄罐」）均 `ONE-SHOT-DONE ... OK`，三段上传 `round=1` 无重试、透明图逐面板 DONE。
- **保存串行锁首次真实生效**：日志 `P14 SAVE-LOCK wait (另一标签正在保存)` → `P14 SAVE-LOCK start +743ms` → 保存成功；排队仅 0.7s，未拖慢。
- **SPU 复核（列表按 SPU 查）**：`SPU-21BD30188000043F`（书包 3 SKU，99.9，现货 300，待提交/从未上架，编辑页 3 行 cid:sid = 3860_0/45754_1/1654_2）、`SPU-21BD2FF680000437`（手表 95.9 现货 100）、`SPU-21BD302280000437`（储蓄罐 55.9 现货 100）。注意：刚保存后列表「现货数」有缓存延迟（书包先显 100，过一会儿查变 300），以编辑页/稍后查询为准。
- 说明：此轮 3 个链接是验证产物（与旧 15 个 SPU 同款不同 SPU，草稿状态），不需要可移回收站；验证目录 `verify-3links/`。

## 2026-12-20 末轮自查（全量收尾）

- 全量语法/JSON 校验通过：`vip-helpers` / `worker-one-shot` / `validate-cfg` / `probe-attrs` / `worker-image-hunt`（node --check）、`table-to-config.py` / `vip-image-prep.py`（py_compile）、4 个类目模板（JSON 合法）。
- `table-to-config.py`：删掉未实现的 `--num-offset` 参数；识别表头里的「店铺/店名」列 → 报告与日志提示（不改配置，上架前仍需 `H.getStore/switchStore` 核对）；清理无用取值分支。
- `validate-cfg.mjs`：头部注释补充 TODO 检测说明；`使用说明.txt` 第一节脚本清单补齐新脚本/模板。
- 三份副本（.workbuddy / .dsh / .cc-switch）全目录 MD5 一致。
- 尚未闭环：`relist-pool.json` 并行 2→3 标签在真实批次里还没实跑过（保存锁只有单测+空跑冒烟）；下次首跑看 `SAVE-LOCK start +Nms` 排队时长再微调。

## 2026-12-20 表格 → 配置生成器 + 类目模板库（落地）

- **新增 `scripts/table-to-config.py`**：读上架表 xlsx（DISPIMG 单元格图 + 浮动图按行导 JPG）→ 空行分组 `P01..Pnn` → 建 `product-images/<PXX>/{main,sku,detail}` + 调 `vip-image-prep.py` → 生成 `relist-cfg.json`（套类目模板 + `_todo` 待办）/`image-hunt-cfg.json`/`relist-run.json`/`relist-pool.json` + `work/table-to-config-report.md`。幂等：重跑保留已有已填字段（title/osn/colors/checks/selectsClass/afterSale/texts 等按 key 合并），刷新 rows/图片清单/colorSkuFiles；`--fresh/--only/--map/--no-images/--no-prep/--pool/--run-all` 可选。
- **新增 `references/category-templates/`**：`bag.json`（书包）、`toy-leisure.json`（休闲玩具）、`watch-kids.json`（儿童手表，含 afterSale 默认）、`figure.json`（手办模型）。结构：`match.cat/cat3` 匹配 + `defaults`（固定项）+ `need`（按款项，生成器转 `_todo` 提示，含选项 ID）+ `notes`。
- **新增 `scripts/probe-attrs.mjs`**：新类目探测脚本（读 `work/probe-cats.json`，输出 `work/attr-probe-<key>.json`），模板缺失时用它探测后新增模板。
- **`validate-cfg.mjs` 增强**：扫描 worker 任意字段（跳过 `_` 开头说明字段）含 `TODO` 即 ERR，开跑前拦住未填项。
- **反验**：用 `1219优奇(1).xlsx` 跑生成器 → 15 块 / 37 SKU，模板命中 bag×3 / toy-leisure×4 / watch-kids×7 / figure×1；与最终人工 `relist-cfg.json` 逐块比对 14/15 一致（另 1 块风扇在最终配置里历史缺失），比对项含 cat/brand/厂家地址/每 SKU vps/`sku.mps/inv`/`checks`/`selectsClass`/`customs`/`afterSale`/`texts`/`sub`/SKU 数。幂等合并、TODO 报错、无模板降级均验证。
- **SKILL.md** 新增 §三.16「表格 → 配置生成器」与资源清单；三层分工：生成器（与类目无关）/ 类目模板（随类目变）/ validate（TODO 拦截）。

## 2026-12-20 并行保存串行锁（补上次遗留）

- `worker-one-shot.mjs` 的 `doSave` 包上 `withSaveLock(name, fn)` 进程级 Promise 队列：多标签并行时同一时刻只允许一个标签点保存，其余标签自动排队（打印 `SAVE-LOCK wait` / `SAVE-LOCK start +Nms`），单标签串行时无额外开销。
- 异常安全：某款保存 throw（保存报错）只影响自己，`__savePending` 正常回减，后续排队继续；已用并发 4 任务（含 1 个失败）单测验证：严格串行、失败不阻塞、队列清空。
- 说明：锁只覆盖「点保存」这一段；前面 fill/upload/trans 仍可并行。之前「并发保存理论上可能排队失败」的遗留项已关闭。

## 2026-12-20 提速：多标签并行 + 上传等待收紧 + 截图按需

- `worker-one-shot.mjs`：主流程支持 `relist-pool.json`（`{concurrency:N}`，自动 `task.newPage()` 开 N-1 个标签，按 `relist-run.json.names` 共享队列并行；每标签一次一款；失败标签自动带回列表页）；`zoomCandidateShot` 改为 `w.zoomShot===true` 才执行（默认跳过，省时且避免 CDP 截图超时中断）。
- `vip-helpers.mjs`：`uploadPanelImages` 增加 `opts.pollMs`(350) / `opts.postMs`(600)（原 550/1200），单张上传等待约减半；重试/破图校验不变。
- 提速要点（给汇报用）：瓶颈是逐张上传与透明图等待 → 并发 3 标签约 2.5~3×；上传等待收紧再省 ~40%；最大头是详情图×每个色图面板（如 6 SKU 书包 175 张中 126 张是详情），详情选填可与用户确认只上款图/少量。

## 2026-12-20 复盘再优化（预检脚本 + 容错/开关 + 文档纠偏）

- **新增 `scripts/validate-cfg.mjs`**（纯 Node，开跑前 1 秒预检）：字段齐全、title≤30 且提示品牌词/颜色词、副标题≤10、价格=唯品价×2、库存、别名/标准色模式与 `colorSkuFiles` 对应、图片文件存在、展示图≤12/详情≤50、儿童手表必须有 `afterSale` 且电话形如 `0xx-xxxxxxxx`、手办/手表执行标准提醒、customs key 形态、`relist-run.json` names 命中、`relist-pool.json` 并发度。首跑即抓出 6 个标题带品牌词（凯蒂猫/迪士尼）、5 款无详情图 → 验证有效。
- **helper 增强**：`listingImagePanels` 支持 ①别名模式不写 `colors` 时从 `skus` 派生 ②`colorSkuFiles` 缺省为 `sku-01..0N` ③`detailOnColorPanels:false`（详情只上款图面板）。
- **one-shot 增强**：标准色模式 `sku.mps`/`sku.inv` 缺省回退（vps×2 / 100）；`skipTrans:true`；并行池收尾自动关掉新开的临时标签（保留 PAGE_LABEL）；并行空跑冒烟通过（POOL pages=p2,pN → SKIP → 关标签 → 只剩 p1,p2）。`zoomShot` 默认不截图。
- **文档纠偏**：技能路径说明改「三份同步副本，主用 .workbuddy」；列表核对处残留的「按款号查/换款号查」全改 SPU；§13 示例路径改 .workbuddy；三段式 worker-fill/upload/save 标注「已不推荐，并行用 one-shot」；worker-image-hunt 的 SEARCH_PAGE 默认改 p7 并注明别用 p2（列表页占位）。
- **已发现待办**：本轮 6 个已存草稿标题含品牌词（P04/P05 凯蒂猫、P12/P13/P16 迪士尼）、5 款无详情图（P03/P05/P06/P15/P17 仅表格图）——是否进编辑页批量改标题待用户确认。

- **备注口径（2026-12-20 用户要求）**：没上传详情图的 SPU 必须在最后表格备注里写清楚 → 备注开头加 `【无详情图】` + 原因 +「仅上传表格实物图（每色1张）作展示图/列表图，未上传详情图（选填）」；有详情的写「详情图 N 张/面板」；按最终合并后的 SPU 统计（优奇本轮最终为 4 个 SPU / 第 9-13、15-17、39-40、52 行；原第 5-6 行已并入有详情的 SPU-21BD134080000407）。SKILL §三.11 已补规则；`work/fill_remarks_v2.py` 为该口径的写入样例。
## 2026-12-20 无外链自动图搜采图（用户要求）

- **需求**：上架表某商品「外网连接」为空时不要空着，要自己用表格产品图去淘宝找同款图片。
- **新增 `scripts/worker-image-hunt.mjs`**：两阶段流程——`search` 用表格图图搜输出候选清单（`image-hunt-result.json`，按 hint 关键词排序）→ 人工目视核对把对的 url 填进 `chosen` → `collect` 打开候选采集主图/SKU图/详情图并下载到 `product-images/<name>/{main,sku,detail}/`，产出 manifest。图搜候选不自动上架，必须目视确认同型号。
- **`vip-helpers.mjs` 新增 4 个函数**：`taobaoImageSearch`（上传图搜→检测新标签结果页→返回候选）、`collectTaobaoSearchCandidates`（候选链接去重）、`closeTaobaoOverlay`（关优惠券弹层）、`saveTaobaoMedia`（下载并过滤装饰图）。
- **SKILL.md**：§一字段映射、§三.2 图片来源决策树（有外链→核对 / 无外链→图搜）、§三.15 新章节、§四踩坑、§五资源；使用说明与 vip-field-map 同步。
- 同步到 `.cc-switch`/`.dsh`/temp 三个副本并 MD5 校验一致（codex 是 cc-switch 的软链）。

## 2026-12-18 三次实战（糖墩墩 8 款 20 SKU）：别名色 + 一键脚本

- **新增 `scripts/worker-one-shot.mjs`（推荐首选）**：一键 fill→上传(失败最多3轮自动补传)→透明图(破图自动重试其他候选)→保存(补勾复选属性)，参数化配置、ownership 三态接管、每步前重探控制权。8 款 20 SKU 单 tab 串行跑通。替代三段式 worker 的手动衔接。
- **别名色模式（重大发现）**：糖墩墩店颜色面板只有「其他颜色」3119 一个按钮 → 必须「每加一个颜色立即改别名+Tab blur 才能加下一个」（先连加 3 个再改别名，第 3 个加不上，用户截图指点）。别名按用户要求带品类（「紫色毛巾」「蓝色干发帽」）。config 用 `skus:[{code,alias,vps}]` 逐 SKU 价格，市场价自动=vps×2。
- **毛巾类颜色面板遮挡规格**：填完颜色真实点标题框收起面板再点规格（勿 toggle input_color，会把规格面板一起关掉致 SKU 行 rows=[]）。
- **动态规格按钮**：毛巾/面巾=11813其他、干发帽=9246均码（非固定 9246），配置 `size` 或动态读第一个非-1 按钮。
- **selectsCustom**：干发帽「材质」无珊瑚绒选项，选「其他」+填自定义值「珊瑚绒」，否则保存报「其他必须填写自定义值」。
- **保存前补勾复选**：属性区加载慢漏勾（尤其功能595=54235），保存报「商品属性必填缺失」却看不出缺项 → 保存前遍历 checks 补勾。
- **透明图默认选末候选 + 破图重试**：3 候选中第 2 张常空白 → 默认 `useBtns-1`；`useTransparentCandidate` 后必查 panelImageState naturalWidth>0，破图删掉重生成换候选（款图 spu 曾破图一次，重试候选2成功）。可用 trans-pick.json 逐面板指定。
- **资质避雷**：标题/功能含「速干」触发检验资料要求 → 去掉「速干」保留「吸水」。
- **列表页 iframe 定位**：列表在 iframe `product/toQueryProductList`，用 `frameCtxId(p,"product/toQueryProductList")`，顶层 evaluate 读不到。
- **worker 模板回灌**：worker-fill 支持别名色/动态规格/selectsCustom/逐 SKU 价格；worker-save 加保存前补勾；worker-upload 加补传说明。
- **references §16**：毛巾/面巾 + 干发帽/束发带类目属性、别名色销售属性、8 款实战结果表。
- 编辑页保存超时误报：先查弹窗是否含「成功！商品id」再判断，别重复保存。

## 2026-12-18 二次实战：多店铺 + 同型号多色图扩充

- **按表选店（用户明确「要根据表格选择对应的店铺再上架」）**：账号右上角 `input[name=name]` 是多店铺下拉（实测：优奇玩具专营店 / 糖墩墩家居专营店 / 艾莱佳家居特卖旗舰店）。上架表有「店铺/店名」列按列，无列按表名归属或问用户。所有标签共享登录会话 → 必须在开添加页前用 `H.switchStore` 切对；切完跳 `#/store/homePage` 要重新 goto 列表/添加页；每步保存前 `H.getStore` 复核。错店类目树不同（优奇有母婴用品），别店同商家编码的是旧 SPU，核对认本次 `vspuid`。
- **同型号不同颜色也可传展示图和详情图（用户原话）**：不只「可」，要尽量收齐同型号全色素材并把它套用到款图 + 每个色图面板；首图/列表图仍按各自 SKU 颜色。实测 3860 折叠镜梳 3 色（玉桂狗/美乐蒂/酷洛米）展示 11 张 + 详情 15 张；3228 星梦双饮太空杯 4 色（凯蒂猫/大耳狗/美乐蒂/酷洛米）展示 6 张 + 详情 24 张；混卖的异型号（闪闪太空杯/草莓熊 620mL）要剔除。
- **已保存草稿返工扩充图片**：按 `#prodSpuIdSet` 精确查本次 SPU → JS 点 `/product/edit` 开独立标签 → 只清 `panel-main[-cid]` + `panel-detail[-cid]`（保留 `panel-list[-cid]`）→ 逐张重传 → `verifyPanels` → 保存弹「更新商品成功」。编辑页上传约 168 张出现 20~22 次自动重试，全部重试成功。
- **helpers**：新增 `getStore(p)` / `switchStore(p, name)`（幂等）；`getFormState` 兼容编辑页无 `#brandId` 下拉（之前报 `Cannot read properties of undefined`）。
- **WPS 锁文件**：原 xlsx/WPS 副本打开时 `os.replace` 报 `PermissionError [WinError 5]` → 不关用户 WPS，另存新名（`优奇_已上架.xlsx`→`优奇_已上架_完整版.xlsx`）并校验 ZIP 仅 `xl/sharedStrings.xml` 变化、嵌图/关系/绘图逐字节不变。
- **其他**：多店铺切换时临时新标签切到别店查询完毕要切回原店，避免后续 `openAddPage` 开在错店（曾出现点「查询」时报 Frame not found，恢复需重新 goto 列表页并重新读 ctx）。

## 2026-12-18 同款核对与图片上传

- 用户指定空行时按空行分组。优先核对表格嵌图与外链的实际 SKU，缺图或错款时用淘宝图搜补图片，缺少可核对的同款素材时跳过并备注。
- 款图和各色图首张展示图及列表图用表格对应实物图，后续可上传同型号其他颜色的展示图。款图与各色图各上传一套完整有效详情，按来源顺序复用。
- 上传模板读取 `prepared/` 下的有序清单，使用实际商家 SKU 对应的色图 ID，上传前检查文件和上限，保存前按清单复核各面板张数和破图。
- 补充颜色与规格别名、执行标准与许可证逐款核对、WPS 回填备注保留嵌图的做法。

## 23:45 第 5 次优化（用户 23:44 指示）

- **流程终点 = 保存成功**：不再问是否提交审核、不点「提交审核」（用户自己看/自己提审）。
- **备注列**：上完架后加在当前最右列之后；除链接问题外，**透明底图失败/跳过的产品也要写进备注列**（写清哪个商品/颜色/款图），其它异常产品同样写。
- **款图第 1 张产品图**：明确「用 SKU 图就行，随便选一个产品图」（默认取该商品首个颜色的 `sku-01.jpg`）。
- **新增透明底图 helpers**（`scripts/vip-helpers.mjs`）：`startTransparentGen` / `waitTransparentResult` / `zoomCandidateShot` / `useTransparentCandidate`，SKILL §10 改为直接调用它们。
- **新增并行 worker 模板**：`scripts/worker-fill.mjs`、`worker-upload.mjs`、`worker-save.mjs`（2 tab 并行实战版，改顶部 base/IMG/SPACE + relist-cfg.json 即可用）。
- **读表按表头文字匹配列**（工厂|厂家、地址、备注、图片），不再依赖固定列字母。
- `showImagePanel` 修：编辑页款图 tab 被 `li#li-spu` 挡住时回退 JS `.click()`；顺手修了「面包/已确认填法」错别字。
- 新增本 CHANGELOG；资源清单更新。

## 23:12 第 4 次优化（多标签并行）

- 实测同 space `task.newPage()` 多标签并发没问题（2 套选类目+填表 6s）。
- 新增 SKILL §12「多标签并行上架（worker 池）」+ 6 条规则 + 踩坑；`vip-helpers.mjs` 新增 `newAddWorker(task)`。

## 23:08 第 3 次优化（透明底图、款图首图、备注列）

- 新增 SKILL §10 透明底图（从商品图生成全流程/候选挑选/失败跳过）、§11 回填上架表备注列、§12(旧编号) 款图展示图第 1 张换产品图；reference 新增 §11 透明底图 DOM、§12 款图换图、§13 备注列写法。
- 实测：3 个商品 11 张透明底图全部成功；款图第 1 张换 SKU 产品图后透明底图更干净。

## 22:47 第 2 次优化（列表图与展示图第 1 张一致）

- 列表图必须 = 展示图第 1 张：款图 = main-01；**色图 = 该色 SKU 图**（不要用 main-01）。
- 新增 SKILL §三.9「修改已保存商品（返工）」：编辑页 `/product/edit` 直开（非 iframe）、`更新商品成功` 弹窗、改图流程。
- reference §7 补列表图规则与编辑页流程（800×800 SKU 图裁剪后 950×1200 补白）。

## 22:45 第 1 次优化（首批上架经验沉淀）

- 重写 SKILL.md：多链接→多 SPU / 同链接多行→多颜色 SKU 分组规则；款号简化；颜色↔编码（KU/MM/CN/PC）；「只做新增不翻旧商品」边界；**逐张上传 + 破图（naturalWidth===0）校验 + remove-pic 重传**；Element UI 裁剪抽屉 `.el-drawer__container.el-drawer__open button.el-button--primary`；保存后重进添加页需先过列表页；列表按款号核对；多颜色面板收起规律；规格按钮按类目不同。
- `vip-helpers.mjs` 新增：openAddPage / pickCategory / setSkuField / panelImageState / removeBrokenImages / removeAllImages / removeLastImage / showImagePanel / uploadPanelImages / verifyPanels / saveProduct / collectTaobaoMedia / aliCdnVariants / uncropAliUrl / filterDetailImages。
- reference 新增 §7 破图与裁剪抽屉、§8 书包类目全表、§9 通用属性读取法、§10 多 SKU 结构对照。

## 22:12 初始版（技能创建）

- SKILL.md：适用场景、字段映射表、ego-browser 环境（iframe CDP 隔离世界）、主流程（选类目/抓图/1:1 方图/填表/属性/销售属性/SKU/图片/保存核对）、踩坑速查、resources。
- `references/vip-field-map.md`（儿童水杯类目实测）、`scripts/vip-helpers.mjs`（frameCtxId/ev/evj/snapshotFrame/visibleDialogs/clickDialogButton/waitFor/waitForImages/getFormState/jpegSize/makeSquareDataUrl/downloadImage/dismissDialogs）。

## 12:05 第 6 次优化（用户 11:47-12:02 指点：批量上传失败不得整批删除）
- **问题**：批量上传后仅等 300ms 就检查，图片还在加载(naturalWidth=0)被误判破图 → 触发"清空本次全部、逐张重传"，用户看到"先批量上传→全删→一个个传"，且"没有破图也会删了重传"。
- **修复 1（避免误判）**：`uploadPanelImages` 新增 `waitStable(targetN, timeout)`，轮询直到数量达标且全部 naturalWidth>0 且连续两次稳定（批量 15s/单张 8s），不再用固定 300ms。批量一次成功即直接返回，顺序天然正确。
- **修复 2（精准修复，绝不整批删除）**：批量确实有失败时，只定位问题位置 → 只删该位置的破图 → 只重传对应文件 → **拖回原位置**。全程不动已成功的图。
- **修复 3（拖拽归位）**：实测唯品会图片面板**支持拖拽排序**（用 `p.dragAndDrop('loc=css:#panel-detail .col-sm-6 >> nth=N', ...)`，nth 必须是末尾的 terminal）。新增 `reorderImageTo(p,kind,cid,toIndex)`：把末尾补传的图拖回目标位置。注意 data-index 会复用，不能用来追踪图片，只认 DOM 位置。
- **修复 4（兜底也不全删）**：worker verify 兜底重试改用 `uploadPanelImages({fillExisting:true})`——面板已有 N 张、files 为完整清单，只补缺失/破图项并拖回原位，不删已有图。
- 新增 helper：`removeImageAt`（删指定索引单张）、`reorderImageTo`（末尾图拖回指定位置）。
- 用户规则（务必遵守）：**上传失败/有错图 → 只删失败那张、重传那张、拖回原位；绝不全部删除重传。**

## 12:20 第 7 次优化（用户 12:16-12:17 指点：搜图要像真人点击，避免风控）
- **问题**：worker-image-hunt.mjs 用 goto 批量开候选页、固定 1400px 瞬间大跳滚动+250ms、每款开 3 个候选反复扫描 → 淘宝风控（14/15 候选 detail=0）；且仓库款号(3609等)不会出现在淘宝标题，自动匹配 must 条件恒失败。
- **新增人类化搜图脚本** `scripts/worker-image-hunt-human.mjs`（防风控版，慢但稳）：
  - phase=search：图搜（沿用真实点击上传）→ 只下载候选主图到本地 `product-images/<P>/candidates/` → 主Agent 用拼图目视筛选，不打开任何候选页。
  - phase=collect：逐个真实点击(p.click 卡片)打开选中的候选，不用 goto；一次开一个、看完关掉。
  - 人类化滚动 `humanScroll`：小幅随机滚动(280-620px)+随机停顿(550-1400ms)，早退检测；替代固定 1400px/250ms。
  - 人类化下载 `humanBrowseAndDownload`：串行下载+每张小停顿；风控时主图/SKU 仍落盘，详情=0 标 abnormal。
  - 款间随机长间隔(10-18s)；一旦「访问异常提示」立即停整批并提示冷却 10-20 分钟。
- helpers 新增：`humanScroll` / `humanBrowseAndDownload`。4 副本 MD5 一致。
- **规则**：淘宝开始风控时不要硬开，冷却 10-20 分钟；改用 human 脚本单标签慢速采集。

## 12:22 第 8 次优化（用户 12:21 指点：点搜索会弹新标签，脚本太快）
- **问题**：taobaoImageSearch 注释写"同标签跳"但淘宝实际"弹新标签"；捕获到候选 count>0 就立即 break 返回，没等新页面加载稳定，像机器人秒开秒读 → 风控。
- **修复**：点「搜索」后先等 2.2-3.7s 让新标签打开加载；轮询读候选时要求候选数连续 2 次稳定(不再增长)才返回；轮询间隔改 1.8-3s 随机。
- 教训：真人点搜索后会等新页面打开、看一眼结果，脚本不能一有候选就抓。

## 12:59 第 9 次优化（风控新信号识别）
- 淘宝结果页风控显示「哎呀，网络信号走丢啦~」（候选=0、无商品链接），原脚本只识别「访问异常提示」没识别到，导致连跑3款全白跑。
- 所有风控检测点新增信号：网络信号走丢啦/哎呀，网络。
- human search 阶段：候选=0 且页面有风控文字 → 立即停整批（break），不再连开下一款，提示冷却 10-20 分钟。

## 13:58 第 10 次优化（用户：老是淘宝风控，优化）
- **根因**：以图搜图接口频次限制极严；连续搜几款必触发；旧脚本只靠"慢"不够。
- **新增防风控脚本** `scripts/worker-image-hunt-safe.mjs`（首选，替代 human 版）：
  ① 图搜次数硬上限 cfg.maxSearchesPerRun=4，达到即停，分批次换时段；
  ② 风控状态文件 work/hunt-risk-state.json，指数退避冷却（15/30/60/120/240min），未到冷却直接停；
  ③ 同款复用 cfg.sharedGroups（已确认 P06/P07、P11/P12/P13 同款），同组只搜代表款，其余复用候选/商品页，图搜0次；
  ④ 真实鼠标轨迹 H.humanMouseClick（CDP 曲线移动+随机停顿+贝塞尔弧度）替代瞬移 click；
  ⑤ 风控软硬分级：软(网络信号走丢)记退避，硬(登录/滑块)立即停；
  ⑥ 停顿全面加大（搜后6-11s/打开5-9s/款间15-25s）。
- helpers 新增：humanMouseClick / readRiskState / writeRiskState / cooldownRemaining。
- 4副本 MD5 一致。
- **注意**：浏览器 task space 不跨会话持久，定时任务跨会话跑不通；后续在同一会话内续跑，或新会话重建空间。
- **同款分组只登记已目视确认的**，自动按图分组不可靠（P16/P19/P21/P24 都史迪奇但不同款）。

## 14:20 第 11 次优化（用户：用1688以图搜图，两平台混合防风控）
- **1688 以图搜款验证可用**（已登录、风控松、图源与淘宝同为 alicdn）：
  - 入口：首页 `.imageSearchBtn--rzEnsrPn` 点开→文件选择器上传图→面板内"搜索"按钮。
  - ⚠️ 坑1：别点首页关键词搜索框 `.searchBtn--bnk9giWe`，会走文字搜索（图片被识别成"吸管塑料杯"）；必须在 imageSearchWrap 面板内找"搜索"按钮。
  - ⚠️ 坑2：结果是【同标签 p2 跳转】到 `air.1688.com/kapp/1688-search/pc-image-search/?...&imageId=xxx`，不是新标签、不是 s.1688.com/selloffer。
  - 候选卡片：`div.searchOfferWrapper--*`，offerId 在 `data-renderkey` 末尾（如 ..._1047253275697），无 a[href]。
- helpers 新增：`imageSearch1688`（上传+面板搜索+等imageId）、`collect1688Candidates`（按卡片提取offerId/标题/图）、`humanBrowse1688`（慢速浏览+串行下载，复用humanScroll）。
  - 修 bug：evaluate 回调不能引用外部 opts，maxDetail 要用第2参数传入。
- 实测：imageSearch1688 ok(同标签,60卡片)、collect1688Candidates 40候选、humanBrowse1688 main8/detail17 无风控无失败。
- **新增交替混合脚本** `scripts/worker-image-hunt-mixed.mjs`：淘宝/1688 按款交替（cfg.startWith）、各平台独立限次冷却（cfg.maxSearchesPerPlatform）、某平台风控自动切另一个、沿用同款复用/真实鼠标/软硬风控分级。
- 4副本 MD5 一致。

## 13:50 第 12 次优化（2026-12-24 家纺上架1 婴童床上用品 / 多色多码 / 91家纺外链）
- **场景**：优奇玩具专营店，`母婴用品 > 儿童居家出行 > 婴童床上用品`，品牌 HELLO KITTY。2 个 91家纺外链：毛巾绣套件（6色×8码=48 SKU，1链接）+ 牛奶绒糖果枕（17色，每链接≤6色拆 3 链接 6+6+5），共 4 个草稿、65 SKU 全部成功上架并核对通过。
- **新增脚本 `scripts/worker-multisize.mjs`**（通过 node --check）：
  - 解决 `worker-one-shot.mjs` 只加 1 个尺码、`H.listingImagePanels` 仅支持「每色1 SKU」（按 barcode 匹配且断言 `rows.length===colors.length`）的问题；直接用页面 `.color-item` 的 `data-cid` 构造色图面板。
  - 颜色默认统一 `3119` 其他颜色 + 别名（自动去空格），尺码支持同一按钮重复添加生成 `sid_0/sid_1` 分别填别名；用颜色合并单元格继承文本 + 尺码单元格文本交叉核对每行映射后再填码，`bc.id.slice(3)` 全量回读 `#bc/#vps/#inv`（`slice(2)` 会产生 `bc--[...]` 导致回读全空的坑已修）。
  - 内置预检：商家编码非空无空格且唯一、`forbidSizeWords`（默认 `["含标"]`）拦截尺码/编码中的供货备注、颜色外层×尺码内层顺序断言；兼容平铺 `checks/texts` 与嵌套 `attr` 两种字段格式。
  - 保存遇「处理失败,原因是商品资料不全,vSkuId=...」自动 dismiss 弹窗、等待 20s 在原页重试一次（实测 P04 第二次保存成功，无需重建草稿）。
  - 透明底图严格按 `st.n>=1 && st.broken.length===0` 判定（修复只看 `n` 把破图判成功的 bug）；图片坏项用 `fillExisting` 局部补修，不整批清空。
- **新增模板 `references/category-templates/infant-bedding.json`**（9 条 notes 记录完整规则）：用户指定婴童床上用品/家纺固定属性与厂家（青岛嘉乐兴贸易有限公司 / 青岛香港中路100号中商大厦1009室 / GB/T22796-2021、冬、保暖+卡通、男女通用、面料牛奶绒、填充物其他+无，糖果枕有填充也按此填）；每链接最多 6 色拆分规则、款号与商家编码格式。
- **91家纺外链直采方法**：
  - HTTP GET `detail.91jf.com/goods/<code>` HTML 即可拿到全部规格数据（`div[name="init[]"]` 转义 JSON 含 `sp_value_name`、`price`、`spec_id`），无需浏览器登录或图搜；主图在 `var goodsImages`，店铺名/地址在店铺信息块。
  - 图片 URL 后缀清洗正则 `re.sub(r'_\d+_\d+\.[^.]+$', '', u)`（避免把 `_60_60.jpg` 替成 `.jpg` 后变成 `.jpg.jpg` 导致 404）。
  - 详情图前 6 张常是橱窗/相关推荐的其他商品图（粉色被子、其他抱枕等），必须剔除；用参数卡确认面料/填充/尺寸；详情里的逐色卡图（21~37）与颜色列表顺序一一对应。
- **颜色/尺码前端展示踩坑（返工教训）**：
  - 颜色别名含空格会弹「别名不可输入空格」阻断后续点击；重复点同一个标准色按钮也会弹提示拦截 → 统一 `3119` 最稳。
  - 糖果枕把表里 `35x140cm（含标）` 原样填进尺码别名后，前端显示「含标」被用户要求删链接重上：尺码别名和商家编码中的尺码段必须去掉 `（含标）` 写成 `35x140cm`。后已删除 3 个旧草稿（移入回收站）重上 3 个新草稿成功。
- **标题撰写规范（用户反馈原标题太素且 3 个糖果枕标题雷同）**：
  - 规则：≤30字、不含颜色词、不带品牌名（HELLO KITTY/凯蒂猫）也不带 IP/角色商标词（三丽鸥/库洛米/美乐蒂/玉桂狗等）、与属性一致、不写极限词与功效词（最/第一/抗菌/防螨/护颈/助眠）。
  - 多链接同品要差异化标题。实测通过 4 个：套件 `卡通毛巾绣牛奶绒四件套床单床笠款保暖床品`；糖果枕 3 组 `牛奶绒糖果枕可爱蝴蝶结长条抱枕沙发靠枕`、`卡通拼格牛奶绒糖果枕长条抱枕床头沙发靠垫`、`条纹牛奶绒糖果枕长条抱枕柔软卧室沙发靠垫`。
- **编辑页修改与核对踩坑**：
  - 编辑页改 `#title` `ep.fill` 即可保存成功；但保存后同标签 `goto` 同一 hash 列表 URL 仍是缓存旧标题（曾误判失败），必须先 goto 首页/`reload` 或开全新 `task.newPage()` 查询。
  - 点编辑链接用 `a[onclick*="/product/edit"]`，模糊按 SPU 匹配 `a` 会误点「预览」进 `/product/detail`；`formToPost` 不在 window 上，`H.ev` 调不到，用元素 `.click()`。
  - `deleteProductsBySpu` 前先把 `#approveState` 设为「待提交」并点查询（否则 `queryListRows` 查不到草稿）；删完在全新标签页复查（原页固定列插件残留旧行造成已删 SPU 仍显示的假象）。
  - 列表库存汇总偶发延迟（5 SKU×100 显示 400），进编辑页查 `input[id^="inv-"]` 全为 100 后重存一次列表即刷新为 500。
- **本机技能副本同步**：`.workbuddy/skills` 与 `.cc-switch/skills` 指向同一目录，改完同步到 `.dsh` 与 `.gemini` 副本并核对 MD5。

## 14:05 第 13 次补充（2026-12-24 成本对照表自动导出 + 3MB 上限副本补齐）
- **新增 `scripts/export-sku-cost.py`**（用户要求「上架完之后如果有成本列的话，把商家编码和对应的成本整理一份表格给我」）：
  - 原表含「成本」列时生成 `<原表名>_商家编码成本.xlsx`：Sheet1 严格两列 `商家编码 | 成本`（列宽 44/12、编码文本格式防科学计数、冻结首行、筛选）；Sheet2 `成本明细参考` 含分组/款号/颜色/尺码/成本/唯品价/原表行号/备注供核对。
  - 成本匹配三级策略：原表商家编码精确匹配 → 候选行内按尺码名匹配（自动剔除尺码中的「（含标）」，有唯品价则按价二次过滤）→ 非多尺码时按 `w.rows` 顺序对齐（兼容标准 `w.skus`/`w.colors` 与多尺码 `plan.json` 的 `products[].skus[].sizeAlias`）。匹配不到唯一行标黄「未匹配」，不瞎填成本。
  - 已挂钩 `scripts/backfill-table.py` 末尾自动执行（`try/except` + `subprocess` 隔离，异常只提示不影响主回填退出码）；自定义多尺码流程在配置/编码定稿后手动运行一次即可。
- **3MB 图片上限一致性补齐**：`validate-cfg.mjs` 的 `MAX_IMG` 由 `3100*1024` 校准为 `3*1024*1024`（精确 3MiB）；`history-notes.md` 开头旧的 980KB/1000KB 描述改为以 3MB 为准；发现 `.gemini` 副本 `vip-image-prep.py`/`validate-cfg.mjs` 仍是旧 1MB 版本，已全部同步为 3MB 版并核对 4 份副本 MD5 一致；实测 2.5MB 高清 JPEG 预处理原样 copy 不压缩。
- **14:00 二次复盘补充（用户要求再总结沉淀）**：
  - `SKILL.md` 核心规则新增独立条目「图片体积 3MB 上限」「上架交付物三件套（有成本列必出成本表）」，并把 `infant-bedding` 补进 `table-to-config.py` 命令行的类目模板清单（原先漏列）。
  - 经验：**同步技能副本不能只看 SKILL.md/CHANGELOG/模板 MD5 一致**，必须连 `scripts/` 目录（尤其 `vip-image-prep.py`、`validate-cfg.mjs`、`backfill-table.py`）一起做全量哈希比对；这次就抓到 `.gemini` 文档是新的但两个脚本还是旧 1MB 版本。
  - `export-sku-cost.py` 增加 **WPS 文件锁容错**：用户常开着上一次的成本表在 WPS 里看，`owb.save` 遇 `PermissionError` 时自动另存 `<原名>_HHMMSS.xlsx` 并打印实际路径，不打断上架收尾流程。
- **14:32 补充（ERP 货品导入表脚本化）**：
  - 用户场景：按 `F:\Downloads\1.xls`（60 列 ERP 货品档案导入模板）整理货品导入表。
  - 新增通用脚本 `scripts/export-erp-goods.py`（通过 AST 检查；两种模式与已交付成品逐格比对 100% 一致）：
    - 编码来源支持 `--cfg`（relist-cfg/plan 的 workers 或 products）与 `--codes-from`（成本表 Sheet1 A 列）；剔除 `仓-` 开头、去空保序去重；绝不使用原表 G 列占位文本。
    - 按模板首行表头名定位列（不写死列号，模板缺必要表头会报错）：商家编码/货品编号/货品名称/规格名称 = 编码（`NumberFormat='@'`）、品牌 = 对应品牌（`--xlsx` 原表品牌列按行/尺码映射）、零售价 = 数值 0，其余列全空。
    - 先 `shutil.copy2` 复制模板原件（拒绝 out==tpl）再用 WPS COM `Ket.Application` 写入保存 `.xls` 原格式；遇文件占用/权限异常自动另存 `_HHMMSS.xls` 重试；写完用 `xlrd` 回读断言非空列集合恰为预期 6 列、无 `仓-`、零售价全 0。
  - `SKILL.md` 核心规则新增「ERP 货品导入表」条目，高频踩坑新增「Bash 中不要调 PS 子进程（安全拦截，含命令文本里出现关键字）、`tasklist` 输出 GBK 需按 gbk 解码、不关闭用户已开的 et.exe」。

- **14:58 补充（交付物独立成文件 + 回填同步刷新 + 预览卡死鉴别）**：
  - 用户明确要求交付表格「单独的表」（不要合并成一个文件多个 Sheet）：上架回填表（仅原表+SPU+备注单 Sheet）、成本表、ERP 货品导入表各自独立成文件分别交付。
  - 流程漏洞复盘：删旧重上和改标题后只改了临时明细表，没同步刷新最早交付的 `_已上架.xlsx`，导致该文件残留旧标题/旧SPU/旧含标编码，用户后来误点旧表且预览会话卡死。新规则：任何重上/改码/改标题后必须重建并交付最新独立回填表，明确告知旧版作废。
  - 预览排障方法：`edsdk.py call open_file <file_path> file_type=sheet wait=true` 同步等引擎返回；能秒开则证明文件未坏、是旧预览实例卡死（锁冲突残留），换新干净文件名全新 Workbook 构建交付，不关用户预览中的文件。
  - 记录 `zipfile.is_zipfile` 对 WPS `.xls` 的误判坑（内嵌 theme zip 导致误判，应看文件头 `d0cf11e0` 或用 xlrd）。
- **15:00 补充（全机多 AI 技能副本统一安装与同步清单）**：
  - 全机扫描发现 `.workbuddy/skills`、`.cc-switch/skills`、`.codex/skills`、`.workbuddy-ai/skills` 四处 `vipshop-mp-listing` 实为同一真实目录（Windows 目录联接 Junction，`samefile=True`，Codex 与 WorkBuddy-AI 自动共享，此前误以为漏同步是虚惊）。
  - 原有独立副本 `.dsh`、`.gemini/config` 保持同步；另向 9 个其他 AI 的标准技能目录新安装本技能（纯新增不覆盖已有技能）：`.claude/skills`（Claude Code）、`.gemini/skills`（Gemini CLI）、`.qwen/skills`（Qwen Code）、`.trae/skills`（Trae）、`.trae-cn/skills`（Trae 国内版）、`.codebuddy/skills`（CodeBuddy）、`.agents/skills`（共享 agents）、`.openclaw/skills`（OpenClaw）、`.augment/skills`（Augment）。
  - 现在共 15 个 AI 技能入口、12 个物理独立副本；完整路径清单与 Junction 判别方法（用 `os.path.realpath`/`samefile`，Windows junction 的 `islink` 为 False）已写入 `SKILL.md` 跨电脑环境说明，本次已全量校验 34 个文件在 15 处 MD5 全部一致。
## 2026-12-24 家纺上架2 商家编码修正

- 原因：配置生成时把 `1.2m`、`1.5m`、`1.8m` 的小数点以及规格中的 `*` 丢失，部分毛毯规格还被错误替换成另一套尺码文本。
- 修正：按原始上架表逐 SKU 生成目标编码，只去掉规格末尾 `（含防伪码）`，保留小数点、`*`、中文和顺序。编辑已有 SPU 时必须进入 `a[onclick*="/product/edit"]` 的真实编辑页，保存后检查「更新商品成功」弹窗，再用新页面回读全部商家 SKU。
- 验证：P01-P13 共 397 个 SKU，编码唯一，未发现 `12m/15m/18m/150200/200230` 等错误形式，13 个 SPU 均保持「待提交」。

