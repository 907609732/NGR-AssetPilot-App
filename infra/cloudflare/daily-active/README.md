# NGR AssetPilot 日活统计（Cloudflare）

独立的 Cloudflare Worker + D1，复用官方 Wrangler、D1 bindings 和 Rate Limiting API。不依赖阿里云服务器，不往桌面包加入后台密钥或网站分析 SDK，也不修改现有官网。

## 统计口径

- 时区固定为 `Asia/Shanghai`。正式打包版本的主窗口实际显示且未最小化时，记录当天一次活跃；托盘后台挂着不产生新一天记录。
- 没有账户登录，因此“使用人数”指去重设备/本地软件数据实例数。同一设备一天重启、重复打开、同日升级只算一次；多人共用一套数据只算一个，清除本地数据会产生新标识。
- 本地保存随机种子，每天派生不同的 SHA-256 标识。网络只发送 `{schema, day, deviceDayId, version, edition}`，不发送种子、姓名、图片、文件路径、操作内容、MAC 或硬件序列号。
- 开发版、测试版、源码运行、E2E 验收环境不参与正式计数。
- 最多补报今天及之前 6 天的真实使用记录。不推测从未记录的日期；旧版安装包没有此功能，无法回填历史日活。
- 服务器以 `(day, device_day_id)` 唯一约束去重。触发器和首次插入在同一事务中增加汇总；同日升级归入当天首次上报的版本。
- 原始每日标识保留 7 天，日汇总和版本汇总保留 400 天；定时任务仅删除过期明细，不会回减历史汇总。
- 版本分布显示所选期间的“设备天”，不是整个期间去重人数。

## 接口与管理页面

当前正式接收地址：`https://assetpilot-stats.4444520.xyz/v1/active`，管理入口：<https://assetpilot-stats.4444520.xyz/dashboard>。Cloudflare 自行管理该独立子域名的 DNS 与 TLS，没有修改其他站点；`workers.dev` 备用地址在本机网络连接失败，客户端使用已验证的独立域名。

- `POST /v1/active`：只收固定 JSON，最大 1 KiB；成功或重复返回 `{ok:true,day}`，客户端得到匹配日期确认后才标记完成。
- `GET /health`：不包含个人数据的数据库健康检查。
- `/` 或 `/dashboard`：管理页面。输入管理员口令后，浏览器用 `Authorization: Bearer` 读取 `/v1/stats?days=30`，可选择近 7/30/90 天及导出 CSV。
- 管理口令仅存 Cloudflare Worker Secret `ADMIN_TOKEN` 和管理员自己的本地交付文件；不得放在桌面 JSON、源码、GitHub、聊天记录或安装包内。未设置口令时统计查询拒绝访问。
- 页面不将口令写进 URL、localStorage 或 cookie，刷新页面需重新输入。点击“退出查看”会清除页面内口令和数据。
- 对采集和管理查询分别使用 Cloudflare 边缘限流；共享出口首次集中启动可能触发延迟，客户端会在退避后补报。IP 仅用于临时限流键，不写入 D1 或应用日志；Cloudflare 网络基础设施仍按其服务规则处理请求元数据。
- 未开启跨域访问，Worker 日志采集关闭，不记录请求内容。公开的采集端无法把伪造客户端等同于已认证用户，因此适合产品日活观察，不用作计费或实名审计。

## 维护与部署

在仓库根目录运行，沿用 `website/` 已安装的官方 Wrangler：

```powershell
# 先做源码测试和打包检查
node --test tests/daily-active-worker.test.mjs tests/daily-active-client.test.mjs tests/daily-active-settings.test.mjs
& website/node_modules/.bin/wrangler.cmd deploy -c infra/cloudflare/daily-active/wrangler.jsonc --dry-run

# 首次创建数据库后把 database_id 填入 wrangler.jsonc
& website/node_modules/.bin/wrangler.cmd d1 migrations apply DB -c infra/cloudflare/daily-active/wrangler.jsonc --remote
& website/node_modules/.bin/wrangler.cmd deploy -c infra/cloudflare/daily-active/wrangler.jsonc
# 口令由管理员在交互提示中输入，不要放在命令参数、脚本或公开文件中
& website/node_modules/.bin/wrangler.cmd secret put ADMIN_TOKEN -c infra/cloudflare/daily-active/wrangler.jsonc
```

部署后把公开 HTTPS `/v1/active` 地址登记至 `desktop/shared/daily-active-config.json`。该文件只有公开地址，没有管理员凭据；正常桌面打包会自动包含它。

首次上线前跑隔离 D1 的插入、重复、跨日、拒绝非法字段及鉴权测试；线上验收只读 `/health` 和真实统计，不插入假用户。正式版发布后可用真实打开行为确认计数。

Worker 和 D1 使用当前账户已有的免费额度，不开通付费计划。额度与同一账户其他项目共享：请求、读写及存储限额以 Cloudflare 控制台为准。日活与数据库写入行数不是 1:1，汇总触发器、索引及清理也计入使用量。超过免费额度时可能暂时统计失败，软件正常功能不受影响。

官方参考：[Workers 价格](https://developers.cloudflare.com/workers/platform/pricing/)、[D1 价格](https://developers.cloudflare.com/d1/platform/pricing/)、[D1 入门](https://developers.cloudflare.com/d1/get-started/)、[边缘限流绑定](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)。Cloudflare Web Analytics 目前不支持自定义事件，不能直接替代按设备去重的桌面日活。

统计数据属于独立 Worker，不受主软件重装和官网部署影响。换数据库前导出备份；密钥丢失使用 `wrangler secret put ADMIN_TOKEN` 轮换，桌面客户端无须跟着更新。
