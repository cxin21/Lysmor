#!/bin/bash
# v07 原生页签逐个验证：点击 -> 抓正文/iframe -> 截图
# 用法: bash shot-tabs.sh <bsk-session>
set -u
export BSK_AUTO_START=0 MSYS_NO_PATHCONV=1
SID="${1:?usage: shot-tabs.sh <bsk-session>}"
OUT="D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/docs/verify/v07-native-panes"
mkdir -p "$OUT"
PANES=(life memory house gallery config live2d room3d room2d brainmap gallerypage hub she video notes playalong pet obs dress)
for p in "${PANES[@]}"; do
  bsk evaluate --session "$SID" --json "(function(){var b=document.querySelector('[data-lysmor-nav] [data-pane=$p]'); if(!b) return 'NO-BTN:$p'; b.click(); return 'clicked:$p';})()" > "$OUT/click-$p.txt" 2>&1
  sleep 2.5
  bsk evaluate --session "$SID" --json "(function(){var body=document.querySelector('[data-lysmor-body]'); var ifr=document.querySelectorAll('[data-lysmor-body] iframe'); var srcs=[]; for(var i=0;i<ifr.length;i++) srcs.push(ifr[i].src); return JSON.stringify({pane:'$p', text:body?(body.innerText||'').slice(0,320):'NO-BODY', iframeCount:srcs.length, iframes:srcs});})()" > "$OUT/pane-$p.txt" 2>&1
  bsk screenshot --session "$SID" --out "D:\\DSH-PLUGIN\\Lysmor\\dsh-plugin\\lysmor-companion\\docs\\verify\\v07-native-panes\\tab-$p.png" > /dev/null 2>&1
  echo "== $p =="
  tail -c 400 "$OUT/pane-$p.txt"; echo
done
echo ALL-DONE
