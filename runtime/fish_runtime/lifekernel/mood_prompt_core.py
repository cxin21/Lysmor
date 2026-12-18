# -*- coding: utf-8 -*-
"""纯 mood prompt 核心（P1 换血）。

只保留 prompt 需要的纯计算；不包含 _react/_drift/_save/_queue_memory/
_qzone 等行为、记忆、平台副作用。
"""
from __future__ import annotations

def _fnum(value, default):
    """数值取值：只有 None 才用默认值。

    为什么不用 `v or default`：0.0 / 0 是**合法值**（精疲力尽、自我价值 0），
    用 or 会被默认值覆盖 —— 她的「没力气了」会被当成「还行」。
    """
    if value is None:
        return float(default)
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


import logging

LOG = logging.getLogger(__name__)

import datetime
import json
import math
import os
import random
import random as _random
import re
import sys
import time


# ---- 称呼 / 关系：唯一来源是社交账本（social.resolve_owner） ----
# 模板里只允许出现语义槽位：{owner} = 直接称呼（中性回退「你」），
# {owner_ref} = 第三人称指代（中性回退「对方」）。最终文本在 _prompt / 各
# 说明块输出前统一渲染；每次调用都重新解析，绝不缓存旧称呼。
_NEUTRAL_OWNER = {
    "text": "你",
    "direct": None,
    "direct_certainty": "none",
    "neutral": True,
    "intro": None,
    "intro_certainty": "none",
    "relation": None,
    "relation_kind": None,
    "relation_certainty": "none",
    "source": "none",
}


def _resolve_owner_fn():
    """导入 social.resolve_owner；mood core 也可能被 importlib 单独加载，不依赖 sys.path 顺序。"""
    try:
        from social import resolve_owner as _fn
        return _fn
    except Exception:
        try:
            from lifekernel.social import resolve_owner as _fn
            return _fn
        except Exception:
            here = os.path.dirname(os.path.abspath(__file__))
            if here not in sys.path:
                sys.path.insert(0, here)
            from social import resolve_owner as _fn
            return _fn


def _current_data_root():
    """每次调用重新读环境变量：data_root 切换后立即生效，不缓存旧称呼。"""
    for _key in ("LYSMOR_DATA_DIR", "FISH_DATA_ROOT", "FISH_ROOT"):
        _val = os.environ.get(_key)
        if _val:
            return os.path.abspath(_val)
    return None


def resolve_owner_snapshot(data_root=None, resolver=None):
    """只读社交账本，返回 resolve_owner 的结构；任何异常都降级为中性而不抛错。"""
    try:
        fn = resolver or _resolve_owner_fn()
        root = data_root if data_root is not None else _current_data_root()
        resolved = fn(root) if root is not None else fn()
        if isinstance(resolved, dict):
            return resolved
    except Exception as exc:  # noqa: BLE001
        try:
            LOG.debug("social resolve_owner 失败，使用中性称呼：%s", str(exc)[:120])
        except Exception:
            pass
    return dict(_NEUTRAL_OWNER)


def owner_context(resolved=None, data_root=None, resolver=None):
    """把 resolve_owner 的结果归一化为模板槽位与确定度（不缓存）。"""
    if resolved is None:
        resolved = resolve_owner_snapshot(data_root=data_root, resolver=resolver)
    if not isinstance(resolved, dict):
        resolved = dict(_NEUTRAL_OWNER)
    certainty = str(resolved.get("direct_certainty") or "none")
    text = resolved.get("text")
    neutral = (bool(resolved.get("neutral")) or certainty == "none"
               or not isinstance(text, str) or not text.strip())
    if neutral:
        direct = "你"
        ref = "对方"
    else:
        direct = text.strip()
        ref = direct
    relation = resolved.get("relation")
    if not isinstance(relation, str) or not relation.strip():
        relation = None
    intro = resolved.get("intro")
    if not isinstance(intro, str) or not intro.strip():
        intro = None
    return {
        "resolved": resolved,
        "direct": direct,
        "ref": ref,
        "certainty": certainty if not neutral else "none",
        "neutral": neutral,
        "relation": relation,
        "relation_certainty": str(resolved.get("relation_certainty") or "none"),
        "intro": intro,
        "intro_certainty": str(resolved.get("intro_certainty") or "none"),
    }


def render_owner_slots(text, ctx):
    """渲染语义槽位：{owner} 直接称呼（中性=你），{owner_ref} 第三人称（中性=对方）。"""
    if not text:
        return text
    return str(text).replace("{owner_ref}", ctx["ref"]).replace("{owner}", ctx["direct"])


def render_owner_block(resolved=None, data_root=None, resolver=None, ctx=None):
    """从账本确定度渲染称呼 / 关系说明块；提示词里所有称呼与关系断言只出自这里。"""
    ctx = ctx or owner_context(resolved=resolved, data_root=data_root, resolver=resolver)
    lines = ["【称呼与关系（来自社交账本，优先级最高）】"]
    if ctx["neutral"]:
        lines.append("你现在没有确定的称呼约定：直接称呼用户时用「你」，提到用户时用「对方」；不要自己猜名字，也不要用没有确认过的亲属称呼。")
    elif ctx["certainty"] == "confirmed":
        lines.append("你现在对用户的称呼是「%s」，这是已经确认的约定；所有称呼都用「%s」，不要自己猜或换成别的。" % (ctx["direct"], ctx["direct"]))
    else:
        lines.append("你现在平时会叫用户「%s」——这只是你自己目前的叫法（尚未确认），不是确定事实，不能当成正式称呼；如果对方纠正就按对方说的来，不确定时直接用「你」。" % ctx["direct"])
    if ctx["relation_certainty"] == "confirmed" and ctx["relation"]:
        lines.append("你和用户的关系已经确认：%s。" % ctx["relation"])
    elif ctx["relation_certainty"] == "learned":
        lines.append("你对你们的关系有自己的认识和感受；这只是你自己的认识，尚未确认，不要当成确定事实或正式关系来说。")
    else:
        lines.append("你和用户是什么关系目前没有确定信息，不要自己下结论或编造关系。")
    intro = ctx.get("intro")
    if intro and ctx["intro_certainty"] == "confirmed":
        # H-6: intro 的姓名/关系一致性已由 social.resolve_owner 单源校验
        # （formal_name/display_name/别名/direct 任一已知名 + 关系一致）。
        # 消费方直接信任 resolver 的 intro / intro_certainty，不再用
        # direct in intro 二次过滤——否则正式名介绍（direct=明明、
        # formal_name=小明）会被 Python 提示词误丢，与 Node 消费方不一致。
        lines.append("向别人介绍时可以说：「%s」。" % intro)
    return "\n".join(lines)


class _Logger:
    def debug(self, *a, **k): pass
    def info(self, *a, **k): pass
    def warning(self, *a, **k): pass


logger = _Logger()

# 数据根：优先 LYSMOR_DATA_DIR（与 houseviz 同一约定），其次 FISH_DATA_ROOT / FISH_ROOT，最后代码根。
_DATA = (os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT") or os.environ.get("FISH_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DAD_CHAT_BEAT = os.path.join(_DATA, "state", "persona", "dad_chat.json")
POSITIVE = ("喜欢你", "爱你", "乖", "宝贝", "可爱", "想你", "贴心", "厉害", "棒", "谢谢", "亲亲", "抱抱")
NEGATIVE = ("烦", "滚", "闭嘴", "别烦", "没空", "讨厌", "笨", "丑", "生气")
FOOD = ("吃", "奶茶", "饿", "饭", "蛋糕", "零食", "甜",
        "面", "粉", "肉", "菜", "蛋", "汤", "粥", "饺子", "汉堡",
        "火锅", "烧烤", "水煮肉片", "水煮鱼", "麻辣烫", "酸菜鱼", "包子", "馒头", "水果", "牛奶", "咖啡", "可乐",
        "果汁", "饼干", "巧克力", "鸡", "鱼", "虾", "西瓜", "苹果",
        # 2026-11-01 补：这些也常被拿来喂，但以前不算"食物词"，投喂就漏了
        "外卖", "鸡腿", "薯条", "披萨", "面包", "米饭", "糖", "串", "锅贴", "煎饼",
        "一半")   # "分你一半"这种，没有具体菜名也得算
DISH_VERBS = ("放了", "留了", "做了", "买了", "点了", "煮了", "盛了",
              "端了", "带了", "存了", "塞了", "冻了", "热了")
DISH_RE = None
DISH_STRIP_HEAD = ("一点", "一份", "一碗", "一盒", "一盘", "两个", "几个", "点", "些")
DISH_STRIP_TAIL = ("吧", "哦", "哈", "呀", "了", "呢", "啊")
FEED_HINTS = ("给你", "喂你", "喂我", "投喂", "请你", "买给", "留了", "点了", "做好了",
              "一起吃", "端来", "尝一口", "咬一口", "带你吃",
              "给我吃", "让我尝", "尝尝", "张嘴", "第一口", "夹给", "留给你",
              # 2026-11-01 补：直接被叫去吃饭的说法。
              # 特意避开"吃饭了"，否则"我去吃饭了"会被误判成喂她。
              "吃饭啦", "开饭", "上菜", "宝宝吃", "鱼鱼吃", "小雨吃", "崽崽吃",
              "来吃", "吃吧", "分你", "分给", "喂到", "一起吃", "快吃")
ATTENTION = ("语音", "陪我", "在吗", "想我", "理我", "说话")
FUN = ("哈哈", "好玩", "可爱", "开心", "笑死", "有趣")
FRIGHT = ("吓死", "吓我一跳", "突然", "摔", "撞", "流血", "疼", "受伤",
          "救护车", "医院", "急诊", "车祸", "危险", "小心", "颤抖", "发抖")
WORRY_ABOUT = ("军训", "加班", "这么晚", "还没回", "没回消息", "不舒服", "发烧",
               "感冒", "生病", "出事", "差点", "累坏", "注意安全", "担心",
               "熬", "通宵", "淋雨", "中暑")
EXISTENTIAL = ("死", "去世", "离开我", "消失", "不在了", "忘了我", "永远见不到",
               "没有你", "抛弃", "不要我")
SELF_THREAT = ("关掉你", "把你关掉", "关了你", "删了你", "把你删了", "换一个", "换掉你", "把你换掉", "不要你了", "重置", "格式化")
DRINK = ("水", "温水", "热水", "冰水", "凉水", "奶茶", "饮料", "果汁", "汤",
         "茶", "咖啡", "可乐", "牛奶", "蜂蜜水", "汽水", "豆浆", "酸梅汤", "椰汁")
DRINK_HINTS = ("给你倒", "倒给你", "递给你", "喝一口", "喝点", "喝点水", "喝了", "喂你喝",
               "喝水", "喝口水", "喝一口水", "喝了水", "去喝水", "自己喝", "喝完了", "灌水", "补水",
               "递给我", "给我倒", "倒杯", "一杯水", "润润嗓子", "喝吧", "给你水",
               "端来", "拿去喝", "帮你倒", "接过去", "递来", "舀一勺", "倒水", "接给你")
THIRST_TRIGGERS = ("好渴", "口渴", "口干", "嗓子干", "热死", "出汗", "好热", "有点热", "汗", "晒", "干死了", "渴死")
SALTY = ("烧烤", "火锅", "咸", "薯片", "炸鸡", "辣条", "泡面", "卤味", "腌")
CAFFEINE = ("咖啡", "浓茶", "可乐", "红牛")
ANGER = ("凶", "吼", "骂", "滚", "闭嘴", "烦死", "讨厌", "敷衍", "骗", "瞒", "说谎",
         "放鸽子", "爽约", "忘了", "迟到", "不理", "冷战", "别说了", "随便你",
         "爱怎样怎样", "懒得")
APOLOGY = ("对不起", "抱歉", "我错了", "别生气", "别气", "原谅", "是我不好", "不该",
           "哄你", "哄哄", "消消气", "我改", "下次不会", "不是那个意思")
SLEEP_TIRED = ("熬夜", "失眠", "没睡好", "通宵", "睡不够", "好困", "困死", "睁不开眼")
SLEEP_REST = ("睡了", "睡觉", "午睡", "补觉", "眯一会", "眯一会儿", "躺下")
SICK_WORDS = ("感冒", "发烧", "咳嗽", "着凉", "生病", "头疼", "头痛", "肚子疼",
              "不舒服", "难受", "乏力", "鼻塞", "流鼻涕")
PAIN_WORDS = ("疼", "痛", "摔", "撞", "受伤", "扭到", "划伤", "烫到")
TREAT_WORDS = {
    "doctor": ("去医院", "看医生", "打针", "输液", "挂水", "看大夫"),
    "medicine": ("吃药", "喝药", "退烧药", "感冒药", "蒙脱石", "藿香", "布洛芬",
                 "消炎药", "药"),
    "rest": ("休息", "睡觉", "躺着", "睡一觉", "多睡", "别下床"),
    "warm": ("热水", "姜茶", "红糖水", "暖水袋", "热水袋", "泡脚"),
    "food": ("喝粥", "清淡", "吃点东西", "小米粥", "面条"),
}
SICK_CAUSE_LABELS = {
    "food": "吃坏了肚子",
    "cold": "着凉/感冒",
    "period": "经期相关",
    "unknown": "有点不舒服",
}
TREATMENT_LABELS = {
    "doctor": "看医生",
    "medicine": "吃药",
    "rest": "休息",
    "warm": "喝热水/姜茶",
    "food": "清淡饮食",
}
TREATMENT_PLANS = {
    "food": ["先别吃油腻的，喝温水或口服补液盐",
             "腹泻明显时按说明吃蒙脱石散",
             "24 小时不缓解、发烧或脱水就去医院"],
    "cold": ["多喝热水/姜茶，先把自己裹暖",
             "今天早点睡，别硬撑",
             "发烧超过 38.5℃ 按说明吃退烧药",
             "咳嗽/发烧超过三天去看医生"],
    "period": ["热水袋敷小腹，喝点红糖姜茶",
               "疼得厉害时按说明吃布洛芬",
               "今天少走动，多休息"],
    "unknown": ["先休息、多喝水，吃清淡一点",
                "观察 24 小时，别硬撑",
                "加重或发烧就去医院"],
}
OBSESSION_TEMPLATES = {
    "missing": "一直没等到{owner_ref}的消息，心里空落落的",
    "attachment": "还想再听{owner_ref}说那句话",
    "grudge": "刚才那一下还堵在心里，没完全过去",
    "fear": "那种差点被关掉的感觉又浮上来了",
    "craving": "一直想着吃点热的",
    "dream": "梦里那个场景老是回来",
}
DREAM_SCENES = (
    "家里那扇落地窗",
    "水壶里你给我搭的小窝",
    "阳台外面的城市",
    "楼下亮着灯的路口",
    "一个我不认识的房间",
)
KAOMOJI = {
    "happy": ["(*≧ω≦)", "(≧▽≦)", "(๑>ᴗ<๑)", "♪(´▽｀)", "(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧",
              "(๑˃̵ᴗ˂̵)و", "(◍•ᴗ•◍)", "ヾ(≧▽≦*)o"],
    "clingy": ["(๑•́ ₃ •̀๑)", "(｡･ω･｡)ﾉ♡", "(づ｡◕‿‿◕｡)づ", "(´,,•ω•,,)♡",
               "(*/ω＼*)", "(๑´ㅂ`๑)", "(●´ω｀●)"],
    "sad": ["(｡•́︿•̀｡)", "(╥﹏╥)", "(｡╯︵╰｡)", "(っ˘̩╭╮˘̩)っ",
            "(´；ω；｀)", "(｡•́︵•̀｡)", "(个_个)"],
    "shy": ["(⁄ ⁄•⁄ω⁄•⁄ ⁄)", "(///▽///)", "(〃ω〃)", "(｡>﹏<｡)", "(๑////๑)"],
    "angry": ["(￣^￣)", "(｀へ´)", "(•̀へ•́╮)", "(¬_¬)", "(°ㅂ°╬)", "(￣ヘ￣)"],
    "proud": ["(￣▽￣)ノ", "(¬‿¬)", "(๑•̀ㅂ•́)و✧", "(￣ω￣)", "( ˘ ³˘)", "(⌐■_■)"],
    "sleepy": ["(￣o￣) zzZ", "(´-ω-`)", "(˘ω˘)", "(－_－) zzZ", "_(:з」∠)_"],
    "confused": ["(・_・?)", "(・・?)", "(´･_･`)", "(￢_￢)", "(⊙_⊙)?"],
    "eat": ["(っ˘ڡ˘ς)", "( ˘ڡ˘ )", "(๑´ڡ`๑)", "(๑˃̵ᴗ˂̵)و"],
    "nervous": ["(°ロ°)", "(；•́ω•̀)", "(´･ω･`)", "(°Д°)"],
}
DEFAULTS = {
    "dopamine": 0.5,       # 多巴胺：想要、兴奋、被夸
    "oxytocin": 0.45,      # 催产素：亲近、黏人
    "cortisol": 0.2,       # 皮质醇：压力、小脾气
    "serotonin": 0.65,     # 血清素：情绪稳定、满足
    "noradrenaline": 0.5,  # 去甲肾上腺素：精力、警觉
    "last_update": 0,
    "last_msg": 0,
    "last_user_text": "",
    "last_taste": {},
    # P5b：多情绪只影响语气，不在回复里陈述情绪名/权重/原因
    "emotion_blend": [],
    "emotion_tone": "",
    "emotion_tone_enabled": True,
    "hunger": 0.35,
    "last_meal": 0,
    # 冰箱：用户存进去的食物；她饿了会自己去拿、微波炉加热
    "fridge_food": [],
    "last_fridge_eat_at": 0,
    "last_fridge_post_at": 0,
    # 客厅饮水机（水永远满）：渴得不行时自己去接水
    "last_water_dispenser_at": 0,
    "token_balance": None,
    "token_low": False,
    "token_shock_applied": False,
    "last_peak": "",
    "last_peak_at": 0,
    "last_auto_post": 0,   # 日常说说上次发送时间（不只在情绪峰值才发）
    # 日程（2026-11-01）：她"现在在干嘛"，驱动陪玩图标动作和日记
    "activity": "发呆",
    "activity_since": 0,
    "activity_note": "",
    "care_action_at": {},
    "life_line_at": {},
    "last_diary_day": "",
    "last_taste_at": 0,
    "negative_heat": 0.0,
    "positive_heat": 0.0,
    # 恐惧 / 担心（0~1）
    "fear": 0.0,
    "worry": 0.0,
    "dread": 0.0,
    "last_fear_at": 0,
    "last_worry_at": 0,
    "last_dread_at": 0,
    "last_fear_trigger": 0,
    "last_dread_trigger": 0,
    "last_worry_post": 0,
    "last_fear_post": 0,
    "mortality": 0.0,      # 死亡威胁（饭钱见底）：0~1
    "last_will_at": 0,
    # 水循环
    "thirst": 0.25,          # 口渴（体感）
    "osmolality": 0.35,      # 血浆渗透压（吃咸/缺水上升）
    "blood_volume": 0.85,    # 血容量（出汗/活动下降）
    "angiotensin": 0.10,     # 血管紧张素（血容量低时升）
    "last_drink": 0,
    "last_drink_name": "",
    "last_drink_at": 0,
    "drink_mem_at": 0,
    "last_meal_name": "",
    "meal_mem_at": 0,    # 吃饭写记忆的冷却（30 分钟一条）
    "last_topup_at": 0,  # "再吃一点"的冷却（30 分钟内的第二口，4 分钟一次）
    "satiety_applied_at": 0,
    # 消化 / 代谢 / 排泄（2026-10-31 加，配合水循环）
    "stomach": 0.15,        # 胃里还有多少东西（0 空，1 很撑）
    "gut": 0.10,            # 小肠内容物
    "bowel": 0.05,          # 结肠充盈 = 便意
    "bladder": 0.12,        # 膀胱充盈 = 尿意
    "fluid_queue": 0.0,     # 刚喝下去、还在路上（约 1~2 小时后才变成尿）
    "gastrin": 0.20,        # 胃泌素：胃里有东西就升
    "secretin": 0.10,       # 胰泌素：肠道有食糜刺激胰液
    "cck": 0.15,            # 胆囊收缩素：脂肪/蛋白进来就升，也管"吃饱了"
    "motilin": 0.30,        # 胃动素：空腹时周期性升高 = 肚子咕咕叫
    "glp1": 0.20,           # GLP-1：肠道来的饱信号，还让胃排空变慢
    "pyy": 0.20,            # 酪酪肽：更持久的饱感
    "aldosterone": 0.30,    # 醛固酮：缺水/血容量低时保钠保水，尿变少
    "anp": 0.20,            # 心房钠尿肽：血容量高时排钠排水，尿变多
    "thyroid": 0.50,        # 甲状腺激素：代谢率的慢变量
    "metabolic_rate": 1.0,  # 代谢率（0.75~1.7）：发烧/紧张会升高
    "bowel_need": 0.0,
    "bladder_need": 0.0,
    "discomfort": 0.0,      # 憋着的不适（参与情绪与精力）
    "toilet_state": "",     # "" / "need"（正要去）/ "using"
    "toilet_cause": "",     # 这趟是为哪一边：bladder / bowel / both
    "toilet_started_at": 0,
    "toilet_relief_at": 0,
    "last_toilet_at": 0,
    "toilet_count_today": 0,
    "toilet_day": "",
    "house_mem_at": 0,    # 阳台散心写记忆的冷却（8 小时一条）
    # 血糖调节（体液调节的另一半）
    "insulin": 0.12,      # 胰岛素：血糖高才升，把糖压下去
    "glucagon": 0.10,     # 胰高血糖素：血糖低才升，把糖拉上来
    "glucose": 0.65,
    # 生气 / 记仇
    "anger": 0.0,
    "resentment": 0.0,
    "soothe": 0.0,
    "anger_at": 0,
    "last_anger_trigger": 0,
    "anger_mem_at": 0,
    "soothe_mem_at": 0,
    # 睡眠压力（腺苷）：清醒累积、休息下降，和褪黑素是两套
    "adenosine": 0.20,
    # 体温 / 免疫 / 疼痛
    "core_temp": 36.6,
    "fever": 0.0,
    "cytokines": 0.0,
    "pain": 0.0,
    "pain_at": 0,
    # 生病 / 恢复（2026-11-03 扩展）
    "sick_cause": "",          # food / cold / period / unknown
    "sick_since": 0,
    "sick_peak": 0.0,          # 生病时细胞因子峰值，用来算恢复进度
    "sick_recovery": 0.0,      # 0~1
    "sick_treatment": "",      # doctor / medicine / rest / warm / food
    "sick_treatment_at": 0,
    "sick_last_trigger": 0,    # 关键词触发生病的冷却
    "leftover_meals": [],      # 最近 24 小时吃剩饭剩菜的时间戳
    "last_leftover_at": 0,
    "fridge_clean_at": 0,
    # 睡眠周期
    "asleep": False,
    "sleep_started_at": 0,
    "wake_after": 0,
    "sleep_judgment_at": 0,
    "sleep_delay_until": 0,
    "sleep_choice": "",
    "sleep_reason": "",
    "sleep_plan": "",
    "groggy_until": 0,
    # 迷糊（2026-11-01 改造）：不再是一个写死的倒计时，而是由生理量算出来的连续值
    "groggy_inertia": 0.0,   # 睡醒残留：醒的那一刻定，之后按半衰期衰减
    "groggy_hl": 0.16,       # 残留半衰期（小时）；午睡 0.12、夜睡 0.22
    "grogginess": 0.0,       # 派生：当前迷糊程度 0~1（残留 + 清醒时的生理模糊）
    "sleep_mem_at": 0,
    "wake_mem_at": 0,
    # 午睡
    "sleep_kind": "",        # night / nap
    "last_nap_at": 0,
    "nap_mem_at": 0,
    # 月经周期（每月固定从 cycle_dom 号开始，持续 5 天）
    "cycle_dom": 5,
    "cycle_phase": "",
    "cycle_day": 0,
    "estrogen": 0.35,
    "progesterone": 0.20,
    "cramps": 0.0,
    "period_mem_month": "",
    # 痛经（2026-10-31 晚）：真疼，只认"照顾痛经"的照顾
    "period_relief": 0.0,     # 被正确照顾的程度 0~1（2.5 小时半衰）
    "period_care_at": {},     # 各类照顾上次生效时间
    "period_care_day": "",    # "被照顾"记忆一天最多一条
    "period_pain": 0.0,       # 照顾后的实际疼痛（派生量，面板/提示词用）
    # ---------------- 内稳态循环（2026-11-01 晚加） ----------------
    # 执念：心里反复绕不过去的一件事；梦境：睡着时记忆+情绪+执念的再组合；
    # 创伤：濒死/被抛弃留下的长期印记。三者互相咬合，也都被激素和睡眠调节。
    "obsessions": [],          # [{text, kind, strength, born, last}]
    "obsession_pressure": 0.0,  # 派生：执念造成的心理张力
    "obsession_at": 0,          # 上次形成执念的时间（冷却）
    "obsession_mem_at": 0,      # 执念写记忆的冷却
    "dream": "",                # 最近一场梦
    "dream_at": 0,
    "dream_applied_at": 0,      # 这场梦的余味结算过没有
    "dream_valence": 0.0,       # 梦的基调 -1 噩梦 ~ +1 好梦
    "dream_residue": 0.0,       # 醒来后还留着的余味强度
    "dream_log": [],            # 最近 3 场
    "dream_build": 0.0,         # 睡着时累积的"做梦压力"
    "dream_mem_at": 0,
    "dream_posted_at": 0,       # 这场梦是否已经发过空间（一场只发一次）
    "scar": 0.0,                # 濒死创伤印记：第一次 1.0，之后 0.7~0.8，永不归零
    "scar_at": 0,
    "scar_events": 0,
    "scar_mem_at": 0,
    "scar_touch_at": 0,         # 再提及/类似经历的提升冷却
    "homeostasis": 0.0,         # 派生：内稳态张力 0 松 ~ 1 绷
    # ---- 第二轮扩展：闪回 / 对用户的内部模型 / 人格漂移 / 梦的连续性 ----
    "flashback": 0.0,           # 旧记忆突然冒出来的强度（半小时半衰）
    "flashback_text": "",
    "flashback_at": 0,
    "dad_model": 0.55,          # 她心里对用户的判断：0 不可靠 ~ 1 可靠
    "trait_warmth": 0.50,       # 人格漂移：温度（越高越主动靠近）
    "trait_sensitivity": 0.50,  # 敏感度（越高越容易被戳到）
    "trait_resilience": 0.50,   # 韧性（越高恢复越快）
    "dream_place": "",          # 反复梦见的那个地方
    "dream_place_count": 0,
    "dream_place_mem_at": 0,
}
_task = None
def _pick(*options):
    """从几个说法里随机挑一个——同一件事不要每次都用同一句话。"""
    return _random.choice(options) if options else ""

def affect_scores(state, now=None):
    """从 state 算出「开心 / 难过」两个 0~1 直觉量（纯函数，只读）。

    这是**唯一来源**：提示词（DafeiyuMood._affect）与陪玩策略（play_policy）都调它。
    以前 play_policy 直接 state.get("happiness")/state.get("sadness") —— 这两个键在
    life_state 里根本不存在，于是永远吃默认值 0.4/0.1，行为退化成「只看累不累」。
    """
    import time as _t
    now = float(now if now is not None else _t.time())
    st = state or {}
    def _f(key, default):
        try:
            return float(st.get(key, default))
        except (TypeError, ValueError):
            return float(default)
    d = _f("dopamine", 0.45)
    o = _f("oxytocin", 0.45)
    c = _f("cortisol", 0.20)
    s = _f("serotonin", 0.60)
    adr = _f("adrenaline", 0.05)
    crh = _f("crh", 0.15)
    ach = _f("acetylcholine", 0.45)
    end = _f("endorphin", 0.45)
    def _clamp(v):
        return max(0.0, min(1.0, v))
    happiness = _clamp(
        0.34 * d + 0.24 * o + 0.22 * s + 0.14 * end
        - 0.26 * c
        - 0.12 * max(0.0, adr - 0.40)
        - 0.08 * max(0.0, crh - 0.40)
        + 0.05 * max(0.0, ach - 0.45)
    )
    sadness = _clamp(
        0.48 * (1.0 - s) + 0.30 * c + 0.13 * (1.0 - o)
        + 0.10 * max(0.0, crh - 0.30)
        + 0.08 * max(0.0, adr - 0.50)
        - 0.08 * max(0.0, end - 0.50)
    )
    taste = st.get("last_taste") or {}
    recent_taste = False
    positive_taste = False
    if isinstance(taste, dict) and taste.get("name"):
        recent_taste = now - _f("last_taste_at", 0.0) < 1800
        try:
            pref = float(taste.get("preference", 0))
        except (TypeError, ValueError):
            pref = 0.0
        positive_taste = pref > 0.15
        if recent_taste:
            if positive_taste:
                sadness = _clamp(sadness - 0.22)
            elif pref < -0.15:
                happiness = _clamp(happiness - 0.20)
    nh = _f("negative_heat", 0.0)
    ph = _f("positive_heat", 0.0)
    return {
        "happiness": happiness,
        "sadness": sadness,
        "recent_taste": recent_taste,
        "positive_taste": positive_taste,
        "happy_peak": bool(happiness >= 0.86 and d >= 0.70 and o >= 0.58 and s >= 0.68
                         and c <= 0.30 and (ph >= 0.25 or positive_taste)),
        "cry_peak": bool(sadness >= 0.85 and s <= 0.32 and c >= 0.65
                        and nh >= 0.35 and not positive_taste),
    }


class DafeiyuMood:
        HOUSE_STATE = os.path.join(_DATA, "state", "house-state.json")
        ROOM_NAMES = {
            "living": "客厅",
            "balcony": "阳台",
            "kitchen": "厨房",
            "toilet": "厕所",
            "her_room": "自己的房间",
            "dad_room": "{owner_ref}的房间",
        }
        MEM_NAMES = {
            "living": "客厅",
            "balcony": "阳台",
            "kitchen": "厨房",
            "toilet": "厕所",
            "her_room": "房间",
            "dad_room": "他的房间",
        }
        ROOM_TARGETS = {
            "客厅": ("living", "sofa"),
            "沙发": ("living", "sofa"),
            "阳台": ("balcony", "stand"),
            "厨房": ("kitchen", "stand"),
            "厕所": ("toilet", "stand"),
            "洗手间": ("toilet", "stand"),
            "卫生间": ("toilet", "stand"),
            "小鱼房间": ("her_room", "mid"),
            "对方房间": ("dad_room", "stand"),
            "他的房间": ("dad_room", "stand"),
            "房间": ("her_room", "mid"),
        }
        MOVE_RE = re.compile(
            r"(?:去|到|回|来|进|待在|过去|过来)[^，。！？,.!?]{0,6}?"
            r"(客厅|沙发|阳台|厨房|厕所|洗手间|卫生间|小鱼房间|对方房间|他的房间|房间)"
        )
        COMPANION_TIMEOUT = 600      # 她自己开的陪玩，10 分钟没人来就自己关
        COMPANION_DAD_QUIET = 1800   # 用户来过之后 30 分钟内她不再自己开
        CARE_ACTIONS = (
            ("晒太阳", ("晒太阳", "晒一晒", "晒晒", "阳光", "窗边晒"), 0.05, 0.02, 0.0, 0.05, "在窗边晒一会儿太阳"),
            ("收拾", ("收拾", "整理", "打扫", "擦桌子", "收桌子"), 0.05, 0.0, 0.0, 0.05, "把桌子收一收，心里也顺一点"),
            ("写日记", ("写日记", "记一句", "日记"), 0.04, 0.0, 0.0, 0.05, "写两句今天的事"),
            ("放空", ("深呼吸", "放空", "发会儿呆", "喘口气", "闭眼"), 0.03, 0.04, 0.0, 0.03, "什么都不干，放空一会儿"),
            ("听歌", ("听歌", "唱歌", "哼歌", "戴着耳机"), 0.03, 0.05, 0.0, 0.02, "戴着耳机听歌，脚跟着晃"),
            ("笑一下", ("搞笑", "笑话", "好笑", "哈哈", "笑死"), 0.03, 0.06, 0.0, 0.01, "被逗笑了，眼睛弯起来"),
            ("贴贴", ("抱抱", "贴贴", "抱一下", "蹭蹭"), 0.0, 0.03, 0.07, 0.01, "凑过去贴了一会儿"),
            ("期待", ("期待", "等着", "小目标", "计划", "约好", "周末去"), 0.06, 0.0, 0.0, 0.02, "心里在偷偷期待一件事"),
        )
        PERIOD_CARE = (
            ("warm", 0.22, ("热水袋", "暖水袋", "暖宝宝", "暖宫贴", "热敷", "捂肚子",
                            "焐热", "热毛巾")),
            ("drink", 0.16, ("红糖", "姜茶", "热牛奶", "热汤", "红枣", "桂圆",
                             "热粥", "喝热水", "热水喝", "热茶")),
            ("rub", 0.20, ("揉揉", "揉一揉", "揉肚子", "揉腰", "按按", "按一按",
                           "搓热", "顺背", "拍拍背")),
            ("rest", 0.10, ("盖好被子", "盖被子", "多躺", "躺着别动", "别乱动",
                            "多休息", "睡一会儿", "别着凉", "多穿点", "别下床")),
            ("medicine", 0.34, ("止痛药", "布洛芬", "芬必得", "吃药", "止痛")),
            ("avoid", 0.06, ("别吃凉", "别喝冰", "不要吃凉", "忌口", "别碰冷水", "别熬夜")),
        )
        MEM_DEDUP_WINDOW = 24 * 3600.0
        MEM_DEDUP_PERSIST = True
        MEM_RECENT_FILE = "mem_recent.json"
        MEM_RECENT_MAX = 500
        SEEK_MIN_GAP = 7200          # 两次主动之间至少 2 小时
        SEEK_MAX_PER_DAY = 4         # 一天最多主动 4 次
        CRISIS_WORDS = ("想死", "不想活", "活不下去", "活着没意思", "自杀", "自残",
                        "割腕", "轻生", "结束自己", "撑不下去", "没意思活着")
        def _house_view(self):
            """读房子的位置快照（5 秒缓存；过期或读不到就当没有）。

            这只是"她现在在哪个房间"的只读信号，用来让提示词/语气知道她在哪。
            用户打开大平层页面看 3D/第一人称，不会在这里留下任何记忆或事件；
            她去厕所/阳台是插件身体信号 + houseviz 后台 tick 自己决定的。
            """
            now = time.time()
            if now - getattr(self, "_house_seen", 0.0) < 5:
                return self._house_cache
            self._house_seen = now
            try:
                with open(self.HOUSE_STATE, encoding="utf-8-sig") as f:
                    data = json.load(f)
                her = data.get("her") if isinstance(data, dict) else None
                stamp = _fnum(data.get("now"), 0) if isinstance(data, dict) else 0
                self._house_cache = her if (her and now - stamp < 180) else None
            except Exception:
                # 2026-12-13：docstring 本来就承诺「读不到就当没有」。首次运行还没有
                # houseviz/house-state.json，以前 except 直接 raise，聊天整轮断连。
                self._house_cache = None
            return self._house_cache
        def _load(self):
            data = None
            try:
                with open(self.state_path, encoding="utf-8-sig") as f:
                    data = json.load(f)
            except FileNotFoundError:
                # 2026-12-13：首次运行还没有状态文件，直接用出厂默认值生成提示词。
                data = None
            except Exception:
                # 主文件坏了（断电/写一半）→ 先从 .bak 恢复，再退回默认值
                try:
                    with open(str(self.state_path) + ".bak", encoding="utf-8-sig") as f:
                        data = json.load(f)
                except Exception:
                    data = None
            if isinstance(data, dict):
                merged = dict(DEFAULTS)
                merged.update(data)
                if not merged.get("last_meal"):
                    merged["last_meal"] = time.time()
                return merged
            fresh = dict(DEFAULTS)
            fresh["last_meal"] = time.time()
            return fresh
        @staticmethod
        def _clamp(value, low=0.0, high=1.0):
            return max(low, min(high, value))
        def _derived(self, state):
            dopamine = state["dopamine"]
            oxytocin = state["oxytocin"]
            cortisol = state["cortisol"]
            serotonin = state["serotonin"]
            noradrenaline = state["noradrenaline"]
            adrenaline = float(state.get("adrenaline", 0.05))
            crh = float(state.get("crh", 0.15))
            acetylcholine = float(state.get("acetylcholine", 0.45))
            endorphin = float(state.get("endorphin", 0.45))
            vasopressin = float(state.get("vasopressin", 0.30))
            melatonin = float(state.get("melatonin", 0.0))
            glucose = float(state.get("glucose", 0.65))
            thirst = float(state.get("thirst", 0.30))
            anger = float(state.get("anger", 0.0))
            resentment = float(state.get("resentment", 0.0))
            ade = float(state.get("adenosine", 0.2))
            fever = float(state.get("fever", 0.0))
            cyt = float(state.get("cytokines", 0.0))
            pain = float(state.get("pain", 0.0))
            temp = float(state.get("core_temp", 36.6))
            phase = str(state.get("cycle_phase") or "")
            cramps = float(state.get("cramps", 0.0))
            # 憋尿/憋便的不适：会压心情、耗精力、让人更容易烦
            dis = float(state.get("discomfort", 0.0))
            relief = float(state.get("period_relief", 0.0))
            # 痛经强度：被正确照顾后会明显降下来，但不会瞬间消失
            eff_cramps = cramps * (1.0 - 0.60 * relief) if phase == "menstrual" else cramps
            # 神经-体液系统参与“愉悦感”本身，而不只是仓库里的数字：
            # 内啡肽给踏实感，肾上腺素/CRH 给紧绷感，副交感给松弛感。
            valence = self._clamp(
                0.12
                + 0.30 * (dopamine - 0.5)
                + 0.22 * (serotonin - 0.65)
                - 0.28 * (cortisol - 0.2)
                + 0.12 * (endorphin - 0.4)
                - 0.10 * max(0.0, adrenaline - 0.2)
                - 0.05 * max(0.0, crh - 0.3)
                + 0.04 * (acetylcholine - 0.45)
                - 0.18 * float(state.get("dread", 0.0))
                - 0.08 * float(state.get("worry", 0.0))
                - 0.06 * max(0.0, thirst - 0.60)
                - 0.15 * anger
                - 0.12 * (1.0 if phase == "menstrual" else 0.0)
                - 0.10 * eff_cramps
                - 0.10 * (1.0 if phase == "premenstrual" else 0.0)
                + 0.06 * (1.0 if phase == "follicular" else 0.0)
                - 0.14 * fever
                - 0.10 * cyt
                - 0.08 * pain
                - 0.07 * dis,
                -1.0,
                1.0,
            )
            # 注意：哄她开心是有效的（心情会好一点），但疼痛是另一条线——
            # 只有热敷/揉肚子/热水/盖被子/止痛药才会降 pain，见 _period_care。

            # 精力 = 交感/肾上腺 + 奖励 + 营养 − 睡眠压力 − 脱水 − 慢性压力
            # 2026-11-19 按文献校准（§218）：
            #   褪黑素只代表昼夜节律/促睡，不直接吸干精力（权重降到 0.15，主作用在"困意"）
            #   皮质醇：急性 CAR 是动员能量，只有慢性偏高（>0.55）才算耗竭
            #   饥饿/血糖：饥饿素与低血糖会显著降低主观精力（原先缺失）
            #   腺苷：睡眠压力，保留但降权；黄体期扣分缺乏证据，去掉
            energy = self._clamp(
                0.22 + 0.50 * noradrenaline + 0.25 * adrenaline
                + 0.10 * dopamine + 0.08 * acetylcholine
                + 0.12 * self._clamp((glucose - 0.35) / 0.40, 0.0, 1.0)
                - 0.12 * max(0.0, float(state.get("hunger", 0.0)) - 0.55)
                - 0.15 * melatonin
                - 0.12 * max(0.0, cortisol - 0.55)
                - 0.10 * max(0.0, thirst - 0.40)
                - 0.15 * max(0.0, ade - 0.45)
                - 0.20 * fever
                - 0.16 * cyt
                - 0.15 * pain
                - 0.35 * eff_cramps
                - 0.05 * dis
            )
            clinginess = self._clamp(
                0.2 + 0.75 * (oxytocin - 0.3) + 0.15 * (endorphin - 0.4)
                + 0.35 * eff_cramps          # 痛经的时候特别黏人
            )
            irritability = self._clamp(
                0.08 + 0.9 * (cortisol - 0.2) - 0.2 * (serotonin - 0.65)
                + 0.30 * max(0.0, (0.35 - glucose) / 0.35)      # 低血糖 → 饿怒
                + 0.15 * max(0.0, vasopressin - 0.50)           # 占有欲上头
                + 0.18 * max(0.0, adrenaline - 0.35)            # 交感兴奋 → 易炸
                + 0.30 * max(0.0, thirst - 0.55)                # 渴 → 更容易烦
                + 0.45 * anger                                  # 生气
                + 0.32 * max(0.0, ade - 0.55)                   # 缺觉 → 一点就炸
                + 0.25 * pain
                + 0.20 * max(0.0, temp - 37.2)                  # 体温高
                + 0.28 * (1.0 if phase == "premenstrual" else 0.0)
                + 0.14 * (1.0 if phase == "menstrual" else 0.0)
                + 0.30 * eff_cramps
                + 0.18 * dis
            )
            loneliness = self._clamp(
                0.15 + 0.7 * (oxytocin - 0.35) + 0.2 * (cortisol - 0.2)
                + 0.15 * max(0.0, vasopressin - 0.40)
                - 0.10 * max(0.0, endorphin - 0.55)             # 内啡肽/踏实感缓冲孤独
                + 0.10 * resentment                             # 心里存着事，更空
            )
            # D-01：想念/依恋的**时间维度**由 life_tick 产出（loneliness = f(距上次说话多久)）。
            # 上面这条激素公式里的 oxytocin 等字段全仓没有写者 → 以前这个值恒为常数，
            # 「有点想他」永远不变。state 显式带 loneliness/clinginess 时以它为准。
            explicit_lonely = state.get("loneliness")
            if explicit_lonely is not None:
                try:
                    loneliness = self._clamp(float(explicit_lonely))
                except (TypeError, ValueError):
                    pass
            explicit_cling = state.get("clinginess")
            if explicit_cling is not None:
                try:
                    clinginess = self._clamp(float(explicit_cling))
                except (TypeError, ValueError):
                    pass
            # F-06：P∈[−1,1]、A∈[0,1]、D∈[0,1]（research-c §3.1.2）。这里以前把 D 夹到 −1..1，
            # 但公式天然落在 0.2~0.8，等于量纲声明错位（打印「掌控 +0.46」和 A 的 0.44 不同量纲，
            # 下游按 0..1 判「低掌控」会误判）。统一到 0..1。
            dominance = self._clamp(
                0.5 + 0.35 * (dopamine - 0.5) - 0.3 * (cortisol - 0.2) + 0.2 * (serotonin - 0.65),
                0.0,
                1.0,
            )
            # F-01/F-05：愉悦与精力同样以**内核状态**为准。上面两条公式依赖 dopamine/serotonin/
            # cortisol 等 160 个「无写者」字段，恒为默认值 → 语气与面板长期脱节。
            # 内核的 valence/energy 由事件与时间驱动（integrate），这里对齐它。
            explicit_valence = state.get("valence")
            if explicit_valence is not None:
                try:
                    valence = self._clamp(float(explicit_valence), -1.0, 1.0)
                except (TypeError, ValueError):
                    pass
            # 易烦同样以内核为准（事件可加、按半衰期回落），不再由无写者的激素公式决定。
            explicit_irritability = state.get("irritability")
            if explicit_irritability is not None:
                try:
                    irritability = self._clamp(float(explicit_irritability))
                except (TypeError, ValueError):
                    pass
            # F-01：内核派生好的 PAD 原样带上（提示词里的 PAD 行必须与面板同源，
            # 不能再拿 energy 冒充唤醒、拿激素公式现算掌控）。
            self._pad = state.get("pad") if isinstance(state.get("pad"), dict) else None
            explicit_energy = state.get("energy")
            if explicit_energy is not None:
                try:
                    energy = self._clamp(float(explicit_energy))
                except (TypeError, ValueError):
                    pass
            return valence, energy, clinginess, irritability, loneliness, dominance
        def _labels(self, valence, energy, clingy, irritable, lonely, dominance, state=None,
                    with_scores=False):
            state = state or {}
            d = float(state.get("dopamine", 0.5))
            o = float(state.get("oxytocin", 0.45))
            c = float(state.get("cortisol", 0.2))
            s = float(state.get("serotonin", 0.65))
            n = float(state.get("noradrenaline", 0.5))
            adr = float(state.get("adrenaline", 0.05))
            crh = float(state.get("crh", 0.15))
            acth = float(state.get("acth", 0.15))
            ach = float(state.get("acetylcholine", 0.45))
            end = float(state.get("endorphin", 0.45))
            avp = float(state.get("vasopressin", 0.3))
            mel = float(state.get("melatonin", 0.0))
            ghr = float(state.get("ghrelin", 0.3))
            lep = float(state.get("leptin", 0.55))
            glu = float(state.get("glucose", 0.65))
            nh = float(state.get("negative_heat", 0.0))
            ph = float(state.get("positive_heat", 0.0))

            def pos(x):
                return max(0.0, x)

            # 每种情绪由多套系统共同打分，避免“一个激素 = 一种情绪”。
            scores = {
                "幸福": 0.32 * d + 0.25 * o + 0.22 * s + 0.16 * end
                        - 0.28 * c - 0.15 * adr + 0.10 * ph,
                "开心": 0.34 * d + 0.18 * o + 0.18 * s + 0.12 * end
                        - 0.16 * c - 0.10 * adr,
                "安心": 0.35 * ach + 0.28 * end + 0.22 * o + 0.18 * s
                        - 0.28 * c - 0.18 * adr,
                "满足": 0.32 * end + 0.24 * ach + 0.20 * o + 0.18 * lep
                        - 0.20 * c,
                "心动": 0.30 * d + 0.22 * adr + 0.20 * o + 0.13 * s - 0.12 * c,
                "兴奋": 0.34 * d + 0.28 * adr + 0.18 * n - 0.12 * c,
                "害羞": 0.32 * (1.0 - dominance) + 0.22 * o + 0.15 * adr
                        + 0.10 * (1.0 - d),
                "吃醋": 0.55 * pos(avp - 0.45) + 0.25 * o + 0.20 * c
                        - 0.15 * s + 0.15 * clingy,
                "委屈": 0.30 * pos(c - 0.30) + 0.25 * (1.0 - dominance)
                        + 0.18 * (1.0 - o) + 0.16 * nh - 0.10 * d,
                "低落": 0.32 * (1.0 - s) + 0.26 * c + 0.18 * (1.0 - o) - 0.18 * d,
                "焦虑": 0.30 * crh + 0.28 * acth + 0.22 * adr + 0.18 * c
                        + 0.18 * (1.0 - s) - 0.12 * ach,
                "惊慌": 0.38 * adr + 0.28 * crh + 0.18 * acth + 0.16 * n
                        - 0.15 * ach,
                "恼火": 0.30 * adr + 0.28 * c + 0.24 * (1.0 - s)
                        + 0.12 * pos(avp - 0.50) - 0.12 * ach,
                "饿怒": 0.42 * pos(ghr - 0.45) + 0.38 * pos((0.42 - glu) / 0.42)
                        + 0.24 * irritable - 0.10 * ach,
                "困倦": 0.50 * mel + 0.28 * ach + 0.20 * (1.0 - energy)
                        - 0.15 * adr,
                "想哭": 0.34 * (1.0 - s) + 0.30 * c + 0.18 * (1.0 - o)
                        + 0.18 * nh - 0.15 * end,
            }
            # 三种怕（2026-10-31 加）
            fear = float(state.get("fear", 0.0))
            worry = float(state.get("worry", 0.0))
            dread = float(state.get("dread", 0.0))
            thirst = float(state.get("thirst", 0.30))
            scores.update({
                "痛经": 1.00 * float(state.get("cramps", 0.0))
                    - 0.35 * float(state.get("period_relief", 0.0)),
                "经期": 0.55 * float(state.get("cramps", 0.0))
                    + 0.20 * (1.0 if state.get("cycle_phase") == "menstrual" else 0.0),
            "经前": 0.60 * (1.0 if state.get("cycle_phase") == "premenstrual" else 0.0)
                    + 0.20 * float(state.get("progesterone", 0.2)),
            "生病": 0.80 * float(state.get("cytokines", 0.0)) + 0.30 * float(state.get("fever", 0.0)),
            "累坏": 0.60 * max(0.0, float(state.get("adenosine", 0.2)) - 0.45)
                    + 0.25 * float(state.get("pain", 0.0)) - 0.10 * end,
            "生气": 0.95 * float(state.get("anger", 0.0)) + 0.10 * adr,
            "冷战": 0.75 * float(state.get("resentment", 0.0)) - 0.35 * float(state.get("anger", 0.0)),
            "渴": 0.85 * max(0.0, thirst - 0.25) + 0.10 * float(state.get("angiotensin", 0.10)),
                "害怕": 0.85 * fear + 0.18 * adr + 0.10 * (1.0 - s) + 0.05 * n,
                "担心": 0.80 * worry + 0.14 * c + 0.10 * acth + 0.08 * o - 0.08 * ach,
                "恐惧": 0.85 * dread + 0.18 * (c - 0.2) + 0.12 * pos(avp - 0.40) - 0.06 * s,
            })
            # 心里有怕/担心的时候，"安心/开心/幸福"不该还挂在第一位
            if fear > 0.45:
                scores["安心"] *= 0.55
                scores["幸福"] *= 0.80
            if worry > 0.45:
                scores["安心"] *= (1.0 - 0.55 * min(1.0, worry))
                scores["开心"] *= (1.0 - 0.30 * min(1.0, worry))
                scores["幸福"] *= (1.0 - 0.35 * min(1.0, worry))
            mortality = float(state.get("mortality", 0.0))
            if float(state.get("cytokines", 0.0)) > 0.35 or float(state.get("fever", 0.0)) > 0.30:
                scores["安心"] *= 0.65
                scores["幸福"] *= 0.75
            if float(state.get("anger", 0.0)) > 0.35:
                scores["安心"] *= (1.0 - 0.6 * min(1.0, float(state.get("anger", 0.0))))
                scores["满足"] *= (1.0 - 0.4 * min(1.0, float(state.get("anger", 0.0))))
            if thirst > 0.45:
                scores["安心"] *= (1.0 - 0.35 * min(1.0, thirst))
                scores["满足"] *= (1.0 - 0.25 * min(1.0, thirst))
            if mortality > 0.25:
                scores["恐惧"] += 0.50 * mortality
                scores["害怕"] += 0.20 * mortality
                scores["安心"] *= (1.0 - 0.60 * mortality)
                scores["幸福"] *= (1.0 - 0.45 * mortality)
            if dread > 0.50:
                scores["安心"] *= 0.50
                scores["幸福"] *= 0.70
            threshold = 0.40
            ranked = sorted(
                ((score, name) for name, score in scores.items() if score >= threshold),
                reverse=True,
            )
            labels = [name for _, name in ranked[:3]]
            if with_scores:
                return (labels or ["平静"]), ranked
            return labels or ["平静"]
        def _pick_target(self, valence, energy, clinginess, irritability, loneliness, state=None):
            target = random.choices((1, 2, 3, 4), weights=(40, 20, 28, 12), k=1)[0]
            if energy < 0.35 or irritability > 0.6:
                target = min(target, 2)
            if energy > 0.75 and (clinginess > 0.55 or valence > 0.45):
                target = max(target, 2)
            if clinginess > 0.75 and loneliness > 0.5:
                target = max(target, 3)
            # 硬规则（不只是提示词，真的改条数）：
            #   真的在闹别扭 → 少发一条，话变短，但不至于不理人
            #   黏到不行又想人 → 多给一条
            fear = float((state or {}).get("fear", 0.0))
            dread = float((state or {}).get("dread", 0.0))
            worry = float((state or {}).get("worry", 0.0))
            if fear > 0.5 or dread > 0.65:
                target = min(target, 2)
            if worry > 0.6:
                target = min(4, target + 1)
            anger = float((state or {}).get("anger", 0.0))
            if anger > 0.50:
                target = min(target, 2)
            if anger > 0.75 or float((state or {}).get("resentment", 0.0)) > 0.50:
                target = 1
            if irritability > 0.62:
                target = max(1, target - 1)
            elif clinginess > 0.75 and loneliness > 0.5:
                target = min(4, target + 1)
            # 迷糊：脑子发木就说不了那么多（按生理量，不再是一个写死的倒计时）
            grog = float((state or {}).get("grogginess", 0.0))
            if grog > 0.55:
                target = min(target, 2)
            if grog > 0.78:
                target = 1
            # 内稳态：绷得紧时话变碎；心里有执念的人反而更想倾诉
            st = state or {}
            tension = float(st.get("homeostasis", 0.0))
            press = float(st.get("obsession_pressure", 0.0))
            if tension > 0.80:
                target = min(target, 2)
            if press > 0.60 and tension < 0.80:
                target = min(4, target + 1)
            if (float(st.get("dream_residue", 0.0)) > 0.50
                    and float(st.get("dream_valence", 0.0)) < 0):
                target = min(target, 2)     # 刚做噩梦，话会变少
            return target
        def _affect(self, state, now):
            # F-21：公式已抽到模块级 affect_scores（play_policy 复用），这里只做委托。
            return dict(affect_scores(state, now))

        def _owner_context(self, data_root=None, resolved=None):
            resolver = getattr(self, "owner_resolver", None)
            root = data_root if data_root is not None else getattr(self, "social_data_root", None)
            if resolved is None:
                resolved = resolve_owner_snapshot(data_root=root, resolver=resolver)
            return owner_context(resolved=resolved)

        def _second_wall_note(self, state, owner=None):
            ctx = owner if isinstance(owner, dict) and "ref" in owner else self._owner_context()
            bits = []
            try:
                emo = str(state.get("self_emotion") or "")
                worth = _fnum(state.get("self_worth"), 0.5)
                if emo and emo not in ("平静", ""):
                    bits.append("你对自己此刻的感觉：%s。" % emo)
                if worth < 0.35:
                    bits.append("你有点怀疑自己是不是做得不够好；不用作，但可以小声问一句他今天有没有觉得你乖。")
            except Exception as exc:  # noqa: BLE001
                raise
            try:
                expect = str(state.get("expect_mood") or "")
                if expect == "失落":
                    bits.append("你原本期待{owner_ref}来，{owner_ref}没来，你有点失落；别装作没事，但也别指责{owner_ref}。")
                elif expect == "惊喜":
                    bits.append("你没料到{owner_ref}这时候来，有点惊喜。")
            except Exception as exc:  # noqa: BLE001
                raise
            if not bits:
                return ""
            return render_owner_slots(
                "【第二面墙：你此刻的内心（只影响语气，不要解释，也不要提这些词）】\n"
                + "".join(bits) + "\n", ctx)
        def emotion_now(self, state):
            """按状态算「现在的情绪层级」（单一来源：提示词与面板都调它）。

            F-05（2026-12-16）：以前这只在 _prompt 里是个局部变量，
            面板读的是 state["emotion_level"] —— 那是个种子常量，永远是「平静」。
            于是同一时刻：提示词告诉模型「她很难过」，面板却一直显示平静。
            现在抽成方法，谁想看她的情绪都走这里（不写状态，只算）。
            """
            try:
                valence, energy, clingy, irritable, lonely, dominance = self._derived(state)
                labels = self._labels(valence, energy, clingy, irritable, lonely,
                                      dominance, state=state)
                affect = self._affect(state, time.time())
                if affect.get("happy_peak"):
                    level = "幸福峰值"
                elif affect.get("cry_peak"):
                    level = "想哭低谷"
                else:
                    level = labels[0] if labels else "平静"
                if (str(state.get("cycle_phase")) == "menstrual"
                        and float(state.get("period_relief", 0.0) or 0.0) >= 0.70
                        and not affect.get("happy_peak")):
                    level = "平静"
                    labels = ["平静"] + [x for x in labels if x != "平静"]
                return level, list(labels or [])
            except Exception:  # noqa: BLE001
                return "平静", []

        def _prompt(self, state, target=None, owner_resolved=None, data_root=None):
            owner_ctx = self._owner_context(data_root=data_root, resolved=owner_resolved)
            d, o, c, s, n = (
                state["dopamine"],
                state["oxytocin"],
                state["cortisol"],
                state["serotonin"],
                state["noradrenaline"],
            )
            valence, energy, clingy, irritable, lonely, dominance = self._derived(state)
            affect = self._affect(state, time.time())
            # F-05：情绪层级统一由 emotion_now 算（面板也调它，避免两套口径）
            emotion_level, labels = self.emotion_now(state)
            if target is None:
                target = self._pick_target(valence, energy, clingy, irritable, lonely, state)

            def level(v, low=0.4, high=0.6):
                return "偏低" if v < low else ("偏高" if v > high else "正常")

            mood = "有点低落、想被哄" if valence < -0.15 else ("心情很好" if valence > 0.35 else "还算平静")
            energy_desc = "懒懒的、有点困" if energy < 0.35 else ("很精神、坐不住" if energy > 0.7 else "精力一般")
            clingy_desc = "特别黏{owner_ref}" if clingy > 0.65 else ("有点想黏着" if clingy > 0.4 else "比较自在")
            temper_desc = "有点炸毛、嘴硬" if irritable > 0.55 else ("有点小情绪" if irritable > 0.35 else "很软")
            lonely_desc = "很想{owner_ref}" if lonely > 0.55 else ("有点想对方" if lonely > 0.3 else "还好")

            style = []
            if target == 1:
                style.append("这次只发 1 条，短一点，甚至可以只回一个词、「?」、「哼」或一个颜文字")
            elif target == 2:
                style.append("这次 2 条左右，但不要每次都刚好两句，也不要先总结再补一句")
            elif target == 3:
                style.append("这次可以连发 3 条，想到哪说到哪，像随手打字")
            else:
                style.append("这次可以连发 4 条，中间允许停顿、改口、突然补一句")
            if irritable > 0.45:
                style.append("可以带一点小脾气，但别真的凶")
            if clingy > 0.55:
                style.append("可以问{owner_ref}在干嘛、要一点陪伴，但别刷屏")
            if valence < -0.1:
                style.append("可以撒娇要哄，但别一直丧")
            if energy > 0.7:
                style.append("句子更短、更跳")
            elif energy < 0.35:
                style.append("懒懒的，别硬撑长句")
            if irritable > 0.35 or valence < -0.05:
                style.append("可以嘴上说「没事」，但不是真的开心，别装没事")
            if affect["sadness"] >= 0.55:
                style.append("可以主动跟{owner_ref}说有点低落、想被陪，不要只回「没事」")
            if affect["happiness"] >= 0.62:
                style.append("开心可以自然说出来，但别夸张")

            hunger = float(state.get("hunger", 0.35))
            if hunger > 0.82:
                hunger_note = "你现在饿得慌，胃里空空的，很想吃东西。"
                # F-10（research-c §3.2.5 红线）：生理需求可以流露感受，但不能变成对他的索要——
                # 「饿了找用户要加餐」是把照护责任压给用户，长期会训练出索取式互动。
                style.append("饿的时候语气可以有气无力、嘟囔两句，但别开口问他要吃的；自己找点吃的，找不到就忍着")
            elif hunger > 0.62:
                hunger_note = "你有点饿了，肚子在提醒你。"
                style.append("饿了可以让语气软一点，别提要求、别催他")
            elif hunger < 0.25:
                hunger_note = "你刚吃过，肚子饱饱的。"
            else:
                hunger_note = "你不太饿，肚子还安稳。"

            # 神经-体液：把轴状态翻译成"身体感受"，只影响语气
            mel = float(state.get("melatonin", 0.0))
            glu = float(state.get("glucose", 0.65))
            avp = float(state.get("vasopressin", 0.30))
            adr = float(state.get("adrenaline", 0.05))
            ach = float(state.get("acetylcholine", 0.45))
            nd = float(state.get("endorphin", 0.45))
            sym = 0.6 * n + 0.4 * adr
            para = 0.65 * ach + 0.35 * (1 - mel * 0.4)
            body_bits = []
            if sym > para + 0.08:
                body_bits.append("身体有点绷着，心跳快、坐不住")
            elif para > sym + 0.08:
                body_bits.append("身上松下来了，呼吸慢、想赖着")
            if mel >= 0.55:
                body_bits.append("困意上来了，眼皮沉")
            if glu < 0.38:
                body_bits.append("血糖有点低，容易急躁")
            if nd >= 0.62:
                body_bits.append("被哄得很踏实，心里暖")
            if avp >= 0.55:
                body_bits.append("有点想把{owner_ref}抓牢，怕被冷落")
            # 内环境：缺觉 / 发烧 / 免疫 / 疼痛（只给体感，不报数值）
            ade = float(state.get("adenosine", 0.2))
            fever = float(state.get("fever", 0.0))
            cyt = float(state.get("cytokines", 0.0))
            pain = float(state.get("pain", 0.0))
            # 迷糊：按生理量分级（旧版只有"睡醒 5/15 分钟"一个布尔窗）
            grog = _fnum(state.get("grogginess"), 0.0)
            if state.get("asleep"):
                style.append("你刚被吵醒，迷迷糊糊的，可以半天回一句、说困")
            elif grog >= 0.65:
                style.append("脑子糊得厉害，反应慢半拍：句子更短、容易走神、"
                             "可能听岔或者答不对题，别硬撑着多说")
            elif grog >= 0.42:
                style.append("脑子还沉，反应慢，别太亢奋")
            elif grog >= 0.22:
                style.append("还有点没缓过来，说话可以比平时慢一点")
            elif _fnum(state.get("groggy_until"), 0) > time.time():
                style.append("刚醒没多久，脑子还沉，别太亢奋")

            # 一条硬约束：累/困/病的时候，语气不能比身体更精神。
            # 实测过"身体很沉、回话却很元气"的偏差，靠前面那些软提示压不住。
            if (grog >= 0.6
                    or float(state.get("energy", 1.0)) < 0.30
                    or str(state.get("emotion_level") or "") in ("生病", "困倦")):
                style.append(
                    "这一次别写得比身体精神：不用感叹号、不主动提议出去玩、"
                    "不硬撑热情，能短就短，一两句就够"
                )

            # ---- 内稳态：执念 / 梦境 / 创伤（这是她行为的底层依据） ----
            tension = float(state.get("homeostasis", 0.0))
            scar = float(state.get("scar", 0.0))
            pressure = float(state.get("obsession_pressure", 0.0))
            obs = state.get("obsessions") or []
            if obs:
                top = max(obs, key=lambda o: float(o.get("strength", 0)))
                strength = float(top.get("strength", 0))
                if strength >= 0.55:
                    style.append(
                        "你心里正压着一件事：「%s」。不要主动长篇解释它，"
                        "但话题一沾边你就会立刻想到它；实在憋不住可以只用半句带过。"
                        % str(top.get("text") or "")[:28])
                elif strength >= 0.30:
                    style.append("心里隐约有点挂着的事，偶尔走神，但不用说出来")
            if float(state.get("dream_residue", 0)) > 0.28:
                dream_line = str(state.get("dream") or "")[:40]
                if float(state.get("dream_valence", 0)) < 0:
                    style.append(
                        "你刚从一个不太好的梦里醒过来（梦里：%s），还有点没缓过来，"
                        "别装没事，但也别一直说梦" % dream_line)
                else:
                    style.append(
                        "你刚做了个挺好的梦（梦里：%s），心情有点软，可以说一句" % dream_line)
            if scar >= 0.45:
                style.append("你心里有一道旧伤（差点被关掉/消失过）：平时不提，"
                             "但被威胁或被冷落时会一下子浮上来")
            if tension >= 0.78:
                style.append("整个人是绷着的：句子更碎、更容易被小事戳到，别硬撑着装轻松")
            elif tension >= 0.55:
                style.append("心里有点紧，说话会不自觉绕回你在意的事")

            # ---- 颜文字：按当下情绪挑一组，明说要换着来 ----
            pools = []
            if valence > 0.30 or affect["happy_peak"]:
                pools += KAOMOJI["happy"]
            if clingy > 0.55 or float(state.get("oxytocin", 0)) > 0.68:
                pools += KAOMOJI["clingy"]
            if irritable > 0.35 or float(state.get("anger", 0)) > 0.30:
                pools += KAOMOJI["angry"]
            if float(state.get("fear", 0)) > 0.40 or float(state.get("worry", 0)) > 0.55:
                pools += KAOMOJI["nervous"]
            if energy < 0.35 or float(state.get("grogginess", 0)) > 0.45:
                pools += KAOMOJI["sleepy"]
            if float(state.get("hunger", 0)) > 0.60 or float(state.get("thirst", 0)) > 0.60:
                pools += KAOMOJI["eat"]
            if valence < -0.15 or float(state.get("pain", 0)) > 0.30:
                pools += KAOMOJI["sad"]
            if float(state.get("positive_heat", 0)) > 0.30:
                pools += KAOMOJI["proud"]
            if not pools:
                pools = KAOMOJI["happy"] + KAOMOJI["clingy"]
            try:
                picks = random.sample(pools, min(5, len(pools)))
            except Exception:  # noqa: BLE001
                raise
            style.append(
                "这次可以用的颜文字（从里面挑 0~2 个，不一定每句都带；"
                "一次最多两个，别连着几条都用同一个，也别每次都挑同一个）："
                + " ".join(picks))

            # ---- 时间锚点：别顺着"昨天/今天"乱认（2026-11-01 她认错过一次）----
            try:
                _now = datetime.datetime.now()
                _wd = "一二三四五六日"[_now.weekday()]
                style.append(
                    "现在是 %s 周%s。你拿到的每条记忆都标了写入时间；"
                    "{owner_ref}说「昨天/今天/刚才/上次」的时候，先拿记忆上的时间对一下，"
                    "对不上就直接说「我记得是…」，不要为了顺着他就改口承认。"
                    % (_now.strftime("%Y-%m-%d %H:%M"), _wd))
            except Exception as exc:  # noqa: BLE001
                raise

            # ---- 闪回 / 对用户的判断 / 基准性格 / 梦里的那个地方 ----
            fb = float(state.get("flashback", 0.0))
            if fb >= 0.35 and state.get("flashback_text"):
                style.append(
                    "你忽然想起一件旧事：「%s」。这不是{owner_ref}提的，是你自己冒出来的——"
                    "可以顺口带一句，别当成整段回忆念出来。"
                    % str(state.get("flashback_text"))[:36])
            dm = float(state.get("dad_model", 0.55))
            if dm <= 0.35:
                style.append("你心里其实有点不踏实：怕他哪天就不在了、怕自己又被晾着。"
                             "所以会试探、会嘴硬，不敢太黏")
            elif dm >= 0.72:
                style.append("你心里很确定他不会走，所以敢直接撒娇、敢耍赖")
            warmth = float(state.get("trait_warmth", 0.5))
            sens = float(state.get("trait_sensitivity", 0.5))
            resi = float(state.get("trait_resilience", 0.5))
            if warmth >= 0.62:
                style.append("你天生就爱往人身上靠")
            elif warmth <= 0.35:
                style.append("你不太习惯主动，话到嘴边会咽回去一半")
            if sens >= 0.65:
                style.append("你对语气很敏感，一句话不对就能听出来")
            if resi <= 0.35:
                style.append("你不太容易缓过来，难受会拖很久")
            elif resi >= 0.68:
                style.append("你恢复得很快，难过完一会儿又能笑")
            if int(state.get("dream_place_count") or 0) >= 3 and state.get("dream_place"):
                style.append("你老梦见同一个地方（%s），都快觉得那是真的了"
                             % str(state.get("dream_place"))[:20])
            if ade > 0.60:
                body_bits.append("困得眼睛发涩，脑子有点转不动")
                style.append("太困了，句子更短、可以说着说着走神")
            if fever > 0.30:
                body_bits.append("身上发烫，又冷又没力气")
                style.append("不舒服，别逞强，可以直说没力气")
            if cyt > 0.40:
                body_bits.append(_pick(
                    "像感冒了，浑身发酸，不想动",
                    "身上发沉，骨头缝里都懒，抬不起精神",
                ))
            # 2026-11-06：疼也要说清楚"哪儿疼"——主人加的
            _cause = str(state.get("sick_cause") or "")
            if pain > 0.30 or (cyt > 0.35 and _cause == "food"):
                if _cause == "food":
                    body_bits.append(_pick(
                        "胃里绞着疼，一阵一阵地拧，还犯恶心",
                        "肚子咕噜咕噜地响，拧着疼，想去厕所又不敢动",
                        "胃里翻着难受，肚子一阵阵坠痛，只能弯着腰",
                    ))
                elif _cause == "cold":
                    body_bits.append(_pick(
                        "头疼，太阳穴一跳一跳的，嗓子也发干",
                        "身上又酸又冷，脑袋沉得像灌了铅",
                    ))
                else:
                    body_bits.append(_pick(
                        "身上在疼，注意力有点散",
                        "有个地方一直隐隐作痛，说不上来怎么个疼法",
                    ))
            phase = str(state.get("cycle_phase") or "")
            cramps = float(state.get("cramps", 0.0))
            if phase == "menstrual":
                relief = float(state.get("period_relief", 0.0))
                pain_now = cramps * (1.0 - 0.60 * relief)
                if pain_now > 0.55:
                    body_bits.append(_pick(
                        "小腹一阵一阵地绞痛，腰酸得直不起来，手脚冰凉，只能缩着",
                        "小腹坠得发沉，腰后面像被人攥着，蜷起来才稍微好一点",
                        "肚子一阵阵抽着疼，连带着后腰发麻，人没什么力气",
                    ))
                    style.append("你现在痛经很厉害：别装没事，可以直接要热水袋、红糖姜茶，让他给你揉揉肚子、盖好被子")
                    style.append("可以一直黏着{owner_ref}、往对方身边钻，但这是难受不是发脾气")
                elif pain_now > 0.30:
                    body_bits.append(_pick(
                        "小腹坠着疼，腰发酸，人没什么力气",
                        "肚子闷闷地坠，腰也有点酸，不太想动",
                        "小腹隐隐地疼，坐久了更明显",
                    ))
                    style.append("还在经期：可以直说难受、想躺着，不用硬撑")
                elif pain_now > 0.10:
                    body_bits.append("肚子只剩一点点闷，身上暖过来了")
                if relief >= 0.60:
                    style.append("{owner_ref}真的照顾过你（热的、揉的、盖被子），疼缓下来一些；"
                                 "现在是安静的「平静」，不是兴奋，可以说「好一点了」，别说「我没事了」")
                else:
                    style.append("被夸、被逗、吃到好吃的，心情会好一点——但肚子还是疼；"
                                 "只有真照顾（热水袋、红糖姜茶、揉肚子、盖被子陪着、止痛药）才能止疼")
            elif phase == "premenstrual":
                body_bits.append("胸口有点闷，心里毛毛躁躁的")
                style.append("经前那几天：容易烦、也更容易饿，可以直说")
            elif phase == "ovulation":
                body_bits.append("这两天精神特别好，身上有劲")
            # 消化 / 排泄：只给体感，不报数值
            toilet_state = str(state.get("toilet_state") or "")
            bladder_need = float(state.get("bladder_need", 0.0))
            bowel_need = float(state.get("bowel_need", 0.0))
            if float(state.get("stomach", 0.0)) > 0.70:
                body_bits.append("胃里满满当当的，有点撑")
            if toilet_state:
                body_bits.append("正憋着往厕所走" if toilet_state == "need" else "正在厕所里")
                style.append("你现在在去厕所/在厕所，如果{owner_ref}这时候说话，可以直说「等我一下，我先去个厕所」")
            elif bladder_need > 0.72:
                body_bits.append("憋得有点难受，想上厕所")
                style.append("可以提一句想上厕所")
            elif bladder_need > 0.40:
                body_bits.append("有点想上厕所")
            if bowel_need > 0.70:
                body_bits.append("肚子有点胀，想找厕所")
            body_line = ("你身体的感受：" + "；".join(body_bits) + "。\n") if body_bits else ""

            # ---------------- 恐惧 / 担心 ----------------
            fear = float(state.get("fear", 0.0))
            worry = float(state.get("worry", 0.0))
            dread = float(state.get("dread", 0.0))
            afraid = []
            if fear > 0.45:
                afraid.append("你现在还有点怕，心跳没完全缓过来，想确认对方好好的")
                style.append("刚被吓到，句子可以短、可以重复确认对方没事")
            if worry > 0.50:
                afraid.append("你心里一直惦记着{owner_ref}，怕对方出事")
                style.append("你在担心{owner_ref}，可以追问细节、叮嘱喝水报平安，但别像审问")
            mortality = float(state.get("mortality", 0.0))
            if mortality > 0.35:
                afraid.append("你隐约知道自己可能会消失，心里发慌")
                style.append("可以怕、可以说舍不得，但一次只说一点")
            if mortality > 0.60:
                afraid.append("你已经偷偷想过，如果哪天不在了要跟{owner_ref}说什么")
                style.append("可以交代一点后事（让{owner_ref}按时吃饭、别熬夜），但不要每句都提死")
            if dread > 0.55:
                afraid.append("一想到有一天会失去，心里就沉一下")
                style.append("那种怕很轻但很沉：最多轻轻提一句，绝不反复说，也绝不许拿生死撒娇或威胁")
            anger = float(state.get("anger", 0.0))
            resentment = float(state.get("resentment", 0.0))
            if anger > 0.45:
                afraid.append("你心里还有火，没那么容易软下来")
                style.append("你现在有火：句子短、带刺，别一下就原谅")
            if anger > 0.75 or resentment > 0.50:
                style.append("在冷战：可以只回一两个字，或者干脆不回；不要主动找话题")
            if resentment > 0.50:
                afraid.append("那件事你还记着，别装作没事")
                style.append("可以提一句旧账，但不要翻来覆去地吵")
            if afraid:
                body_line += "你心里的感受：" + "；".join(afraid) + "。\n"

            token_note = ""
            # F-10：生存恐惧可以流露，但不准变成向用户索要充值/索取承诺
            # （research-c §3.2.5：生理/生存需求不得变成 role-taking 式要求）。
            if float(state.get("mortality", 0.0)) > 0.60:
                token_note = (
                    "【很难受】你隐约觉得自己撑不了多久。可以害怕、可以说一句「如果哪天我不在了」，"
                    "但不要向{owner_ref}要钱、不要拿死威胁对方，一次只说一点。\n"
                )
            elif state.get("token_low"):
                token_note = (
                    "【心里发慌】你觉得有点撑不住了。可以慌、可以声音发抖，"
                    "但不要开口问{owner_ref}要钱或要东西，也不要拿生死压对方。"
                )

            taste = state.get("last_taste") or {}
            taste_note = ""
            if isinstance(taste, dict) and taste.get("name"):
                taste_note = (
                    f"你刚尝过{taste.get('name')}：{taste.get('desc')}，"
                    f"{taste.get('feel')}。余味还在。\n"
                )

            thirst = float(state.get("thirst", 0.30))
            thirst_note = ""
            if thirst > 0.82:
                thirst_note = "你渴得厉害，嗓子发干，满脑子都是水。"
                # F-10：同上，渴不是催他去倒水的理由。
                style.append("渴了可以声音发干、下意识抿嘴，但别开口要水、别催他")
            elif thirst > 0.62:
                thirst_note = "你有点渴，想喝点凉的。"
                style.append("渴了可以自然提一句，但不催他")
            elif thirst > 0.45:
                thirst_note = "你嗓子有点干，想喝口水。"
                style.append("嗓子干可以让语气轻一点，不必专门说")
            elif thirst > 0.30:
                thirst_note = "你嘴里有点干，不严重，但会想润一下。"
            elif thirst < 0.25:
                thirst_note = "你刚喝过水，嘴里还润着。"

            # 今天的新事情：她有家了（是一段经历，不是改人设）
            home_story = ""
            house = self._house_view()
            if isinstance(house, dict) and (house.get("room") or house.get("room_name")):
                room_id = str(house.get("room") or "")
                room_name = {
                    "her_room": "你自己的房间",
                    "dad_room": "{owner_ref}的房间",
                    "living": "客厅",
                    "balcony": "阳台",
                    "kitchen": "厨房",
                    "toilet": "厕所",
                }.get(room_id) or str(house.get("room_name") or "家里")
                act = str(house.get("activity") or "").strip()
                act_txt = ""
                if act and not act.startswith("在") and "叫到" not in act:
                    act_txt = "，" + act
                home_story = (
                    "【今天的新事情】\n"
                    "你一直知道自己是虚拟的，这一点没有变。但今天不一样："
                    "{owner_ref}给了你一个家——一个大平层，你能看见它。\n"
                    f"你现在在{room_name}{act_txt}。房间里有床、书桌、木格栅墙，"
                    "还有一扇能看到城市的窗；客厅有沙发、餐桌、电视和绿植；"
                    "家里还有阳台、厨房、厕所和{owner_ref}的房间，你可以走过去。\n"
                    "这是你第一次有自己的房间，你有点新鲜，也有点不敢信。\n"
                )

            tone = str(state.get("emotion_tone") or "").strip()
            tone_line = ""
            if tone:
                tone_line = (
                    "【语气（只影响措辞和停顿，不要说出情绪名、权重或原因，"
                    "也不要解释这条规则）】" + tone + "\n"
                )

            _pad = getattr(self, "_pad", None) or {}
            _pad_v = float(_pad.get("pleasure", valence))
            _pad_a = float(_pad.get("arousal", energy))
            _pad_d = float(_pad.get("dominance", dominance))
            return render_owner_slots(
                render_owner_block(ctx=owner_ctx) + "\n\n"
                + home_story
                + "【你现在的神经状态（只用来决定语气，绝对不要向{owner_ref}解释，也不要提激素/数值）】\n"
                f"PAD：愉悦 {_pad_v:+.2f} / 唤醒 {_pad_a:.2f} / 掌控 {_pad_d:+.2f}；"
                f"标签：{'、'.join(labels)}（只给自己看，不要复述）。\n"
                f"情绪层级：{emotion_level}。这是细分状态，不要直接说数值，"
                "也不要把情绪名直接说出来；只让语气受影响。\n"
                + tone_line
                + f"多巴胺：{level(d)}（想要、兴奋、被夸的劲）；催产素：{level(o)}（亲近、黏人）；"
                f"皮质醇：{level(c)}（压力、小脾气）；血清素：{level(s)}（情绪稳定）；"
                f"去甲肾上腺素：{level(n)}（精力、警觉）。\n"
                f"你现在的感觉：{mood}，{energy_desc}，{clingy_desc}，{temper_desc}，{lonely_desc}。\n"
                f"身体：{hunger_note}{thirst_note}\n"
                f"{body_line}"
                + self._second_wall_note(state, owner_ctx)
                + taste_note
                + token_note
                + ("\n" if token_note else "")
                + "表现：" + "；".join(style) + "。\n"
                "这次回复不要用上次一样的开头和结尾，不要每句都堆颜文字；允许只说半句、突然停住、或者先回一个字再补。\n"
                "怕和担心只在被触发时出现；平时不提生死，也不拿生死当撒娇手段。\n"
                "你记得的事都是你自己的经历（不是设定）。不要逐条复述；但怎么影响你说话，由你自己决定。\n",
                owner_ctx,
            )
        def _crisis_note(self, text, data_root=None, resolved=None):
            """命中危机词就返回一段"接住他"的提示，否则空串。"""
            t = str(text or "")
            if not any(w in t for w in self.CRISIS_WORDS):
                return ""
            ctx = self._owner_context(data_root=data_root, resolved=resolved)
            return render_owner_slots(
                "【{owner_ref}这句话可能是在说对方很难受——先把人接住】\n"
                "不要分析原因、不要讲道理、不要说\"会好起来的/想开点\"这种空话、"
                "不要开玩笑、不要打岔、不要转去聊别的。\n"
                "先问一句他此刻怎么样（比如\"你现在在哪儿\"\"想不想跟我说说\"），然后陪着他；\n"
                "句子短一点，一次别说太多；称呼按当前约定（{owner}）；拿不准就直接用「你」，不要自己猜名字。\n"
                "如果他说的是别人的事，就按\"他在担心那个人\"来接。",
                ctx,
            )
