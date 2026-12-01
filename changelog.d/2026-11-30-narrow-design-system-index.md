---
date: 2026-11-30
category: 改进
---
- 网页设计索引只记录设计契约：`components/ui` 只列带变体或使用规则的模块，不再逐个列导出名，给图表文件加个普通常量也不用重新生成索引；页面原型的推荐组件、建造三步流和定制升级阶梯统一写在 `DESIGN.md` §5.3 与 §5.7，索引只放链接。
- 删除没人读的 `apps/hvac-web/design-system-index.json`，设计索引只生成 `docs/architecture/web-design-system-index.md` 一份，并行改动时少一个冲突文件。
