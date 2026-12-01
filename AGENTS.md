# 工作区目录

- 本地构建文件、缓存、临时文件、开发日志和打包产物分别放在 `.local/build/`、`.local/cache/`、`.local/tmp/`、`.local/logs/` 和 `.local/artifacts/`。
- 桌面 UI 图片放在 `app/UI/`，品牌图标使用 `brand/`，教程配图使用 `tutorials/`。独立官网公开资源使用 `website/public/`，框架输出沿用官网目录中的标准位置。
- 根目录 `build/` 保存打包配置。日报样本和文档资料分别保存在 `日报样本/` 和 `docs/`。
- 设计参考图放在 `app/UI/design/`，演示文稿用的界面截图放在 `app/UI/presentations/`。这两类素材不进入桌面安装包。此 E 盘工作区的官网 dist 及两个 Wrangler 目录通过 Windows 目录联接指向 `.local/`。
