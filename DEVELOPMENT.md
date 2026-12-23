# 开发者指南

本文面向维护和二次开发本项目的开发者，说明网页结构、计算规则、截图识别流程，以及本地运行与测试方式。所有命令均从仓库根目录执行；Windows 示例使用 PowerShell。

## 1. 项目结构与技术方案

本项目是纯静态网页，入口为 `docs/index.html`。页面通过 CDN 加载 Vue 3 全局构建，使用原生 JavaScript、CSS 和 Vue Options API；没有 `package.json`、npm 安装步骤或前端打包过程。Python 仅用于本地静态服务和自动化测试。

## 2. 本地运行

### 只预览网页

安装 Python 3 后执行：

```powershell
python -m http.server 8765 --bind 127.0.0.1 --directory docs
```

浏览器打开 `http://127.0.0.1:8765/`，停止服务使用 `Ctrl+C`。修改 HTML、CSS 或 JavaScript 后刷新页面即可；资源缓存导致修改未显示时，使用强制刷新。

使用 HTTP 服务进行开发和 OCR 调试，避免直接双击 HTML 时文件协议对 Worker、模型加载及存储行为造成影响。OCR 资源则使用仓库内文件。

### 同时访问网页与测试页面

```powershell
python -I tests/serve.py 8765
```

此服务以仓库根目录为根路径：

| 用途 | 地址 |
| --- | --- |
| 应用 | `http://127.0.0.1:8765/docs/index.html` |
| OCR 单元测试 | `http://127.0.0.1:8765/tests/unit.html` |
| 应用逻辑测试 | `http://127.0.0.1:8765/tests/app.html` |
| 导入界面测试 | `http://127.0.0.1:8765/tests/ui.html` |
| 真实 OCR 测试 | `http://127.0.0.1:8765/tests/e2e.html` |

两种服务示例共用端口 8765，选择一种运行即可。

## 3. 截图导入与 OCR

### 识别流程

```text
选择 / 拖入 / 粘贴图片
  → 校验格式并创建预览
  → 创建识别会话、懒加载 Tesseract
  → 图像缩放、方向处理和倾斜校正
  → 整图识别、名称条定位与单独识别
  → 按坐标将名称、价格、折扣配对
  → 裁剪字段精细识别、补读与合理性检查
  → 生成可编辑预览行
  → 用户确认后更新或新增商品并保存
```

- 支持 JPEG、PNG、WebP；较小图片会在限制内尝试放大。
- OCR 在 Tesseract Worker 中执行，中文与英文文字识别、英文数字识别分别使用两个 Worker。
- `parse.js` 处理全角字符、数字误识别、价格、折扣和名称；无法确定的字段保留为 `null`。
- `dictionary.js` 读取 `docs/data/product-names.txt`（UTF-8、每行一个标准名称），供图片导入和游戏采集共用。加载地址相对脚本解析，兼容 Pages 子路径；首次识别时与模型/图片处理并行加载，成功后在当前页面复用，使用 HTTP 缓存验证以获取新版本。加载超时为 5 秒，失败降级为原文及现有商品候选，下一次会重试。
- `pair.js` 根据文字坐标、列范围和主方向配对字段，结合红涨绿跌判断折扣符号；文字与颜色符号冲突时不猜测。
- `recognizer.js` 输出 `[{ name, price, discount }]`，不将内部坐标字段暴露给导入界面。


### 导入校验和合并

`merge.js` 将识别结果转成可编辑行。

`dictionary.js` 优先保留已有商品的准确名称，再匹配词典。名称比较会统一全半角并忽略空白；共同的“货组”后缀不计入相似度。自动纠正仅限词典中的标准名：去掉共同后缀后至少四个纯汉字、等长且只有一个字替换，并领先次选相似度至少 0.15。`OcrMerge.buildRows` 保留 `rawName`，有建议但未能可靠纠正的行默认不勾选；核对表可点击词典或已有商品候选。

核对后的名称完全匹配既有商品时更新折扣；没有完全匹配的名称新增商品，基础价格使用当前默认值。相似度匹配本身不直接更新商品；所有写入仍由用户确认导入。

实时采集在 `Engine.accept` 建立详情关联时复用同一名称匹配，但重复证据仍比较原始名称，纠正结果不能将不同的 OCR 读数合并为两帧一致。只有纠正后精确命中已建立商品、且原始读数重复确认时才建立上下文；词典不会新建商品，好友名不参与纠正。

识别价格只用于核对，不直接写入商品数据。预览时，识别价格与按折扣计算的价格相差超过 2 时显示不一致提示；


## 4. 测试环境与执行命令

### 首次配置

```
pip install playwright
playwright install chromium
```


### 自动化测试

```
# 默认运行 unit、app、ui、capture 四个测试页
python tests/run.py

# 只运行指定测试页，可一次指定多个
python tests/run.py unit
python tests/run.py app ui

# 真实 OCR 测试，默认测试集不包含它
python tests/run.py e2e

# 完整测试
python tests/run.py unit app ui e2e capture capture-ocr --browser msedge

# 使用本机已安装的 Edge，无需安装 Playwright Chromium
python tests/run.py --browser msedge

# 显示浏览器窗口以便调试
python tests/run.py app --browser msedge --headed

# 测试 JavaScript 覆盖率，生成 coverage/lcov.info
python tests/run.py --browser msedge --coverage
```


| 测试页 | 验证重点 |
| --- | --- |
| `unit` | 数字和符号解析、名称匹配、导入校验、坐标配对、颜色与区域检测 |
| `app` | 实际 Vue 页面中的价格与收益、商品和好友增删改、名称迁移、本地存储 |
| `ui` | 模拟识别结果下的导入交互、编辑、校验、取消与确认流程 |
| `e2e` | Canvas 合成图片上的真实 OCR、取消后重试、字段输出与跨卡片串价检查 |
| `capture` | 独立状态机、可控 OCR、模拟视频帧和 MediaStream、资源与取消、真实 Vue 核对及正式导入 |
| `capture-ocr` | 用户提供的 `imgs/friend-price/exp1.png`、`exp2.png`，0.7/1/1.3 倍缩放、边框裁剪，真实区域 OCR 的关键失败断言 |

测试退出码：`0` 表示通过，`1` 表示失败、页面错误或超时，`2` 表示未知测试页、缺少 Playwright 或浏览器启动失败。未捕获异常和大部分控制台错误也会导致失败。

真实 OCR 测试会输出 `SCORE` 和可能的 `MISS`。目前 `MISS` 只报告识别遗漏，不导致运行器失败，因此应同时查看分数与遗漏记录，不能只凭退出码判断识别质量。合成图片的中文字体也会影响结果。

