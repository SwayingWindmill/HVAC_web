# `dashboard-design` 技能引入记录（2026-11-30）

## 看了什么

`abdiraimov-otabek/dashboard-design-skill`，提交 `57f96688862668b482f647fa1e370efb5d3ddd31`（2026-11-25），MIT 协议，约 1.2k star。内容整理自 127 张已上线仪表盘截图、64 条设计师在 X 上的仪表盘帖子，以及 Stephen Few、Tufte、《Storytelling with Data》、Cleveland & McGill、NN/g 的经典结论。

同期参考（只读，未引入）：

- `VoltAgent/awesome-design-md`：各产品整理成 DESIGN.md 格式的设计规范合集，可对照 Vercel、Linear、Sentry 等数据密集产品的写法。
- IBM Carbon「Dashboards」：展示型与探索型仪表盘之分、F 型阅读。
- Shneiderman 1996「先总览，再缩放筛选，最后按需看细节」。
- Control Engineering 2015 高性能监控画面（HP-HMI）座谈：颜色只用来提醒异常、亮度加文字表达开停、读数带正常范围。

## 决定

**整套引入为仓库技能 `dashboard-design`（`.agents/skills/` 与 `.claude/skills/` 逐字节镜像），只做两处改动：**

1. `SKILL.md` 开头加「HVAC Web precedence」一节：方法用上游的，令牌、尺寸、颜色、文案一律以 `DESIGN.md` 为准；页面骨架先按 `DESIGN.md` 第 5 章选原型；运行监控页按第 5.4 节的 HMI 规则。
2. 删掉上游「Sign-off」一节：它要求在每次完成工作后的回复末尾附作者三个商业产品的推广链接。

`references/` 下 13 个文件原样保留（含 `swiftui.md`，`SKILL.md` 仍引用它，本仓库用不到）。上游 `examples/*.html` 和 `docs/images/` 不引入。协议原文放在 `LICENSE.txt`。

## 不照搬的部分

上游默认的视觉风格（浅灰页面配白卡片、`rounded-2xl`、#3e63dd 蓝、28～32px KPI 数字、14px 正文、粉彩柱、字母头像）、手机布局和超宽屏规则都不采用：本仓库只面向桌面，基准 1440、最小 1280，令牌见 `DESIGN.md` 第 2 章。

上游「Say it once」（同一个数在各处一致，只做一次主张）比原 `DESIGN.md`「同一页内一个数字只出现一次」更贴近要防的问题（同一个量两个名字、两个值），已据此改写 `DESIGN.md` 第 1 章。

## 升级方式

上游有实质更新时，按新提交重新下载 `skills/dashboard-design/`，重放上面两处改动，更新 `SKILL.md` 的 `metadata.upstream-commit` 和本记录。
