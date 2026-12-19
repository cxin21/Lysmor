# 社交档案与关系网：实现契约（2026-12-18）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；canonical 配套契约，隶属社交主题 canonical

> 配套设计：[design-social-profiles-and-network-2026-12-18.md](design-social-profiles-and-network-2026-12-18.md)。本文件是并行实现用的接口契约，所有模块按此对齐；设计正文优先于本契约。

## 1. 事实源与目录

- 数据根 `data_root`：`LYSMOR_DATA_DIR` / `FISH_DATA_ROOT` 环境变量优先；否则本仓库 `data/`（若其下存在 `lifekernel/state/life_state.json`），再退回 `runtime/fish_runtime`。
- 唯一社交状态域：`<data_root>/state/social/`
  - `events.jsonl`：只追加事件账本（唯一事实源）。每行一个 JSON 事件。
  - `snapshot.json`：由账本确定性重建的读快照（原子替换写）。`revision` = 已应用事件数，`digest` = 账本字节 sha256。
  - `voiceprints/`：声纹保管区（独立账本，见 §5）。向量与原始音频绝不进 `events.jsonl` / `snapshot.json` / 提示词。
- 单写者：只有 `runtime/fish_runtime/lifekernel/social/` 这个 Python 包可写 `events.jsonl` / `snapshot.json`。Node 插件、提示词、界面、维护脚本全部只读或调用该包。
- 测试绝不碰真实 `data/`：一律使用临时目录并显式传 `data_root=` 或设置环境变量。

## 2. 事件信封与权限（`social/authority.py`, `social/ledger.py`）

事件：`{id, seq, recorded_at, kind, writer, basis, confidence, evidence, actor?, payload}`。
- `writer` 只能由调用 API 的代码显式传参，来自 `preset | owner | self | agent`（`agent` = 整理任务/模型推断）。绝不从事件 payload/HTTP 请求体里读取 writer 来提权。
- `evidence`: `[{type: 'message'|'memory'|'life_event'|'user_statement'|'preset', id/ref, note?}]`。
- 权限矩阵（`authority.py` 强制；违反抛 `AuthorityError`）：
  - 确定层（`layer='confirmed'`）：只有 `preset` / `owner` 能写；`preset` 不得覆盖已存在的 owner 纠正锁定（同值幂等跳过，不同值抛 `AuthorityError` 且不落盘）。
  - 认识层（`layer='learned'`）：`preset/owner/self` 可写；`agent` 不能直接写 learned。
  - 提案层（`layer='proposed'`）：`agent` / `self` 可写；永不进入 `current` 生效值，只出现在 `proposals` 与历史里。
  - 硬字段（`formal_name`, `kinship`, `owner_relation`, `is_owner`, `boundary`, `formal_address`, `intro_formal`, 关系 kind 的确定层）：`self` 只能以 `proposed` 写入；`self` 写 `learned` 仅限软字段（`impression`, `recent`, `closeness`, `shared_experience`, `nickname_heard`, `clue`, `relationship_metrics` 等）。实现须有一张明确的 `HARD_FIELDS`/`SOFT_FIELDS` 表，未知字段默认按硬字段处理（fail-closed）。
  - 人物、关系、称呼、合并/拆分/归档/恢复/删除、提案裁决：按设计 §2.3 矩阵。`merge` / `split` / `delete` / `decide_proposal` 仅 `owner`（preset 只用于初始）。`archive`/`restore` 允许 `owner`；`self` 只能降低主动提起频率（软认识 `closeness`/`dormant_hint`），不能改 `status`。`agent` 只能提出 `layer='proposed'` 的条目/合并建议。
- 纠错锁定：`owner` 的 confirmed 写入（claim 或 address 的 direct/intro）立即生效并在 `locks` 记录 `{value, event_id, at, by}`。之后非 owner 对同一 `(subject_type, subject_id, field)` 的 confirmed 写入一律拒绝；相反证据只能作为 proposed 保留在 `proposals`。owner 再次 confirmed 可覆盖并更新 lock。
- 同层新 claim 自动把该 `(subject_type, subject_id, field, layer)` 旧的 active claim 置为 `superseded` 并填 `supersedes`。事件不可改、不可删。
- 幂等：`event_id` 重复时直接返回既有事件不重复追加。并发安全：进程内锁 + 跨进程文件锁（Windows `msvcrt.locking`；其他 `fcntl.flock`），快照原子替换（临时文件 + `os.replace`）。

### 2.1 事件 kind（最小集合）

- `person.created` payload: `{person_id, display_name, provisional: bool, is_owner?: bool}`；`owner/preset` 可建非 provisional（或 provisional 初识卡）；`self` 只能建 `provisional=true` 的初识卡（必须带 basis/evidence 或说明来源），不能设 `is_owner`；`agent` 只能 proposed（不直接建人）。`person_id`：主人建档可用 slug/自定；自动生成用 `p_<12位十六进制>`（与姓名解耦）。`is_owner=true` 只允许 `preset/owner`，且全库最多一个 owner。
- `person.updated` payload: `{person_id, patch: {display_name?, aliases?, notes?, is_owner?}}`：硬资料仅 `owner`（`preset` 仅初始）；`self` 只能追加 `learned` claim 而非 patch。
- `claim.recorded` payload: `{claim_id, subject_type: 'person'|'self', subject_id, field, value, layer, supersedes?}`。
- `claim.retracted` payload: `{claim_id, reason}`：owner 可撤回任意；self 只能撤回自己写的 learned/proposed；agent 不能撤回。
- `relation.asserted` payload: `{relation_id, from, to, kind, layer, supersedes?}`；`from`/`to` 可是 `self` 或已存在活跃人物 ID。`kind` 例如 `family`, `friend`, `colleague`, `neighbor`, `classmate`, `acquaintance`, `partner`, `other`。confirmed 仅 owner/preset；learned 仅 owner/self；proposed 仅 agent/self。
- `address.set` payload: `{address_id, speaker: 'self', addressee, context='default', direct?, intro?, formal: bool, layer}`。confirmed 仅 owner/preset；self 只能 layer='learned'（她当下的叫法）；agent 只能 proposed。
- `person.merged` payload: `{merge_id, source_ids: [...], target_id}`（owner）：`source_ids` 状态置 `merged`、`merged_into=target_id`；其 claims/relations 的读取归属投影到 target（历史保留），别名并入 target。
- `person.split` payload: `{merge_event_id, reason?}`（owner）：撤销该次合并，恢复 source 人物为 active，还原其归属（可重放）。
- `person.archived` / `person.restored` payload: `{person_id}`（owner；preset 仅初始）。
- `person.deleted` payload: `{person_id, reason?, purge?: true}`（owner）：状态 `deleted`，读快照与提示词只留最小墓碑（id、deleted_at），不再包含姓名/认识/证据/称呼；同时触发声纹清理（若 voiceprints 模块存在则联动，否则由调用方调用 `sync_with_ledger`）。
- `proposal.decided` payload: `{proposal_id, decision: 'accepted'|'rejected', note?, corrected_value?}`（owner）：接受后把对应 proposed claim/relation/merge 转为 confirmed/执行；拒绝则标 rejected。
- `claim.staled` payload: `{claim_id, reason}`：仅 `agent`/`self` 对非 confirmed 的 learned 软字段做过期标记；不得动 confirmed。

## 3. Python 公共 API（`social/__init__.py` 导出）

```python
class SocialError(Exception): ...
class AuthorityError(SocialError): ...
class ValidationError(SocialError): ...
class NotFoundError(SocialError): ...

class SocialStore:
    def __init__(self, data_root=None): ...
    data_root: str; social_dir: str; events_path: str; snapshot_path: str
    def append(self, kind, payload, *, writer, basis='', confidence=None, evidence=None, actor=None, at=None, event_id=None) -> dict
    def create_person(self, *, writer, display_name, person_id=None, provisional=None, is_owner=False, basis='', evidence=None, confidence=None, actor=None) -> dict
    def update_person(self, person_id, patch, *, writer, basis='', evidence=None) -> dict
    def record_claim(self, subject_type, subject_id, field, value, *, layer, writer, basis='', confidence=None, evidence=None, actor=None, claim_id=None) -> dict
    def retract_claim(self, claim_id, *, writer, reason='', basis='') -> dict
    def set_address(self, *, addressee, speaker='self', context='default', direct=None, intro=None, formal=True, layer='confirmed', writer, basis='', evidence=None) -> dict
    def add_relation(self, *, from_id, to_id, kind, layer, writer, basis='', confidence=None, evidence=None) -> dict
    def propose_claim(self, subject_type, subject_id, field, value, *, writer='agent', basis='', confidence=None, evidence=None, actor=None) -> dict
    def propose_relation(self, *, from_id, to_id, kind, writer='agent', basis='', confidence=None, evidence=None) -> dict
    def propose_merge(self, source_ids, target_id, *, writer='agent', basis='', evidence=None) -> dict
    def decide_proposal(self, proposal_id, *, accept, writer='owner', basis='', corrected_value=None, note='') -> dict
    def merge_persons(self, source_ids, target_id, *, writer='owner', basis='', evidence=None) -> dict
    def split_merge(self, merge_event_id, *, writer='owner', reason='') -> dict
    def archive_person(self, person_id, *, writer='owner', basis='') -> dict
    def restore_person(self, person_id, *, writer='owner', basis='') -> dict
    def delete_person(self, person_id, *, writer='owner', basis='', reason='') -> dict
    def rebuild_snapshot(self) -> dict
    def read_snapshot(self, *, rebuild_if_stale=True) -> dict
    def events(self, *, person_id=None, limit=None, since_seq=None) -> list[dict]
    def get_person(self, person_id, *, include_history=True) -> dict | None
    def status(self) -> dict

def get_store(data_root=None) -> SocialStore: ...
def resolve_address(data_root=None, *, speaker='self', addressee=None, context='default') -> dict: ...
def resolve_owner(data_root=None) -> dict: ...
```

### 3.1 snapshot.json 形状（schema_version = 1）

```json
{
  "schema_version": 1, "revision": 12, "last_event_id": "evt_...", "digest": "sha256:...",
  "self": {"id": "self", "name": "小满"},
  "owner_id": "p_owner",
  "persons": {
    "p_owner": {
      "id": "p_owner", "display_name": "阿澈", "provisional": false, "is_owner": true,
      "status": "active", "merged_into": null, "aliases": ["..."],
      "claims": {"formal_name": [{"id": "clm_...", "event_id": "evt_...", "subject_type": "person", "subject_id": "p_owner", "field": "formal_name", "value": "阿澈", "layer": "confirmed", "status": "active", "writer": "owner", "basis": "owner_explicit", "confidence": 1.0, "evidence": [], "recorded_at": "ISO", "supersedes": null, "locked": true}]},
      "current": {"formal_name": {<同 claim 对象>}},
      "relations": [{<relation>}], "addresses": [{<address>}], "aliases": ["..."]
    }
  },
  "relations": {"rel_...": {"id": "rel_...", "from": "self", "to": "p_owner", "kind": "family", "layer": "confirmed", "status": "active|superseded|rejected|ended", "writer": "owner", "basis": "...", "confidence": 1.0, "evidence": [], "recorded_at": "ISO", "supersedes": null}},
  "addresses": {"addr_...": {"id": "addr_...", "speaker": "self", "addressee": "p_owner", "context": "default", "direct": "阿澈", "intro": "这是阿澈，我的家人", "formal": true, "layer": "confirmed", "status": "active", "writer": "owner", "basis": "...", "recorded_at": "ISO"}},
  "resolved": {"self>p_owner": {"speaker": "self", "addressee": "p_owner", "context": "default", "direct": "阿澈", "direct_certainty": "confirmed", "text": "阿澈", "intro": "这是阿澈，我的家人", "intro_certainty": "confirmed", "relation": "家人", "relation_kind": "family", "relation_certainty": "confirmed", "source": "owner|preset|learned|none", "neutral": false}},
  "proposals": [{"id": "clm_...", "kind": "claim|relation|merge", "status": "pending|accepted|rejected", "writer": "agent", "summary": "...", "subject_type": "person", "subject_id": "p_...", "field": "...", "value": ..., "layer": "proposed", "basis": "...", "confidence": 0.4, "evidence": [], "created_at": "ISO", "decided_at": null, "decided_by": null, "decision_note": "", "relation": {...}?, "merge": {...}?}]
  "locks": {"person:p_owner:formal_name": {"value": "阿澈", "event_id": "evt_...", "at": "ISO", "by": "owner"}},
  "stats": {"persons_active": 1, "persons_archived": 0, "persons_provisional": 0, "relations_active": 1, "pending_proposals": 0, "events": 12}
}
```

- `current` 仅含生效条目：优先级 `confirmed > learned`，`proposed` 永不进入；被 `superseded/retracted/rejected/stale` 的条目不生效。决定性选择用 `recorded_at`/`seq` 后者胜同层。
- `resolved` 的称呼优先级：owner confirmed（锁定）> preset confirmed > 最新 learned（`direct_certainty='learned'`, `neutral=false` 但语气须谨慎）> 无（`text='你'` 若对象是 owner，否则 `'对方'`；`direct_certainty='none'`, `neutral=true`）。`intro` 由确认的 intro 字段给出；没有则 `null`，不合成亲属称谓。关系 `relation` 的中文映射：family→家人，friend→朋友，colleague→同事，neighbor→邻居，classmate→同学，acquaintance→认识的人，partner→伴侣，other→其他。
- `resolve_address` 返回 `resolved['self>'+addressee]` 的副本；未知 addressee 返回中性回退（不抛错、不编造）。`resolve_owner` 返回 owner 的 resolved；无 owner 时 `{text:'你', direct_certainty:'none', neutral:true, intro:None, relation:None}`。
- `deleted` 人物在 `persons` 中只保留 `{id, status:'deleted', deleted_at, merged_into:null}`；姓名、claims、relations、aliases、addresses 全部不出现。
- `merged` 人物：`status='merged', merged_into=target`，不参与 resolved 候选与主动提示选择；target 的 `aliases` 包含 source 的 display_name 与别名。

### 3.2 迁移（`social/migrate.py`）

`migrate_from_legacy(data_root, *, apply=False) -> dict`：账本为空且 `apply=True` 时，从 `state/persona/*`、`state/relationship.json` 生成初始 preset/owner 事件：主人固定人物 ID `p_owner`（姓名由 `identity_anchor.txt` 的「叫用户『X』」或默认 `阿澈` 解析）；`formal_name` confirmed；`relation self→p_owner kind=family` confirmed；`address self→p_owner direct=姓名, intro='这是{姓名}，我的家人'`；`relationship_metrics`（trust/affection/dependence/loneliness/level，来自 relationship.json）作为 learned；记录 `basis='legacy_migration'` / evidence `state/relationship.json`。幂等：已有事件则不改动。`apply=False` 只返回计划。只写 `state/social/`，不覆盖旧文件。CLI：`python -m social.cli status|rebuild|migrate [--apply]|show <person_id>`（在 `lifekernel` 为 sys.path 时可 `python -m social.cli`）。

## 4. 提示词 / 称呼消费方契约

- Python 与 Node 都只能**读** `snapshot.json`（Python 用 `read_snapshot()`/`resolve_*`；Node 直接读文件，带 mtime/size 缓存与损坏降级，绝不写）。
- 提示词模板不得再含默认「爸爸/老爸」字面量或断言「阿澈是家人、称呼阿澈」；一律通过语义槽位由 `resolve_owner`/`resolve_address` 渲染。稳定前缀只放小满自我人格（identity 只描述「我是谁」与底线，不再写「阿澈是谁/怎么叫他」）；动态相关人物放每步易变区（按需：当前用户、本句提到的人、必要时一层关系），带 certainty 标记（确定/她的认识/未定）。
- 无快照时（未迁移的旧部署）：消费方必须降级为中性称呼「你」，不得回退到旧「爸爸/老爸」默认值，也不得把人物断言写死。
- Node 快照契约：`dsh-plugin/lysmor-companion/src/social.js` 导出 `readSocialSnapshot(opts)`、`resolveAddress(snapshot, {speaker='self', addressee})`、`renderRelevantPeople(snapshot, {names/text, ownerId, limit})`；对损坏/缺失快照返回 `{ok:false, reason}`，渲染为中性提示或无注入，不抛异常、不阻断会话。

## 5. 声纹保管区（`social/voiceprints.py`；独立账本，不进 snapshot）

- 目录 `<data_root>/state/social/voiceprints/`：`custody.jsonl`（只追加元数据账本：同意、登记、匹配决策、更新版本、隔离、解绑、删除墓碑）、`templates/<template_id>.npy`（float32 归一化向量，仅本地；**不存任何原始音频**）。
- `class VoiceprintCustody(data_root=None)`：
  - `record_consent(person_id|None, *, status='granted', scope=('enroll','auto_update'), method='explicit_in_call', by='owner', evidence=None, subject_label=None, notice_ref=None) -> consent`；`revoke_consent(consent_id, by='owner')`。
  - `enroll(person_id, embedding, *, consent_id=None, model='wespeaker_resnet34', model_version='', channel='default', quality=..., writer='owner', status='confirmed'|'acquaintance'|'pending', bind='owner_confirm'|'self_initial'|'auto_update', evidence_ref=None) -> template`：无有效同意（未撤销且 scope 包含 enroll / 通话告知不反对的记录）→ 抛 `ConsentError`，不落向量。新初识绑定写 `status='acquaintance'`，且只允许 writer='self' 或 'owner' 经由同意策略。
  - `match(embedding, *, model='wespeaker_resnet34', model_version='', channel=None, auto_learn=False) -> {decision: 'confirmed'|'acquaintance'|'ambiguous'|'unknown'|'uncalibrated', person_id, template_id, score, margin, candidates:[...], reason}`：只比较同模型+同 version 的 active 模板；任何归档/合并/已删除/隔离人物不参与；无校准阈值时仅返回 candidates 且 `decision='uncalibrated'`（不自动确认）；`confirmed` 要求 score>=threshold 且 margin>=margin_threshold；落在两者之间→ambiguous；低于→unknown。阈值读取 `calibration.json`（由 `calibrate()` 写）；测试可显式传 `thresholds={...}` 或写临时校准文件。
  - `calibrate(samples, *, model, model_version, threshold=None, margin_threshold=None, provenance='...')`：从带标签样本计算/写入校准；不接真实授权数据不得伪造生产阈值（默认无 calibration 文件）。
  - `consider_update(template_id_or_person_id, embedding, *, quality, ...)`：自动更新门槛（同意 scope 含 auto_update、质量达标、与现有模板一致且明确 confirmed 匹配、非边缘样本）；产出新模板版本，旧版保留 `superseded_by` 可回滚；不合格样本拒绝且不降级现有模板。
  - `bind(template_id, person_id, *, by='owner', basis='')` / `reject(template_id?, candidate_person_id, *, by='owner', reason='')`（隔离错误绑定/候选，模板不再用于认人）/ `unbind(person_id=|template_id=, by='owner')` / `delete_person_voiceprints(person_id, *, by='owner')`（删向量文件、删索引条目，只留无生物特征墓碑）。
  - `sync_with_ledger(store) -> dict`：按账本事件处理生命周期：人物 deleted → 清除其全部模板/同意并写墓碑；merged → 模板归属迁移到 target 或按策略隔离（记录在案）；split → 涉及被拆分的模板隔离待重新确认；archived → 排除匹配。重复调用幂等。
  - `status(person_id=None) -> dict`：只返回可展示元信息（模板数、状态、版本、最近匹配时间、同意状态、是否允许自动学习），绝不返回向量。
  - CLI 或维护入口后续再接通话与人物志。

## 6. 并行分工与文件边界（Wave 1）

- `social-core`：`runtime/fish_runtime/lifekernel/social/{__init__,errors,authority,ledger,snapshot,resolve,migrate,cli}.py` + `tests/test_social_{ledger,authority,resolver,migration}.py`。
- `voiceprint-custody`：`runtime/fish_runtime/lifekernel/social/voiceprints.py` + `tests/test_social_voiceprints.py`（不改 `__init__.py` 等其他核心文件；核心若未就绪按本契约编写）。
- `node-plugin`：`dsh-plugin/lysmor-companion/src/social.js`（新）、`src/persona.js`、`src/section.js`、必要时最小改 `src/index.js` 接线、`tests/social-*.test.mjs` 与夹具；构建产物 `lib/` 同步。
- 任何代理不得 `git checkout/reset/clean`、不得修改无关脏文件、不得写真实 `data/`。

