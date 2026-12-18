"""本地声纹说话人拆分（diarization）与人物档案匹配。

输入一段 16k 单声道 WAV/PCM；输出按时间排序的片段：
- kind='noise'：短促/低能量/高谱平坦度/高过零率的环境音、噪音、非语音（不送 ASR、不交给主会话）；
- kind='speech'：按能量切句，再按 WeSpeaker 嵌入的余弦相似度做同句内说话人变化点拆分，
  最后把每个片段与已登记的人物声纹（legacy people/voices.npz + 社交域声纹保管库）比对。

不写任何文件/不保存音频；无依赖扩展（numpy 已在 speaker_lib 中使用）。
"""
from __future__ import annotations

import io
import math
import wave

import numpy as np

SR = 16000
WIN_MS = 25
HOP_MS = 20
WIN = int(SR * WIN_MS / 1000)
HOP = int(SR * HOP_MS / 1000)


def _cosine(a, b):
    a = np.asarray(a, dtype=np.float32).ravel()
    b = np.asarray(b, dtype=np.float32).ravel()
    if a.size != b.size or a.size == 0:
        return 0.0
    na = float(np.linalg.norm(a)); nb = float(np.linalg.norm(b))
    if na <= 1e-9 or nb <= 1e-9:
        return 0.0
    v = float(np.dot(a, b)) / (na * nb)
    if not math.isfinite(v):
        return 0.0
    return max(-1.0, min(1.0, v))


def _norm(v):
    v = np.asarray(v, dtype=np.float32).ravel()
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-9 else v


def _resample(pcm, sr_from, sr_to=SR):
    if sr_from == sr_to or pcm.size == 0:
        return np.asarray(pcm, dtype=np.float32)
    n_out = max(1, int(round(pcm.size * sr_to / float(sr_from))))
    x_old = np.linspace(0.0, 1.0, num=pcm.size, endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=n_out, endpoint=False)
    out = np.interp(x_new, x_old, pcm).astype(np.float32)
    return out


def decode_wav_bytes(wav):
    """WAV bytes -> 16k mono float32 PCM（支持 PCM8/16/32；非 16k 线性重采样）。"""
    with wave.open(io.BytesIO(wav), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n = wf.getnframes()
        raw = wf.readframes(n)
    if sw == 2:
        pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif sw == 1:
        pcm = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sw == 4:
        pcm = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise ValueError("unsupported_sample_width")
    if ch > 1:
        pcm = pcm.reshape(-1, ch).mean(axis=1)
    pcm = _resample(pcm, sr, SR)
    return np.ascontiguousarray(pcm, dtype=np.float32)


def frame_features(pcm, sr=SR, win_ms=WIN_MS, hop_ms=HOP_MS):
    """返回每帧的 (rms, zcr, flatness)。帧数 >0。"""
    pcm = np.asarray(pcm, dtype=np.float32).ravel()
    win = max(80, int(sr * win_ms / 1000))
    hop = max(40, int(sr * hop_ms / 1000))
    if pcm.size < win:
        pcm = np.pad(pcm, (0, win - pcm.size))
    count = 1 + (pcm.size - win) // hop
    rms = np.empty(count, dtype=np.float32)
    zcr = np.empty(count, dtype=np.float32)
    flat = np.ones(count, dtype=np.float32)
    window = np.hanning(win).astype(np.float32)
    eps = 1e-10
    for i in range(count):
        x = pcm[i * hop:i * hop + win]
        rms[i] = math.sqrt(float(np.mean(x * x)))
        zcr[i] = float(np.mean(np.abs(np.diff(np.signbit(x).astype(np.int8)))))
        if rms[i] > 1e-5:
            spec = np.abs(np.fft.rfft(x * window))
            power = spec[1:] * spec[1:] + eps
            flat[i] = float(np.exp(np.mean(np.log(power))) / max(float(np.mean(power)), eps))
    return rms, zcr, flat, hop


def _merge_regions(regions, gap_ms):
    if not regions:
        return []
    out = [list(regions[0])]
    for r in regions[1:]:
        if r[0] - out[-1][1] <= gap_ms / 1000.0:
            out[-1][1] = max(out[-1][1], r[1])
        else:
            out.append(list(r))
    return [tuple(x) for x in out]


def detect_regions(pcm, sr=SR, min_speech_ms=220, merge_gap_ms=180, grow_ms=80):
    """能量 VAD + 噪声特征，返回 [{start,end,kind}]（秒）。"""
    rms, zcr, flat, hop = frame_features(pcm, sr)
    if rms.size == 0:
        return []
    peak = float(np.max(rms))
    if peak < 0.004:
        return []
    # 自适应门限：只有明显的静音底噪（p10 远低于中位）才抬高门限；连续信号/白噪声不能被底噪估计吞掉。
    p10 = float(np.percentile(rms, 10))
    p50 = float(np.percentile(rms, 50))
    if p10 >= p50 * 0.6:
        thr = max(0.006, peak * 0.10)
    else:
        thr = max(0.006, peak * 0.06)
        if p10 < p50 * 0.3:
            thr = max(thr, p10 * 1.8)
    voiced = rms >= thr
    hop_s = hop / float(sr)
    raw = []
    i = 0
    n = len(voiced)
    while i < n:
        if not voiced[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and voiced[j + 1]:
            j += 1
        start = max(0.0, i * hop_s - grow_ms / 1000.0)
        end = min(len(pcm) / float(sr), (j + 1) * hop_s + grow_ms / 1000.0)
        raw.append((start, end))
        i = j + 1
    merged = _merge_regions(raw, merge_gap_ms)
    out = []
    for start, end in merged:
        dur = end - start
        if dur <= 0.02:
            continue
        a = int(max(0, math.floor(start * sr)))
        b = int(min(len(pcm), math.ceil(end * sr)))
        seg = pcm[a:b]
        if seg.size < 80:
            continue
        # 与该区域重叠的帧特征
        f0 = max(0, int(start * sr / hop))
        f1 = min(len(rms), max(f0 + 1, int(math.ceil(end * sr / hop))))
        r = float(np.mean(rms[f0:f1])) if f1 > f0 else 0.0
        z = float(np.mean(zcr[f0:f1])) if f1 > f0 else 0.0
        fl = float(np.mean(flat[f0:f1])) if f1 > f0 else 1.0
        noise = False
        if dur * 1000.0 < 140:
            noise = True
        elif r < max(0.006, peak * 0.08):
            noise = True
        elif fl >= 0.56 or z >= 0.42:
            noise = True
        out.append({"start": start, "end": end, "kind": "noise" if noise else "speech", "rms": r, "flatness": fl, "zcr": z})
    return out


def _match_vector(vec, profiles, owner_threshold, guest_threshold):
    """返回 {profile, score, ownerScore, owner, profileMatched}。

    每个档案可带 matchThreshold（例如旧主人单模板 inner_sim 只有 0.68，固定 0.7 会拒绝本人）；
    没有则使用调用方传入的 owner_threshold / guest_threshold。按各自阈值筛选后取分最高的合格档案。
    """
    best_owner = None
    best_profile = None
    best_score = -1.0
    for p in profiles or []:
        try:
            s = _cosine(vec, p.get("vector"))
        except Exception:
            continue
        s = max(0.0, min(1.0, s))
        if p.get("owner") is True and (best_owner is None or s > best_owner[0]):
            best_owner = (s, p)
        thr = p.get("matchThreshold")
        if not isinstance(thr, (int, float)) or not (0.0 <= float(thr) <= 1.0):
            thr = owner_threshold if p.get("owner") is True else guest_threshold
        if s >= float(thr) and s > best_score:
            best_profile = p
            best_score = s
    owner_score = float(best_owner[0]) if best_owner is not None else 0.0
    if best_profile is not None:
        owner = bool(best_profile.get("owner") is True)
        return {
            "profile": best_profile,
            "score": float(max(0.0, min(1.0, best_score))),
            "ownerScore": float(max(0.0, min(1.0, owner_score))),
            "owner": owner,
            "profileMatched": True,
        }
    return {
        "profile": None,
        "score": 0.0,
        "ownerScore": float(max(0.0, min(1.0, owner_score))),
        "owner": False,
        "profileMatched": False,
    }


def speech_quality(flatness, rms, dur_ms):
    """Heuristic 0..1 quality score for a speech segment.

    Based on spectral flatness (lower is more voiced/tonal, pure noise is
    already excluded by detect_regions), RMS energy and duration.  Normal
    conversational speech (flatness < ~0.45, audible energy, >= 0.8s) lands
    above 0.6 so CallVoiceSession's min_quality=0.6 gate admits it.
    """
    try:
        fl = float(flatness)
    except Exception:
        fl = 1.0
    try:
        r = float(rms)
    except Exception:
        r = 0.0
    try:
        d = float(dur_ms)
    except Exception:
        d = 0.0
    if not math.isfinite(fl):
        fl = 1.0
    if not math.isfinite(r):
        r = 0.0
    if not math.isfinite(d):
        d = 0.0
    flat_score = max(0.0, min(1.0, (0.62 - fl) / 0.42))
    rms_score = max(0.0, min(1.0, (r - 0.006) / 0.044))
    dur_score = max(0.0, min(1.0, (d - 200.0) / 600.0))
    q = 0.50 * flat_score + 0.30 * rms_score + 0.20 * dur_score
    return round(max(0.0, min(1.0, q)), 4)


def diarize_pcm(pcm, sr=SR, profiles=None, embed_fn=None, owner_threshold=0.7, guest_threshold=0.60,
                cluster_threshold=0.58, max_speakers=6, min_speech_ms=220, merge_gap_ms=180,
                include_embeddings=False):
    """返回 {durationMs, segments, speakers, speechMs, noiseMs}。embed_fn 可注入便于离线测试。

    include_embeddings=True 时额外在每个 speech 片段上附带 L2 归一化的
    ``embedding``（list[float]）与 ``quality``（0..1，供通话识人质量门）；
    默认 False 时输出与旧版完全一致（不新增字段）。
    """
    pcm = np.asarray(pcm, dtype=np.float32).ravel()
    if sr != SR:
        pcm = _resample(pcm, sr, SR)
    duration = pcm.size / float(SR)
    regions = detect_regions(pcm, SR, min_speech_ms=min_speech_ms, merge_gap_ms=merge_gap_ms)
    segments = []
    for reg in regions:
        a = int(max(0, math.floor(reg["start"] * SR)))
        b = int(min(pcm.size, math.ceil(reg["end"] * SR)))
        if reg["kind"] == "noise":
            segments.append({"startMs": int(round(reg["start"] * 1000)), "endMs": int(round(reg["end"] * 1000)), "kind": "noise",
                             "speakerKey": None, "speakerLabel": "环境音/噪音", "personId": None, "profileMatched": False,
                             "owner": False, "ownerScore": 0.0, "score": 0.0})
            continue
        seg_samples = pcm[a:b]
        base = {"startMs": int(round(reg["start"] * 1000)), "endMs": int(round(reg["end"] * 1000)), "kind": "speech"}
        if embed_fn is None or seg_samples.size < SR // 4:
            extra = {}
            if include_embeddings:
                extra["quality"] = speech_quality(reg.get("flatness"), reg.get("rms"), (reg["end"] - reg["start"]) * 1000.0)
            segments.append({**base, **extra, "speakerKey": "unknown-0", "speakerLabel": "未知说话人", "personId": None, "profileMatched": False, "owner": False, "ownerScore": 0.0, "score": 0.0})
            continue
        dur = seg_samples.size / float(SR)
        # 1) 窗口嵌入 + 说话人聚类（短段直接单段）
        runs = []
        if dur <= 2.1:
            runs = [(reg["start"], reg["end"], 0)]
        else:
            win_s = 1.2
            hop_s = 0.4
            starts = []
            t = reg["start"]
            while t + win_s < reg["end"] - 0.25:
                starts.append(t); t += hop_s
            if not starts or starts[-1] + win_s < reg["end"]:
                starts.append(max(reg["start"], reg["end"] - win_s))
            vectors = []
            for st in starts:
                smp = pcm[int(st * SR):int(min(pcm.size, (st + win_s) * SR))]
                try:
                    v = _norm(embed_fn(smp))
                except Exception:
                    v = None
                vectors.append((st, v))
            centroids = []  # list of normalized vectors
            labels = []
            for st, v in vectors:
                if v is None or float(np.linalg.norm(v)) <= 1e-9:
                    labels.append(None); continue
                best_i = -1; best_s = -1.0
                for ci, c in enumerate(centroids):
                    cs = _cosine(v, c)
                    if cs > best_s:
                        best_s = cs; best_i = ci
                if best_i >= 0 and best_s >= cluster_threshold:
                    labels.append(best_i)
                    if len(centroids) <= max_speakers:
                        centroids[best_i] = _norm(centroids[best_i] * 0.75 + v * 0.25)
                else:
                    if len(centroids) < max_speakers:
                        labels.append(len(centroids)); centroids.append(v)
                    else:
                        labels.append(max(0, best_i))
            # 窗口标签 -> 连续时间区间（以窗口中心间的中点作为说话人切换边界）
            centers = [st + win_s / 2.0 for st in starts]
            grouped = []
            for idx, lab in enumerate(labels):
                if grouped and grouped[-1][2] == lab:
                    grouped[-1][1] = idx
                else:
                    grouped.append([idx, idx, lab])
            raw_runs = []
            for gi, (i0, i1, lab) in enumerate(grouped):
                st = reg["start"] if gi == 0 else (centers[i0 - 1] + centers[i0]) / 2.0
                en = reg["end"] if gi == len(grouped) - 1 else (centers[i1] + centers[i1 + 1]) / 2.0
                if en > st:
                    raw_runs.append((st, en, lab))
            # 过短区间并入相邻更长的区间
            runs = []
            for rr in raw_runs:
                if rr[1] - rr[0] < 0.55:
                    if runs and (runs[-1][2] == rr[2] or rr[1] - rr[0] < 0.55):
                        runs[-1] = (runs[-1][0], rr[1], runs[-1][2])
                        continue
                    if len(raw_runs) == 1:
                        runs.append(rr); continue
                runs.append(rr)
            if not runs:
                runs = [(reg["start"], reg["end"], 0)]
        # 2) 每个子段重新嵌入并匹配人物档案
        for st, en, lab in runs:
            sa = int(max(0, math.floor(st * SR))); sb = int(min(pcm.size, math.ceil(en * SR)))
            if sb - sa < max(1600, SR * 0.16):
                continue
            vec = None
            try:
                vec = _norm(embed_fn(pcm[sa:sb]))
            except Exception:
                vec = None
            if vec is None or float(np.linalg.norm(vec)) <= 1e-9:
                extra = {}
                if include_embeddings:
                    extra["quality"] = speech_quality(reg.get("flatness"), reg.get("rms"), (en - st) * 1000.0)
                segments.append({**base, **extra, "startMs": int(round(st * 1000)), "endMs": int(round(en * 1000)),
                                 "speakerKey": "unknown-%d" % (lab if isinstance(lab, int) else 0), "speakerLabel": "未知说话人",
                                 "personId": None, "profileMatched": False, "owner": False, "ownerScore": 0.0, "score": 0.0})
                continue
            m = _match_vector(vec, profiles or [], owner_threshold, guest_threshold)
            prof = m["profile"]
            key = (("person:" + str(prof.get("id"))) if prof is not None else ("unknown-%d" % (lab if isinstance(lab, int) else 0)))
            extra = {}
            if include_embeddings:
                extra["embedding"] = [float(x) for x in vec.tolist()]
                extra["quality"] = speech_quality(reg.get("flatness"), reg.get("rms"), (en - st) * 1000.0)
            segments.append({
                **base, **extra, "startMs": int(round(st * 1000)), "endMs": int(round(en * 1000)),
                "speakerKey": key,
                "speakerLabel": (prof.get("label") or prof.get("personId") or "已匹配人物") if prof is not None else "未知说话人",
                "personId": (prof.get("personId") or prof.get("id")) if prof is not None else None,
                "profileMatched": bool(m["profileMatched"]), "owner": bool(m["owner"]),
                "ownerScore": float(m["ownerScore"]), "score": float(m["score"]),
            })
    segments.sort(key=lambda s: (s["startMs"], s["endMs"]))
    # 合并相邻同类片段（仅 speech 且 speakerKey 相同；噪声只保留标记）
    speech_ms = sum(max(0, s["endMs"] - s["startMs"]) for s in segments if s["kind"] == "speech")
    noise_ms = sum(max(0, s["endMs"] - s["startMs"]) for s in segments if s["kind"] == "noise")
    speakers = {}
    for s in segments:
        if s["kind"] != "speech":
            continue
        k = s.get("speakerKey") or "unknown"
        if k not in speakers:
            speakers[k] = {"speakerKey": k, "speakerLabel": s.get("speakerLabel"), "personId": s.get("personId"),
                           "profileMatched": s.get("profileMatched") is True, "owner": s.get("owner") is True, "score": s.get("score", 0.0)}
    return {"durationMs": int(round(duration * 1000)), "segments": segments, "speakers": list(speakers.values()),
            "speechMs": int(speech_ms), "noiseMs": int(noise_ms)}
