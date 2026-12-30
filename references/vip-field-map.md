# 唯品会商家后台新增商品 — 页面结构与字段速查

> 实测环境：2026-12（店铺「优奇玩具专营店」），类目「母婴用品 > 喂养洗护 > 儿童水杯」。
> 页面：`https://store.vip.com/index#/pos-mp/product/add`
> iframe 1：`https://pos-mp-admin.vip.com/product/add`（选类目）
> iframe 2：`https://pos-mp-admin.vip.com/product/addProduct`（商品编辑表单）
> 保存后 iframe：`https://pos-mp-admin.vip.com/product/jump/save`（空白「提交成功」页）

## 1. 选类目页（/product/add）

- 三个 `unordered_list`：点一级 → 出现二级 → 点二级 → 出现三级 → 点三级。
- 「选择的分类：母婴用品 > 喂养洗护 > 儿童水杯」出现后，点按钮 `下一步，填写资料`。
- 常用文本：一级 `母婴用品` `文教用品` `日用家居` `数码电子`；二级 `玩具` `喂养洗护` `儿童居家出行` `孕产用品`；三级 `儿童水杯` `婴童餐具` `婴童护理工具` `口水巾/饭兜` `防护手环` `婴童驱蚊/防蚊`。

## 2. 基本信息（表单 name / id）

| 字段 | 控件 | 说明 |
|---|---|---|
| 分类 | 文本 | `categoryId=391241` → 母婴用品 > 喂养洗护 > 儿童水杯 |
| 品牌 | `select[name=brandId]` | 当前店铺选项：`10001015 HELLO KITTY`、`10000363 迪士尼DISNEY`、`10030762 蜡笔小新LARBEE`（以实际下拉为准） |
| 商品名称 | `input#title` | 必填，≤30 字符，不带品牌名、不带颜色 |
| 商品款号 | `input#vendorOsn` | 必填 |
| 副标题 | `input#subTitle` | ≤10 字 |
| 产地 | `input#areaOutput` | 如 广东广州 |
| 毛重(g) | `input#grossWeight` | 选填 |
| 重量(g) | `input#weight` | 选填 |
| 长/宽/高(mm) | `#length` `#width` `#height` | 选填 |

## 3. 商品属性（儿童水杯类目，attrId: 名称 → optionId 列表）

复选控件命名：`input[name="desc-checkbox-<attrId>"][value="<optionId>"]`；选「其他」后必须填 `input#multiAttr_<attrId>_<optionId>`（placeholder「请填写自定义属性值」）。

- **分类** `attrId=60`：保温杯 36156、**其他 11070**、倒水杯 39918、水壶/水杯 40577、吸管杯 40706、学饮杯 40764、鸭嘴杯 40767、直饮杯 40915、成长训练杯 53767
- **容量** `attrId=1450`：**其他 25358**、300-399ml 45593、500ml以上 45599、200-299ml 45601、400-499ml 45603、200ml以下 45607
- **材质** `attrId=974`：**其他 11610**、不锈钢 11956、玻璃 11957、硅胶 11972、聚丙烯(pp) 13127、PPSU 18972、陶瓷 33633、Tritan 42679
- **样式** `attrId=204`：大肚杯 25716、直身杯 25712、子弹头 25713、带手柄 43564、弹盖 43565、带提绳 43566、**其他 26589**、带杯套 53776、带茶隔 53777
- **国产进口**：`select[name=desc-select]` 第 1 个（`>> nth=0`）：国产 4675、进口 4676
- **适用场景** `attrId=47`：户外 2956、运动 2960、其他 11740、家用 22282、车载 25645、**通用 25646**
- **生产/经销/进口厂家**：`input[placeholder="生产/经销/进口厂家"]`（desc-text 第 1 个）——值来自上架表「厂家」列；表里没有就问用户，不要填默认
- **厂家地址**：`input[placeholder="厂家地址"]`（desc-text 第 2 个）——同上
- **食品接触层材质** `attrId=3705`：陶瓷 70062、**塑料 85090**、**纸和纸板 85091**、金属 85092、玻璃 85093、竹木 85094、橡胶 85095、**硅橡胶 85096**、涂层/搪瓷 85097、复合材料 85098
  - 选「塑料」或「纸和纸板」→ 触发规则：`当属性【食品接触层材质】的某个属性值等于【塑料、纸和纸板】时,属性【工业产品生产许可证编号】必填`（`input[placeholder="工业产品生产许可证编号"]`）。材质选项和许可证均按对应商品资料填写，缺必填资料时记录并补齐后保存。
- **主年龄段** `attrId=209`（选填）：6-12个月 21652、1-3岁 21441、6岁以上 20612、3岁以上 20609、6个月-4岁 70966、7个月-2岁 70967、1-6岁 70974
- **内胆材质** `attrId=1495`（选填）：304 70960、316 70961、316L 70962
- **配件明细**：`input[placeholder="配件明细"]`；**执行标准-旧**：`input[placeholder="执行标准-旧"]`
- **风格**：`select[name=desc-select] >> nth=1`：卡通 5290、其他 9377、简约 162、韩式 11652、美式 11758、北欧 47932
- **送礼对象** `attrId=2972`：送儿童 50533；**送礼节日** `attrId=3466`：儿童节 58032
- **具体容量-新/旧**：`input[placeholder="具体容量-新"]`、`input[placeholder="具体容量-旧"]`
- **杯身材质** `attrId=3713`：玻璃 67395、Tritan 70963、PPSU 70964、PP 70965
- **是否含防伪标识**：`select[name=desc-select] >> nth=2`：是 52911、否 52912

> 其它类目：属性列表完全不同。先用 `ev` 读 DOM 动态取选项：
> `[...document.querySelectorAll('input[name="checkBoxAttributeId"]')].map(h => h.value + ' => ' + h.getAttribute('options'))`
> 或直接看 `label` 文本与 checkbox 的 `value`。

## 4. 销售属性 & SKU

- 颜色输入 `input#input_color`（聚焦后显示 `#panel_color` 面板，按钮 `#panel-body-color button[id="<colorId>"]`）：
  黑色 1657、白色 1651、灰色 1660、米色 3850、杏色 3851、卡其色 41122、棕色 1648、驼色 3852、咖色 3853、褐色 3856、红色 1659、粉红色 45754、酒红色 45788、橙色 1650、黄色 3859、绿色 1652、藏青色 41123、蓝色 1656、紫色 1654、肤色 27626、金色 21425、玫瑰金 21426、银色 9911、花色 3860、其他颜色 3119
- 规格输入 `input#input_size`（面板 `#panel-body-size`）：均码（F） 9246
- SKU 表 `#color-size-tbody`（每个颜色×规格一行）；`<cid>` 为 `<colorId>_<颜色序号>`，`<sid>` 为 `<sizeId>_<尺码序号>`，单色单码时是 `1651_0` / `9246_0`：
  - 商家SKU `input#bc-[1651_0]-[9246_0]`（name=`vendorBarcode`）
  - 市场价 `input#mps-[1651_0]-[9246_0]`（name=`marketPriceSku`）
  - 唯品价 `input#vps-[1651_0]-[9246_0]`（name=`vipPriceSku`）
  - 结算价 `sps-...`（隐藏列）
  - 全国仓现货数 `input#inv-[1651_0]-[9246_0]`（name=`invSku`）
  - 外网链接1/2 `input#ou1-[1651_0]-[9246_0]` / `ou2-...`（**留空**）
  - `td[name=isMultiplePrice]`（是否存在未来价）、`td[name=lessSalePrice]`（最低唯品价）：系统自动
- 表格上方另有批量填的 市场价/唯品价/全国仓现货 输入框（可不填，直接填行内）。
- 尺码表 `select[name=sizeTableId]` 默认「不使用尺码表」；城市专享 `radio[name=isCityExclusive]`（id `isNotCityExclusive`=0 否、`isCityExclusive`=1 是）默认否；分区售卖 `checkbox[name=isZoneSale]` 不勾。

## 5. 商品图片

### 款图（SPU）
- tab：`li#li-spu` / `a#panel-spu-main-link`（`a[href="#panel-spu-main"]`）
- 子 tab：`a[href="#panel-main"]`（商品展示图）、`a[href="#panel-list"]`（商品列表图）、`a[href="#panel-detail"]`（商品详情图）、`a[href="#panel-bottom"]`（透明底图）、`#panel-buy-gift`、`#panel-useInstruction`、`#panel-installInstruction`、`#panel-tagWashingMark`
- 上传控件：`input#uploadMainImage`（multiple，accept `image/jpg,image/jpeg,image/png`）、`input#uploadListImage`、`input#uploadDetailImage`、`input#uploadTransparentImage`、`#uploadUseInstructionImage`、`#uploadInstallInstructionImage`、`#uploadTagWashingMarkImage`
- 计数：展示图 `#panel-main .main-image-div img`（每个缩略图 1 个 img）、列表图 `#panel-list img`、详情图 `#panel-detail img`
- 删图：展示图每项里的 `.remove-pic`（`onclick=removePic(this)`），点击即删

### 色图（每个颜色一个 tab）
- tab：`a[href="#panel-sku-<cid>_0"]`，如 `a[href="#panel-sku-1651_0"]`
- 容器：`#panel-sku-1651_0`，子面板 `#panel-main-1651_0` / `#panel-list-1651_0` / `#panel-detail-1651_0` / `#panel-bottom-1651_0` / `#panel-tagWashingMark-1651_0`
- 上传控件：`input#uploadMainImage__1651_0`、`input#uploadListImage__1651_0`、`input#uploadDetailImage__1651_0`、`input#uploadTransparentImage__1651_0`、`input#uploadTagWashingMarkImage__1651_0`

### 图片要求（页面原文）
- 展示图：`上传图片将在商详页顶部轮播，请上传800px≤ 宽度/高度 ≤2500px，宽高比1:1的图片；单张不超过1024K；支持jpg、jpeg、png格式，最多可上传12张。大于1200*1200的图片将自动调整为1200*1200，png将自动调整为jpg。`
- 列表图：`上传图片将展现在列表页，建议图片尺寸为950 * 1200，宽度不得小于632px，高度不得小于800px；单张不超过1024K；支持jpg、jpeg格式。` 最多 1 张。
- 详情图：`请上传宽度不小于640px，高度不超过宽度3倍，不超过1024K的图片，仅支持jpg，jpeg格式。` 最多 50 张。

### 弹窗
- 上传失败/提示：jQuery UI `.ui-dialog`，按钮在 `.ui-dialog-buttonpane button`（如「确定」）；典型报错 `上传图片失败 / 上传图片的宽高比例必须是1:1，当前图片尺寸为 1440*1920`
- 列表图裁剪：正文含「编辑商品列表图」，说明文字「下图已按照建议尺寸的比例裁剪…」，按钮 `button.el-button--primary`（裁剪）、`button.el-button--default`（取消）；点击「裁剪」后 `#panel-list img` 变为 1
- 保存成功：`.ui-dialog` 文本 `新增商品成功！商品id为 <数字>`；点「确定」后 iframe 跳 `/product/jump/save`

## 6. 保存与列表

- 底部按钮：`button` 文本 `保存`、`提交审核`（ego：`loc=role:button[name="保存"]`）
- 商品列表：`https://store.vip.com/index#/pos-mp/product/toQueryProductList`，iframe 同 URL；表格列：商品信息（含 `商品编码:SPU-...`、`所属类别:...`、标题）、唯品价、现货数、审核状态（「待提交」）、商品状态（「从未上架」）、操作（预览/编辑/查看商品运营属性/商品上下架明细）
- 列表查询控件（iframe 内）：`#productName`（商品名称）、`#vendorBarcodeSet`（商家SKU，textarea 一行一个）、`#vendorOsnSet`（商品款号，textarea 一行一个）、`#prodSpuIdSet`（商品编码）；按钮 `loc=role:button[name="查询"]`。
  - 赋值方式：`ev` 设 `value` + dispatch input 事件，再 `p.click('loc=role:button[name="查询"]')`，等 4~5s 读表。
  - ⚠️ 多个编码一次查可能少回结果（实测 8 个编码 → 7 个 SPU，漏 1 个）；以「逐个款号」或单个编码查为准。商品名称模糊查新商品可能查不到（索引延迟）。
  - 查询结果行文本示例：`商品编码:SPU-21B5D1AC8000043F 所属类别:儿童水杯 儿童保温杯316不锈钢双饮吸管杯带背带便携水杯 健康度0% 59.9 400 待提交 从未上架 1970-01-01 08:00:00 ...`（现货数 = SKU 数 ×100）。
- 保存成功后：`.ui-dialog` 文本「新增商品成功！商品id为 <数字>」（商品id 是 19 位数字，如 1163695285099384832）→ 点「确定」→ iframe 跳 `/product/jump/save`。若弹「异常信息：方图尺寸不符合规格」→ 有破图/非 1:1（见 §7 破图处理）。

## 7. 图片上传：破图校验 + 裁剪抽屉（2026-12 实测）

- 面板结构：每张图是 `<div class="col-sm-6 col-md-1"><a class="thumbnail"><img src="http://a.vpimg2.com/upload/merchandise/pdcpos/...jpg"><span class="remove-pic fa fa-trash-o" onclick="removePic(this)"></span></a></div>`。
  - 删除：点对应 `.remove-pic`（无确认框）；`removePic(this)` 走 DOM 移除。
- 上传接口**偶发失败**：缩略图 URL 生成了但实际 404（`complete=true` 且 `naturalWidth===0`，页面显示破图），保存时报「异常信息：方图尺寸不符合规格」。
  - 批量 `setInputFiles`（一次 5~24 张）失败率明显高；**逐张上传**（每次 1 个文件）失败率低很多，仍偶发 → 失败就 `removeLastImage` 后重试（实测最多 4 次内成功）。
  - 保存前检查款图与各色图的展示、列表、详情面板，核对首图与列表图、计划张数及 `img.naturalWidth > 0`。破图删掉重传。
  - 全部用 `k.uploadPanelImages(p, ctx, kind, cid, files)` 处理（内部含逐张、裁剪抽屉、校验、重试、删破图）。
- 列表图裁剪抽屉（Element UI，非 jQuery UI）：
  - 容器 `.el-drawer__container.el-drawer__open`，文案含「编辑商品列表图」；按钮 `button.el-button--primary`（文本「裁剪」）、`button.el-button--default`（「取 消」）。
  - 点「裁剪」后抽屉关闭、`#panel-list img` 变 1 张（950×1200）。
  - 列表图对 800×800 的 SKU 图也适用：800×800 上传 → 裁剪后 `naturalWidth=950、naturalHeight=1200`（系统自动补白，满足宽≥632 高≥800）。
- **首图和列表图**：款图首张选表格该组内的一款实物图，色图首张选表格当前 SKU 实物图。各面板列表图使用该面板首图原文件并确认裁剪。
- **后续展示图和详情图**：按同型号核对，允许其他颜色。每个款图或色图面板最多 12 张展示图（包含首图）、50 张详情图。详情清单按来源顺序保留所有有效内容，可在款图和各色图中复用。
- **编辑已保存商品**（返工）：列表页按款号查 → 结果行 `a.btn-op[onclick*="/product/edit"][onclick*="SPU-…"]`（`ev` 里 JS `.click()`）→ 新标签 `https://pos-mp-admin.vip.com/product/edit`（独立页，非 iframe；`H.frameCtxId(ep)` 可匹配 root frame）→ 结构与添加页相同 → 改图（`showImagePanel` / `removeAllImages` / `uploadPanelImages`）→ 点保存 → 弹窗「更新商品成功！商品id为 <id>」→ 跳 `/product/jump/edit`。
- 上传后的图片尺寸：展示图传 1440 或 1920 → 平台缩为 1200×1200（`naturalWidth` 会变 1200）；列表图 950；详情图 750 宽。这些数字可作为「已成功上传」的参考。

## 8. 书包类目：文教用品 > 文具 > 儿童背包/儿童书包（2026-12 实测）

类目路径：`文教用品` → `文具` → `儿童背包/儿童书包`（`categoryName` 文本一致）。属性与儿童水杯完全不同：

### 8.1 属性（复选，`input[name="desc-checkbox-<attrId>"][value="<optionId>"]`）

| 属性(attrId) | 选项 optionId |
|---|---|
| 适用阶段 `2824` * | 幼儿 53368、小学 53369、初中 53370、高中 53371、大学 53372、成人 53373、其他 53374 |
| 功能 `595` * | 可折叠 12616、其他 13565、保护脊椎 50341、可扩展 53294、人体工学 53295 |
| 适用人群 `118` * | 小学 2082、中学 2083、高中 2084、大学 2085、幼儿 20632 |
| 适用年龄 `209` * | 本产品适合14周岁以下（含14周岁）的学生使用 85111、14周岁以上 85112、6岁-14岁 85145 |
| 选购热点 `578` | 大容量 5328、迷你 5332、多功能 5338、立体造型 20100、可折叠 20158、多间隔 20160、小巧型 20161、轻便型 20162、软体型 20165、硬体定型 20166、人体工学 20173、卡通造型 20192、可扩展 20212、带滚轮 20217、多层 20269 |
| 闭合方式 `43` | 拉链 157、其他 11064、翻盖 53555、磁吸扣 53556 |
| 材质 `974` | 牛皮 11723、PU 11594、麂皮 42634、帆布 11595、织物 18147、其他 11610、尼龙 13823、合成革 33767、超纤皮 53554 |
| 卡通形象 `339` | 迪士尼公主 2963、海绵宝宝 2964、**Hello Kitty 2965**、米奇系列 19203、冰雪奇缘 19205、史迪奇系列 19206、玩具总动员 19208、汽车总动员 19209、复仇者联盟 19210、小黄人 19215、多啦A梦 19216、超级飞侠 19217、喜羊羊 19218、熊出没 19219、巧虎/早教动画 19220、阿狸系列 19221、变形金刚 19222、高达 19223、迪士尼系列 43799、可爱造型 48451、史努比 48452、日韩卡通 48453、欧美卡通 48454、国产卡通 48455 |
| 图案 `727` | 纯色 9376、刺绣 21657、渐变 20964、卡通 12077、拼接 21237、撞色 18949、其他 9388、格纹 42541 |

### 8.2 下拉（`select[name="desc-select"].required-class-<N>`，**不要用 nth 猜**）

| class | 属性 | 选项 |
|---|---|---|
| `required-class-3218` * | 有无背部缓冲棉 | 有 53375 / 无 53376 |
| `required-class-60` * | 类型 | 臂包 39805、胸包 40742、腰包 40784、拉杆包 47169、拉杆箱 47170、骑行箱 47171、背包拉杆两用 47172、内胆 47173、**双肩包 47174**、单肩包 47175、斜挎包 …、手拎包 …、便当包 …、小包 … |
| `required-class-3219` * | 有无夹层 | 有 53377 / 无 53378 |
| `required-class-201` | 规格 | 均码 39547、小号 39548、**大号 39549**、中号 48071 |
| `required-class-1647` | 套装 | 礼包/礼盒装 19879、量贩装 19880、组合装 19881 |
| `required-class-1525` | 防水强度 | 不防水 15937、四级防水 53379、**防泼水 53380**、其他 53381 |
| `required-class-495` | 商品产地 | 成都 49712、东莞 49713、徐州 49714、南康 49710、佛山 49711、青岛 49709、其他 19053、广州 31012、江门 52248、丽水… |
| `required-class-2266` | 适用性别 | 男士 31611、女士 31612、通用 31613、男童 31614、**女童 31615**、中性童 31616 |
| `required-class-3119` | 是否含防伪标识 | 是 52911 / 否 52912 |

### 8.3 文本框（`input[name="desc-text"]`，按 placeholder 定位）

`生产/经销/进口厂家` *、`厂家地址` *、`肩带最大长度(cm)-新`、`肩带最大长度(cm)-旧`、`商品净重-新`、`商品净重-旧`、`执行标准-旧`、`尺寸(长*宽*高cm)`。

### 8.4 销售属性

- 颜色面板同水杯：`#panel-body-color button[id="<colorId>"]`（紫色 1654 / 粉红色 45754 …）。
- 规格面板 `#panel-body-size button` 有 4 个：`3957:S`、`3958:M`、`3959:L`、`9246:均码（F）`（**不是只有 9246**，先读 id 再点）。选 `均码（F）` 9246。
- SKU 行 id 规则不变：`bc-[1654_0]-[9246_0]` 等。

### 8.5 已确认填法（2026-12-17，HELLO KITTY 大号书包 2 SKU）

适用阶段 53369(小学) / 有无背部缓冲棉 有 / 类型 双肩包 / 有无夹层 有 / 功能 保护脊椎 50341 / 适用人群 小学 2082 / **厂家/地址：当次用户指定（2026-12-17 为 义乌市霆永商贸有限公司 / 浙江省义乌市五洲大道诚信物流左侧三楼），不是固定默认——上架表以后会新增厂家/地址列，按列填；没有列/为空就问用户，不能统一填** / 适用年龄 6岁-14岁 85145 / 选购热点 大容量 5328 / 闭合方式 拉链 157 / 材质 织物 18147（详情图写“聚酯纤维”）/ 卡通形象 Hello Kitty 2965 / 图案 卡通 12077 / 防水强度 防泼水 53380 / 适用性别 女童 31615 / 规格(下拉) 大号 39549 / 尺寸(长*宽*高cm) 31*13*42。
款号取 `DB96691`（详情图「宝贝信息」：大号 货号 DB96691、重量≈620g、专柜价 228、尺寸 长31×宽13×高42cm；小号 DB96692）。

## 9. 学生/书本类目之外的属性读取通用方法

1. `ev`: `[...document.querySelectorAll('input[name="checkBoxAttributeId"]')].map(h => h.value + ' => ' + h.getAttribute('options'))` → 拿到复选 attrId → 选项名:optionId。
2. 逐行标签：`const t=document.body.innerText; t.slice(t.indexOf('商品属性'), t.indexOf('颜色（主属性）'))`（`*` 必填，「属性必填」是提示文字）。
3. 下拉：`[...document.querySelectorAll('select[name="desc-select"]')].map(s => s.className + ' | ' + [...s.options].map(o=>o.value+':'+o.textContent.trim()).join('/'))` → 用 `.required-class-N` 精确定位。
4. 文本框：`[...document.querySelectorAll('input[name="desc-text"]')].map(i => i.placeholder)`。
5. 选完必填项后看页面红色提示（如「其他名称后不可为空」「当属性…等于…时属性…必填」），逐条补。

## 10. 上架表多 SKU → 商品结构对照（2026-12-17 实例）

| 上架表链接 | 商家编码（行） | 商品结构 | 颜色→编码映射 |
|---|---|---|---|
| item.taobao 995751496974（三丽鸥保温杯 CH-2556A 540ml） | 仓-2556A-KU / MM / CN / PC | 1 个商品 4 个颜色 SKU | 紫色=KU、粉红色=MM、蓝色=CN（大耳狗/玉桂狗）、绿色=PC（帕恰狗） |
| detail.tmall 1077448392934（蜡笔小新保温杯 450ml） | 点滴-LX-0272-绿色 / 蓝色 | 1 个商品 2 个颜色 SKU | 绿色=…-绿色、蓝色=…-蓝色 |
| item.taobao 1104054278201（三丽鸥书包 U6485/DB96691 大号） | 仓-DB96691A大号书包 / 仓-DB96691B大号书包 | 1 个商品 2 个颜色 SKU（链接大号有 3 色，只用表内 2 个） | 紫色=…A（紫色库洛米大号）、粉红色=…B（粉色美乐蒂大号） |

- 同链接多行 → 一个 SPU，每行一个 SKU；不同链接 → 不同 SPU。
- 商家编码里的字母代号可辅助判色：KU=Kuromi 酷洛米(紫)、MM=My Melody 美乐蒂(粉)、CN=Cinnamoroll 玉桂狗/大耳狗(蓝)、PC=Pochacco 帕恰狗(绿)。**最终以 SKU 图（valueItemImg 与颜色选项同序）目视核对**。

## 11. 透明底图（从商品图生成，2026-12-17 实测）

- 位置：`商品图片` → 透明底图 subtab：款图 `a[href="#panel-bottom"]` / 色图 `a[href="#panel-bottom-<cid>"]`；面板 `panel-bottom` / `panel-bottom-<cid>`；最多 1 张（`input#uploadTransparentImage` / `uploadTransparentImage__<cid>` 可本地上传）。
- 面板内按钮：
  - `.cut-out-btn button` → 「从商品图生成」
  - `.upload-btn button` → 「本地上传图片」（配 `.unload-input` 的 file input）
- 点「从商品图生成」→ 右侧 Element 抽屉：`.el-drawer.rtl.cut-out-select-drawer`「生成透明图」：
  - tabs：`#tab-all` 全部图片、`#tab-main` 商品展示图、`#tab-list` 商品列表图、`#tab-detail` 商品详情图（el-tabs，点 `#tab-main` 即可）
  - 原图列表：`.imgs-content .choose-item`（内含 `img.el-image__inner`），选中项 class 变 `choose-item is-choosed`
  - 按钮：「开始生成」(`button.el-button--primary`)、「终止生成」（生成中显示）、「重新生成」（有结果后）、「使用此图」（结果区每个候选一个）
  - 结果区：`.cut-out-select-drawer` 内文字「生成结果 / 请选择一张生成图作为透明底图使用」+ 3 个候选 png（`a.vpimg2.com/upload/merchandise/tomato/...png`），可能夹杂空占位（`pos-mp-admin.vip.com/static/img/empty.png` 或空棋盘格）
- 等待判定：`使用此图` 按钮数 > 0 且文本不含「生成中」（生成约 10~40 秒；中途不要重复点「开始生成」）。
- 点「使用此图」→ 面板出现 1 张图（`naturalWidth` 实测 415 / 514 / 614 / 660 / 790 / 791 / 1090 都可能，`naturalHeight` 相应），抽屉自动隐藏。**生成失败/无可用候选 → 跳过**。
- 候选挑选经验（截图看大图）：优先「单件完整、干净、无文字标签/无背景道具/未截断」的；常见坑：带 `双饮` 文字角标、带 库洛米/美乐蒂 公仔与书、带 MILK SHOP 路牌、右侧残影、空占位。
- 选原图：色图 → 商品展示图第 1 张（该色 SKU 图）；款图 → 展示图第 1 张（若第 1 张是海报/面料特写 → 先换成产品图，见 §12）。
- 各色/款图的透明底图汇总（2026-12-17）：P1 款图+4色 各1张；P2 款图+2色 各1张；P3 款图+2色 各1张 —— 均生成成功。

## 12. 用表格对应实物图作为展示首图

- 款图展示首图和列表图直接以表格分组内一款实物图为源，色图以当前 SKU 实物图为源。
- 做法（已获授权的编辑任务）：
  1. 款图 `panel-main`：`removeAllImages` 清空 → 逐张上传表格对应实物首图和核对过的其余同型号展示图；
  2. 款图 `panel-list`：清空 → 上传与首图同一文件 → 裁剪抽屉点「裁剪」；
  3. 款图 `panel-bottom`：若已有透明图先 `removeAllImages` → 「从商品图生成」→ `#tab-main` → 第 1 张（新产品图）→ 开始生成 → 选干净单件候选 → 使用此图；
  4. 保存 → 「更新商品成功！商品id为 <id>」→ `/product/jump/edit`。
- 实测：P2 用 sku-01（绿色单杯）、P3 用 sku-01（紫色库洛米大号书包）、P1 用 sku-01（紫色酷洛米杯）放款图第 1 张后，透明底图候选都有干净的单个产品可选。

## 13. 上架表「备注」列

- 按 SKILL.md §三.11 按行回填备注。WPS `DISPIMG` 表保留工作簿内的图片部件和关系，并验证嵌图能解析。
- 本次写入内容（参考写法）：
  - 第 6~7 行（蜡笔小新）：「链接主图为3:4（1440×1920）非1:1，已补方图上传；主图第1张为宣传海报非产品图，款图展示图第1张已改用产品图」
  - 第 8~9 行（书包）：「链接大号共3色（紫库洛米/粉美乐蒂/蓝玉桂狗），表内仅2个编码，仅上A=紫库洛米大号、B=粉美乐蒂大号；主图第1张为面料特写非产品图，款图展示图第1张已改用产品图」
  - 第 2~5 行（HELLO KITTY 保温杯）：留空。

## 14. 同款与外链核对（2026-12-18 实测）

- 淘宝首页的图搜入口可识别 `input#image-search-custom-file-input`。上传表格对应行的产品图，点击图搜面板的上传按钮（实测可用 `.image-search-context-wrapper .upload-button-active` 或 `#image-search-upload-button`），检查新打开的结果标签。若优惠券弹层遮住按钮，在页面确认并关闭弹层。候选需打开商品页并切换到对应 SKU 目视核对。
- `仓-3228KT` 的表内唯品会链接实际展示蓝色玉桂狗。淘宝图搜找到同款后，在天猫商品页选「星梦双饮太空杯-凯蒂猫 650mL」，并用详情卡核对 `3228`、`650mL` 和杯身结构。该页还卖「闪闪太空杯-凯蒂猫 650mL」，同角色同容量也要核对型号。
- `SL3860` 和 `SM3860` 梳子的原链接有对应 SKU 图，详情混有其他型号。保留已核对的 SKU 图，图搜补齐同型号通用详情和各款的规格图。同型号可包含玉桂狗、美乐蒂等不同款式。

## 15. 多店铺切换 & 编辑页图片扩充（2026-12-18 二次实战）

### 15.1 店铺切换（顶层页面，不是 iframe）
- 右上角账号下拉：`input[name="name"]` 的值就是当前店铺名（`优奇玩具专营店` / `糖墩墩家居专营店` / `艾莱佳家居特卖旗舰店`）。
- 点 `input[name="name"]` → `.el-select-dropdown__item` 可见列表（innerText）含店铺名 → 点 `text="店铺名"` → 等值变成目标（约 2.5s）→ URL 变 `https://store.vip.com/index#/store/homePage`。
- `H.getStore(p)` 读；`H.switchStore(p, name)` 幂等切换（返回 `{ok,before,after,options}`）。
- **所有标签共享登录会话**：切店前开的 add 页 iframe 是旧店铺的类目；切完必须重新 `goto` 列表/添加页再重新 `H.frameCtxId`。建议先切店，再开 worker 标签。
- 错店特征：类目树完全不同（糖墩墩无「母婴用品」）；列表里有同编码的旧 SPU（糖墩墩的 仓-SL3860玉桂狗/仓-FM-27160…/仓-3228KT 都是 2025~2026 的旧商品，不是本次新建）。核对只认本次 `vspuid` / `#prodSpuIdSet`。
- 临时开新标签到别店查询后，记得在该标签或原页切回正确店铺；曾出现 p2 被留在别店导致 `p.click('查询')` 报 `Frame with the given frameId is not found` → 重新 `goto` 列表页并重新取 ctx 即可恢复。

### 15.2 同型号多色素材（用户 2026-12-18 明确）
- 「展示图和商品详情页，只要是一个型号的，就算不同颜色也可以传。」→ 款图 + 每个色图上传同一套「同型号多色」清单；首图/列表图仍按各自 SKU 颜色。
- 3860 折叠镜梳：三色 玉桂狗 SL3860 / 美乐蒂 SM3860 / 酷洛米 SJ3860 都属同型号 3860；用同款 895949125312 的 8 张实拍 + 3 张三色 SKU 海报 = 展示 11 张；15 张同型号图文详情（09~23.jpg）。
- 3228 星梦双饮太空杯 650mL：凯蒂猫/大耳狗/美乐蒂/酷洛米四色同型号；展示 6 张（凯蒂猫 SKU 海报 + 凯蒂猫开盖图 + 大耳狗/美乐蒂/酷洛米海报 + 酷洛米实拍），详情 24 张（原详情 25 张仅剔除 Disney 授权 detail-02；不相关）。**不要收** 闪闪太空杯 650mL / 草莓熊 620mL 的 SKU 海报（异型号）。
- 毛巾三件：详情 10、11 已展示三色（蓝/粉/黄），展示图只有蓝色实拍素材。

### 15.3 编辑页返工扩充（独立页面 `/product/edit`）
- 列表页用 `#prodSpuIdSet` 填 `SPU-…` → 查询 → `H.ev` 里找 `a[onclick*="/product/edit"][onclick*="SPU-…"]` `.click()` → 新标签（`task.tabs()` 找新 label）。
- 编辑页没有 `#brandId` 下拉 → 旧 `H.getFormState` 会报错；已修（brand 为 null 时返回 null）。
- 只清要重传的面板：`panel-main`、`panel-detail`、`panel-main-<cid>`、`panel-detail-<cid>`；**不清 `panel-list[-cid]`**（列表图 = 已上传的首图）。全部清完 `H.verifyPanels` 确认 0。
- 顺序：`H.showImagePanel(p, "main"|"detail", cid|null)` → `H.uploadPanelImages(p, ctx, kind, cid|null, files)`；返回 `ok` 再下一组。编辑页比添加页更易偶发 404：实测 168 张 retries 20~22，全部成功（`uploadPanelImages` 自动 removeLastImage 重试）。
- 保存：编辑页点「保存」→ `.ui-dialog`「更新商品成功！商品id为 <id>」→ 确定 → `/product/jump/edit`。之后列表页复核价格/库存/SKU 数/状态没变。

## 16. 毛巾/面巾 & 干发帽/束发带 类目（2026-12-18 糖墩墩实测）

> 店铺：糖墩墩家居专营店。类目树：`日用家居 > 卫浴洗晒用品 > 干发帽/束发带`、`家纺布艺 > 居家布艺 > 毛巾/面巾`。该店**无抱枕类目**（P8 抱枕塞毛巾/面巾，备注注明）。

### 16.1 属性（每类目不同，先读 DOM 再填）
- 复选项读取：`[...document.querySelectorAll('input[name="checkBoxAttributeId"]')].map(h=>h.value+' => '+h.getAttribute('options'))`（options JSON 含 attrName/name/optionId）。
- **毛巾/面巾类**（8 复选）：安全类别1605=18380、功能595=18034(速干,含「速干」会触发资质警告→去掉)+54235(吸水)、工艺724=11614、季节73=451/452/453/454。下拉 8 个（nth 0..7）：材质/类型/包装/适用人群/风格/规格/防伪×2。文本：生产/经销/进口厂家、厂家地址、商品克重(g)、执行标准。
- **干发帽/束发带类**（4 复选）：仅季节73=451..454（**无功能595**）。下拉：类型=干发帽、材质（**无珊瑚绒选项**→选「其他」+ `selectsCustom` 填「珊瑚绒」）、工艺=印花、防伪=否。文本：执行标准。
- ⚠️ 「其他」必须填自定义值（见 SKILL §三.5），否则保存报「其他必须填写自定义值」。
- ⚠️ 复选加载慢会漏勾（功能595），保存前补勾所有 checks（见 SKILL §三.5）。

### 16.2 销售属性（别名色 + 动态规格）
- 该店颜色面板**只有「其他颜色」3119 一个按钮**，无标准色 → 用别名色模式：`skus:[{code,alias,vps}]`。
- 别名格式（用户要求带品类）：`颜色+品类`，如 蓝色干发帽/紫色毛巾/粉红色浴巾/KT毛巾粉/KU浴巾紫。
- 每加一个「其他颜色」→ 立即 `p.fill(.color-item:nth .input-alias, alias)` + `p.press('Tab')` → 才能加下一个。
- 规格按钮：毛巾/面巾类=`11813`(其他)，干发帽类=`9246`(均码)；用 `size` 配置或动态读第一个非 -1 按钮。规格别名填「均码」。

### 16.3 实战结果（8 款 20 SKU，均存草稿）
| 款 | 类目 | 商家编码款号 | 唯品价 | 商品ID |
|---|---|---|---|---|
| P1 干发帽3色 | 干发帽/束发带 | 27188 | 29.9 | 4979933019591688192 |
| P2 毛巾(库洛米) | 毛巾/面巾 | MJ24056 | 22.9 | 4979933019587301376 |
| P3 毛巾3色 | 毛巾/面巾 | MJ24123 | 29.9 | 1449110911735775232 |
| P4 浴巾3色 | 毛巾/面巾 | YJ25184 | 59.9 | 1521168505776500736 |
| P5 浴袍3色 | 毛巾/面巾 | YP25185 | 125.9~129.9 | 4979933019598864384 |
| P6 干发帽3色 | 干发帽/束发带 | 三丽鸥家族 | 22.9 | 3106435574613909504 |
| P7 毛巾/浴巾套装3色 | 干发帽/束发带 | 三丽鸥家族 | 22.9 | 1521168505780662275 |
| P8 抱枕 | 毛巾/面巾 | 三丽鸥家族 | 57.9 | 3106435574615719936 |
- 类目与实物不符（P4浴巾/P5浴袍/P7套装/P8抱枕）按表格或店铺现有类目填，备注注明。
- 全流程用 `scripts/worker-one-shot.mjs` 跑通（含上传自动补传、透明图破图重试、保存前补勾属性）。

## 17. 无外链自动图搜采图（2026-12-20 新增）

### 17.1 决策规则
- 表格该行「外网连接」为空 → 不能空着，用表格对应行产品图去淘宝以图搜图找同款素材（用户明确要求）。
- 图搜候选只是候选：打开候选商品页切到对应 SKU，目视核对型号/角色/容量/结构，确认同型号才收图；同型号不同颜色都可收，首图/列表图仍用表格对应 SKU 实物。
- 找不到可用同款素材 → 跳过该商品并在备注写明原因。

### 17.2 图搜 DOM 与流程（实测选择器）

> 2026-12-20 修订：以图搜图的**可用流程**（点「搜同款」图标开面板 → 文件选择器上传 → 等预览出现且按钮变「搜索」→ 再点搜索 → 新标签结果页；表格图必须真实存在的 JPG，PNG 传不上）见 **§24**。
- 入口 `input#image-search-custom-file-input` 上传表格图；触发按钮 `#image-search-upload-button` 或 `.image-search-context-wrapper .upload-button-active`；优惠券弹层遮挡先关（`.coupon-pop-close` / `[class*="coupon"] [class*="close"]`）。
- 结果页在新标签：`task.tabs()` 对比操作前后 label 找新标签；候选链接 `a[href*="item.taobao.com"]` / `a[href*="detail.tmall.com"]` / `a[href*="tmall.com/item.htm"]` / `a[href*="taobao.com/item.htm"]`。
- 采集候选页用 `collectTaobaoMedia`（主图 `img[class*="thumbnailPic"]`、SKU 图 `img[class*="valueItemImg"]`、详情 `img.descV8-singleImage-image` / `img.richImg`）；下载用 `saveTaobaoMedia`（原图→压缩图→去切片，过滤平台装饰图）。

### 17.3 脚本用法
- 配置 `image-hunt-cfg.json`：`{ workers:[{ name, tableImage, hint?, url? }] }`（`tableImage`=表格图绝对路径，`hint`=型号/角色关键词，`url`=已知链接跳过图搜）。
- 阶段1 `... worker-image-hunt.mjs -- search` → `image-hunt-result.json`（候选按 hint 命中排序）；人工核对填 `chosen`。
- 阶段2 `... -- collect` → 下载到 `product-images/<name>/{main,sku,detail}/` + `image-hunt-manifest.json`；之后 `vip-image-prep.py` → `worker-one-shot.mjs`。
- 相关 helper：`taobaoImageSearch` / `collectTaobaoSearchCandidates` / `closeTaobaoOverlay` / `saveTaobaoMedia`。


## 18. 分组：空行 = 一个链接 = 一个 SPU（2026-12-20 优奇 19 款实战）

- 上架表用空行把商品分隔：**每段连续有效行（两个空行之间）= 一个链接 = 一个 SPU = 多个 SKU**；段内款号/型号/颜色不同也合并成一个 SPU；**不要按款号拆 SPU**，拿不准先问用户。
- 同段多行 → 同 SPU 多 SKU；销售属性只能用颜色面板。段内颜色重复或全同色时用**别名色**（`skus` + `colors` 都要给，面板 3119 加别名，别名带品类，如「黑色凯蒂猫书包」）。
- 优奇 1219 表实测：第 2-7 行（6 SKU 书包，4 个不同款号）→ 1 SPU；第 36-37 行（HKFR2154 白 + HKFR3150 黑）→ 1 SPU；第 9-13 行（5 色）→ 1 SPU；第 15-17 行（3 色）→ 1 SPU；第 19-22 行（4 SKU 相机）→ 1 SPU；第 42-48 行（7 手办）→ 1 SPU。共 15 SPU / 37 SKU。
- **规格默认 9246 均码**：书包类目 size 面板是 `3957:S`、`3958:M`、`3959:L`、`9246:均码`，取第一个非 -1 按钮会错选 S（实测用户当场指出）；one-shot 已改为优先 9246。
- 回填：新增「备注」「SPU」两列（inlineStr 写进 sheet XML），只改 `xl/worksheets/sheet1.xml`，DISPIMG 公式/嵌图/绘图不受影响；WPS 占用原表时另存新名。

## 19. 优奇 2026-12-20 上架结果（15 SPU / 37 SKU，均待提交·从未上架）

| 表格行 | SPU | 标题（款号） | 价 | 现货 | SKU 结构 |
|---|---|---|---|---|---|
| 2-7 | SPU-21BD134080000407 | 三丽鸥儿童书包…（DB96691） | 119 | 600 | 6 别名色：黑凯蒂猫/蓝大耳狗/黑KT/粉美乐蒂/紫库洛米/粉凯蒂猫 |
| 9-13 | SPU-21BD19448000042F | 凯蒂猫书包…（KTL0117） | 185.9 | 500 | 5 标准色：黑/紫/米白/粉/蓝 |
| 15-17 | SPU-21BD1A2E8000043F | 三丽鸥女童书包…（TGKT0171） | 99.9 | 300 | 3 标准色：花色/粉红/紫 |
| 19-22 | SPU-21BCE60E800003E7 | 疯狂动物城数码相机（X11） | 159-179 | 400 | 4 别名色（尼克橙/朱迪粉/各+128G套餐） |
| 24 | SPU-21BCF9AC80000407 | 儿童手表女孩石英表（ZGH2108） | 95.9 | 100 | 粉红 |
| 26 | SPU-21BCFB1280000477 | 美乐蒂儿童手表（ZGH887） | 69.9 | 100 | 粉红 |
| 28 | SPU-21BCFC6880000437 | 玉桂狗儿童手表（ZGH8511） | 119.9 | 100 | 白 |
| 30 | SPU-21BCFDB680000477 | 美乐蒂指针表（ZGH877） | 59.9 | 100 | 粉红 |
| 32 | SPU-21BD013E800003E7 | 迪士尼电子表（DC55041） | 139.9 | 100 | 黑 |
| 34 | SPU-21BD000480000477 | 迪士尼指针表（ZGD534） | 59.9 | 100 | 黑 |
| 36-37 | SPU-21BD15A08000044F | 凯蒂猫皮带手表（HKFR2154/3150） | 29.9 | 200 | 白+黑 |
| 39-40 | SPU-21BCD96880000407 | 疯狂动物城手持风扇（disney-010） | 49.9 | 200 | 橙(尼克)+紫(朱迪) |
| 42-48 | SPU-21BCF664800003DF | 漫威钢铁侠手办（70004） | 19.9 | 700 | 7 别名色 MK10/11/12/13/14/8/9 |
| 50 | SPU-21BCEF62800003E7 | 凯蒂猫储蓄罐（DYT016） | 55.9 | 100 | 白（表品牌写迪士尼，已备注） |
| 52 | SPU-21BCEFE680000407 | 钢铁侠面具（MS007） | 49.9 | 100 | 红 |

## 20. 休闲玩具（母婴用品 > 玩具 > 休闲玩具）属性（2026-12-20 探测）

- 复选（`*` 必填）：209 适用年龄（0-6个月 21446、6-12个月 21652、1-3岁 21441、3-6岁 2060、6-12岁 2061、12岁以上 2950、其他 33774）；595 功能（可折叠 12616、有音乐 43933、带闪光 43959、可拆卸 44035、可坐 44094、可调档 44138、带储物 48498、可击拍 71145）；339 卡通形象（芭比2962、玩具总动员19208、复仇者联盟19210、托马斯19213、HelloKitty19214、小黄人19215、超级飞侠19217、喜羊羊19218、巧虎/早教19220、变形金刚19222、高达19223、其他19227、迪士尼系列43799、奥特曼43800）；118 适用人群（婴童11836、幼童39637、中童39641、大童37899、少年39644、青少年16384）；选填：2972 送礼对象（送儿童50533）、3466 送礼节日（儿童节58032）。
- 下拉：974 材质（橡胶16076、塑料11726、其他11610、金属11593、草编11727、不锈钢11956、布艺11971、硅胶11972、合金12010、纸质13809、竹/藤18965、木质18966、磁类18985、泥/土/沙18986、粘胶纤维24855、毛绒布艺42636）**必填**；980 分类（竞技类20584、悠悠球19706、篮球架42844、桌游42847、陀螺42854、棋牌42949、**其他11921 必填，且只能选其他 → 必须填自定义值 `singleAttr_980_11921`**）；273 电源类型（干电池2475、插电式16104、不带电19897、充电/蓄电型19898、其他14214）；3119 防伪（52911 是/52912 否）。
- 文本框：生产/经销/进口厂家*、厂家地址*、产品尺寸(长*宽*高cm)、商品重量(g)-新、商品重量(g)-旧、执行标准-旧（无必填执行标准）。
- 实测：相机=3-6岁/带闪光/迪士尼系列/中童/塑料/其他+「儿童相机」/充电蓄电型/否；风扇=6-12岁/可调档/…/「手持风扇」；储蓄罐=6-12岁/带储物/HelloKitty/「储蓄罐」/塑料/不带电；面具=6-12岁/带闪光/复仇者联盟/「面具」/充电蓄电型。

## 21. 儿童手表（母婴用品 > 玩具 > 儿童手表）属性与售后（2026-12-20 探测）

- 复选（均必填）：595 功能（无17507、拍照33563、3G/4G通话43974、GPS43998、视频通话44072、防丢失44087、导航44140、生活防水44161）；2871 运动模式识别（骑行42009、跑步42010、潜水42011、游泳42012、无42013、器械训练42014）；209 适用年龄；3262 通话类型（蓝牙通话53926、蜂窝通话53927、Esim通话53928、无通话功能53929、其他53930）；1480 电源方式（其他53411 ★需自定义 `multiAttr_1480_53411`、磁吸充电线53837、USB充电53838）；2266 适用性别（男童31614、女童31615）；选填 2972/3466。
- 下拉（class → 属性 → 选项；均必填除注明）：`974` 腕带材质（橡胶16076、金属11593、硅胶11972、tpu14646、皮42654）；`60` 通讯类型（Micro-sim39729、nao-sim39732、标准SIM卡39814、不可插卡39828、可插卡40236）；`3265` AI语音（支持53942/不支持53943）；`2804` 屏幕显示（彩色触屏41691、黑白触屏41692、无触屏41693、墨水屏41694）；`3264` 血氧检测（53940/53941）；`3266` 血压监测（53946/53947）；`1199` 防水深度（无防水深度37764、10米50251…、其他70732）；`1850` 续航时长（3天以下41107、4-7天41108、8-15天41109、其他50403 ★自定义）；`342` 机芯（人动电能9450、石英3009、自动机械3010、手动机械3011、电子3012、光动能14096、其他14098、电波53525、太阳能53871）；`714` 表盘形状（其他9355、圆形9113、长方形9115、椭圆形9385、方形14704、酒桶型33241）；`2681` 保修期（12个月41216、36个月41217、24个月41218、5年41219、其他65048）；`3263` 定位级别（5重~12重 53931-53938、其他53939 ★自定义）；`184` 触控模式（其他53049 ★自定义、单点触控53944、多点触控53945）；`3119` 防伪。
- 文本框：生产/经销/进口厂家*、厂家地址*、进网许可证号*（通用「无」）、执行标准*（通用 `GB/T 6044-2016`）、表带长度(cm)、设备名称、进网设备型号。
- **售后维修信息（独立区块，必填）**：`#qualityAssuranceDay` 质保期限(天)*（正整数，如 365）、`#qualityAssuranceNature` 质保性质*（无/商家质保/全国联保，按文本选）、`#warrantyCertificate` 保修凭证*（如「发票、保修卡」）、`#maintenanceInfo` 维修费承担方及说明*、`#contactInfo` 售后联系方式*、`#afterSaleTelephone` 售后电话*（**格式校验：只接受 3 位区号-8 位固话，如 020-xxxxxxxx；手机号/4 位区号如 0595-xxxx 会被判「售后电话格式错误」**；可用公司公开电话 020-31700846）、`#inspectionType` 售后验货方式（选填）、`#returnFreightStandard`/`#specialInstrucion`/`#otherMsg`（选填）。以上 textarea 必须 `p.fill` + Tab 真实输入。
- 实测通用填法：腕带材质按图（皮/硅胶/橡胶）；通讯类型=不可插卡；功能=生活防水；运动模式=无；通话类型=无通话功能；电源方式=其他+「电池供电」；AI语音/血氧/血压=不支持；防水深度=无防水深度；适用年龄=6-12岁；续航=其他+「电池供电」；机芯=石英(指针)/电子(数字)；表盘=圆形/方形；保修期=12个月；定位=其他+「无定位功能」；触控=其他+「无触控」；适用性别按款（女童/男童）；防伪=否。

## 22. 手办/模型（母婴用品 > 玩具 > 手办/模型）属性（2026-12-20 探测）

- 复选：595 功能（声控12618、可旋转17977、可发光43996、可换曲44014、带雪花44027、可拆卸44035、摆件52618）必填；209 适用年龄（…6-12岁2061、15岁以上2063、其他33774、12-15岁61511）必填；2972/3466 选填。
- 下拉：2891 作品来源（动漫42097、影视42098、游戏42099、设计公仔42100）必填；974 材质必填；591 尺寸（12英寸5731、其他5485、小号43890、特大号43899、中号43909、大号43922）必填；选填 2829 星座、729 生肖、491 包装形式（礼盒装4452/普通装67852/其他24787）、44 风格（小清新18897/卡通5290/其他9377/复古163/欧式5297/ins风44515/时尚潮流44528/二次元44529）、3119 防伪。
- 文本框：生产/经销/进口厂家*、**执行标准*（通用 `GB 6675.1-2014`）**、厂家地址*、商品重量(g)。
- 实测：功能=摆件、作品来源=影视、适用年龄=15岁以上、材质=塑料、尺寸=小号、风格=卡通。

## 23. 列表页 SPU 核对与删除草稿（2026-12-20）

- 查询表单在 iframe `product/toQueryProductList`：`#prodSpuIdSet`（SPU 编码，一行一个，**最准，唯一推荐**）、`#vendorOsnSet`（款号，会匹配旧商品，不要用于核对）、`#vendorBarcodeSet`、`#productName`（名称模糊；新 SPU 索引延迟时回退，再按 SPU 文本过滤）。`H.queryListRows(p,{spu})` 封装。
- 行文本：`商品编码:SPU-xxx 所属类别:… 标题 健康度N% 唯品价 现货数 审核状态 商品状态 首次上架时间`；现货数 = SKU 数 × 100。
- 编辑链接是一个 `a`，`onclick="formToPost('/product/edit','SPU-xxx')"`；JS `.click()` 会开新标签 `pos-mp-admin.vip.com/product/edit`（POST，独立页面）。
- **删除草稿 = 移入回收站**：列表勾选行 checkbox → `p.click('loc=role:button[name="删除商品"]')` 的 `receipt.dialog` 返回 `{type:'confirm', message:'确定将选中商品放入回收站吗？'}` → `p.acceptDialog()` → 顶部 toast「商品删除成功，请等待几秒后再刷新查看」→ 几秒后重查才消失。**不要用 JS `.click()` 点删除**：原生 confirm 会让 CDP evaluate 挂起（`PageDialogOpenedError`）。`H.deleteProductsBySpu(p,[spu])` 已封装安全校验（只删 待提交/从未上架 草稿）。
- 编辑页读规格（确认是否均码）：`H.getSkuSizes(p, ctx)` → `rows: ["3119_0:9246_0",…]`、`sizes: ["9246_0:均码（F）"]`。注意编辑页的 `#brandId` 是纯文本节点（无 options），旧 getFormState 会报 `Cannot read properties of undefined (reading 'undefined')`，2026-12-20 已修（判断 tagName==='SELECT'）。

## 24. 淘宝以图搜图 · 实测可用流程（2026-12-20，替代 §17.2 旧描述）

1. 打开面板：首页或 `s.taobao.com` 搜索页搜索框旁都有「搜同款」入口 `.image-search-icon-outerMode`；点它后 `div.image-search-context-wrapper` 加 class `image-search-context-wrapper-active` 且 `visibility: visible`。
2. 上传：`const cp = p.waitForFileChooser({timeout:8000}); await p.click('loc=css:#image-search-upload-button'); const chooser = await cp; await chooser.setFiles(jpgPath);`
   - ⚠️ **必须是真实存在的 .jpg**：WPS 导出的表格图常是 .png 或路径写错 .jpeg；PNG 传上去会「面板还是空着/上传不上去」，先 PIL 转 JPEG(q=92)。
   - ⚠️ 直接给隐藏 input `setInputFiles` 不稳定（时灵时不灵），文件选择器方式最接近人工。
   - ⚠️ **上传慢，要等**：轮询到面板内出预览 `<img class=image-search-success-img src="data:image/jpeg;base64,…">` 且 `#image-search-upload-button` 文本从「上传图片」变「搜索」（class 含 `upload-button-active`）再继续；准备未完成就点「搜索」会被当再次上传。
3. 提交：再点 `loc=css:#image-search-upload-button` → **一般新开一个标签**打开结果（URL 带 `localImgKey=localImgSearchKey1_x_x_x_x`；也有同标签跳转的情况，两种都要兼容）。结果页 title 仍是原搜索词（可能是「同款_淘宝搜索」），但内容不是文字搜索结果，而是按图相似结果。
4. 取候选：`H.collectTaobaoSearchCandidates(q)` → [{url,title,img}]；可把候选缩略图拼 contact sheet 目视挑同款（index→hunt-cards.json 的 url）。前 5~10 个通常就是同款不同色，按标题尺寸/型号/角色筛选。
5. 标签管理：每个结果页是独立标签，采完候选/媒体后 `page.close()`，避免十几张标签堆积耗内存。

## 25. 表格 → 配置生成器与类目模板（2026-12-20）

- 脚本 `scripts/table-to-config.py`：xlsx → `work/table-images/rowNN.jpg` + `product-images/<PXX>/{main,sku,detail}`（预览跑 `vip-image-prep.py`）+ `relist-cfg.json` / `image-hunt-cfg.json` / `relist-run.json` / `relist-pool.json` + `work/table-to-config-report.md`（逐块 TODO 清单）。列名按表头文字自动识别（`--map` 可覆盖），`商家编码` + `唯品价` 必需；空行 = 块 = 一个 SPU；行序 = SKU 序（`sku-01..`）。
- 模板 `references/category-templates/*.json`：`match.cat`（全路径）或 `match.cat3` 命中；`defaults` = 固定项（checks/selectsClass/customs/afterSale/texts/size/sub/brand）；`need.checks/selectsClass/customs` = 按款选择项（含选项 ID，生成器写成 `_todo`）；`notes` = 口径说明。
- 已有模板：`bag`（书包：checks+selectsClass 全静态）、`toy-leisure`（休闲玩具：静态 974/980/3119 + 按款 209/595/339/273 + `customs.singleAttr_980_11921`）、`watch-kids`（儿童手表：静态 60/3265/2804/3264/3266/1199/1850/2681/3263/184/3119 + afterSale + 执行标准/许可证 + 按款 2266/974/342/714）、`figure`（手办：checks/selectsClass/texts 全静态）。
- 生成器不猜：`title`、`osn`、`colors`（或 `skus.alias`）、模板 `need` 项 → `_todo`；`validate-cfg.mjs` 对任何含 `TODO` 的值报 ERR。
- 重跑幂等：`relist-cfg.json` 已有非 TODO 值按键合并保留，`rows`/`colorSkuFiles`/`displayFiles`/`detailFiles`/`_todo` 重新生成；`--fresh` 全量重建。改表后重跑注意旧 worker 若不在新表会被移除（日志提示）。
- 新类目探测：`scripts/probe-attrs.mjs`（工作目录 `work/probe-cats.json`：`{space,page,cats:[[一级,二级,三级,key],...]}`）→ `work/attr-probe-<key>.json` + `attr-<key>.png`；据此写新模板。探测只扫属性区，手表售后等独立区块需另看（§21）。
- **店铺守卫（2026-12-20 实测）**：并行/新标签时店铺可能不是目标店（首跑店铺变成「艾莱佳家居特卖旗舰店」，类目树没有文教用品/母婴用品 → `pickCategory` text 匹配 0 个）。`relist-store.json {"store":"优奇玩具专营店"}`（生成器 `--store` 写）配合 one-shot `ensureStore`：空标签先 goto 列表页读 `getStore`，不对就 `switchStore` 串行切回，再进添加页。
- 新建 SPU 刚保存后列表「现货数」有缓存延迟（3 SKU 先显 100，数秒~数十秒后变 300）；核实以编辑页 `#color-size-tbody` 行数为准。
- 已有模板增至 7 个，新增 `home-slipper`（家居拖鞋，见 §26）。

## 26. 家居拖鞋（日用家居 > 个人居家用品 > 家居拖鞋，2026-12-23 艾莱佳实测）

- 品牌下拉含「艾莱佳」；保存为新模板下拉可见「艾莱佳棉拖PVC」等店内存量模板。
- 下拉：`required-class-38` 鞋款式（1359 人字拖 / 44403 洞洞拖鞋 / 44404 其他 / 44405 包头拖鞋 / 80451 折叠拖鞋 / 81669 一字拖 / 81670 全包跟拖鞋 / **81671 半包根拖鞋**）；`required-class-3119` 防伪（52911 是 / 52912 否）。
- 复选属性（`input[name="desc-checkbox-<attr>"][value="<optionId>"]`）：
  - 1642 鞋底材质*：18733 橡胶底 / 18735 EVA / **18739 其他（选后须填 `multiAttr_1642_18739` 自定义值）** / 18754 塑胶底 / 45449 TPR / **45450 PVC底** / 81544 亚麻
  - 118 适用人群*：799 女士 / 800 男士 / **30152 儿童** / 11680 通用
  - 73 适用季节*：451 春 / 452 夏 / 453 秋 / 454 冬
  - 47 适用场合*：11620 休闲 / **20477 居家** / 80454 浴室
  - 2266 适用性别*：**31611 男士 + 31612 女士（男女童款两项都勾）**
  - 975 鞋面材质*：11527 PU / 11540 PVC / 18991 亚麻 / 19016 EVA / **32739 织物**
  - 595 功能（选填）：12612 防水 / **12613 保暖** / 12636 防臭 / **⚠️13534 防滑（无检验资料勿勾，标题也勿写）** / 18036 透气 / 18288 耐磨 / **18479 吸汗**
  - 976 内里材质（选填）：**11549 棉** / 11553 其他 / **53994 绒里绒垫** / 81659 法兰绒
- 文本框：`input[placeholder="执行标准-旧"]`（工厂库「盛邦拖鞋/艾莱佳」= `GB 30585-2014`）、`input[placeholder="生产/经销/进口厂家"]`、`input[placeholder="厂家地址"]`。
- **销售属性**：非均码，按鞋内长对应标准码 18/19/20/21/22（10986/10987/9336/9337/9338），通过 `.size-item input.input-alias` 填完整名称（如 `200【鞋内长18cm】`）；颜色按钮 45754 粉 / 1648 棕 / 1660 灰 / 3859 黄 / 1652 绿 / 1656 蓝 / 41122 卡其 / 1657 黑，通过 `.color-item input.input-alias` 填完整颜色名（如 `粉色兔子【PVC鞋底】`）。SKU 表读取继承上一个 `td[data-cid]`；填完 `#bc-[cid]-[sid]` 后必须回读全量比对。
- **每色详情图必填**：`panel-detail-<cid>` 不能为空，用 `H.useSpuImages(p, ctx, cid, {expectDetail:true})` 套款图整套再替换各色首图与列表图。
- **透明底图（含已保存草稿）**：款图与各色共 5 个 `panel-bottom[-<cid>]`；从待提交列表点「编辑」新开 `/product/edit` 标签后，`H.startTransparentGen → H.waitTransparentResult → H.useTransparentCandidate(p, ctx, useBtns-1, cid)` 照常可用，cid 从 `a[href^="#panel-bottom-"]` 读取。抽屉默认取「商品展示图」第 1 张，若该图是带文字海报则抠图带文字、不可用；可切 `#tab-list`（商品列表图）取干净单品图，但平台生成可能失败，失败则清空该面板而非留不合格图。`H.zoomCandidateShot` clip 截图超时时用 `p.screenshot({path})` 代替。
- **编辑页保存**：`H.saveProduct` 可能 CDP 超时但后台已成功，用 `H.visibleDialogs(p)` 查「更新商品成功！商品id为 …」并点「确定」；列表查询需 `#approveState=待提交`。
- **外链聚水潭品牌站**：`https://pinpai-*.scm121.com/channel/goodsDetailNew/<id>?itemCoId=...` 页面可直接 DOM 提取颜色标签、SKU 表与色图/主图/详情图 URL 下载，无需淘宝图搜。
