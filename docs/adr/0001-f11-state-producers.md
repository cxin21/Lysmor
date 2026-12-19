# ADR 0001 · F-11 冻结字段：登记「无生产者」而不是补造数值
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 日期：2026-12-16
- 状态：已采纳（用户授权「其他的你自己定」）
- 相关：docs/f11-field-audit-2026-12-16.md、runtime/fish_runtime/lifekernel/state_producers.py

## 背景

life_state 有 166 个业务字段，静态扫描（code/tools/scan_state_fields.py）显示只有 18 个有写入点，
148 个全仓没有任何赋值点——它们是出厂常量，却被提示词/面板当「实时身体信号」读。
运行时审计 /api/field-audit 只看到「这段时间没变」，分不清「慢变量」与「结构上没人写」。

## 决定

选 B（停消费口径）的**可验证子集**，不做 A（补造生理数值）：

1. 把静态扫描结果落成单一事实源 `runtime/fish_runtime/lifekernel/state_producers.py`
   （NO_PRODUCER / PRODUCERS，由 `scan_state_fields.py --emit-producers` 生成，不手改）。
2. `/api/field-audit` 把 frozen 拆成：
   - `declared_no_producer_count`：登记在册、结构性无写入者的字段（不再冒充异常）；
   - `unexplained_frozen_count`：有写入者却一直没动 —— 这才是要查的异常。
3. 不补造任何生理/情绪数值，也不把常量改成「看起来会动」的随机值。

## 未做与理由

- 不改 mood_prompt_core 的取数分支：这些字段的默认值本来就是各分支写死的默认值，
  删分支对行为没有可测差异，却会大面积改她的人格计算，风险大于收益。
- 不新增写入者：疼痛/经期/膀胱等在 physiology 上没有可信依据，补就是编数字。

## 验证

- `python code/tools/scan_state_fields.py` → total 166 / with_writer 18 / no_writer 148
- 重启鱼脑后 `GET /api/field-audit` 应返回 declared_no_producer_count ≈ 148，
  unexplained_frozen_count 只应包含 18 个有写入者里确实未动的（慢变量）。
