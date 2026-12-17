(() => {
  const canvas = document.getElementById('live2d');
  if (!canvas || !window.PIXI || !PIXI.live2d) return;
  const compact = new URLSearchParams(location.search).get('compact') === '1';

  const app = new PIXI.Application({
    view: canvas,
    transparent: true,
    resizeTo: window,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
  });

  let model = null;
  let holder = null;
  let fitScale = 1;

  window.setGaze = (x, y) => {
    window.__gazeX = Math.max(-1, Math.min(1, Number(x) || 0));
    window.__gazeY = Math.max(-1, Math.min(1, Number(y) || 0));
    window.__gazeTime = performance.now();
  };

  function fit() {
    if (!model || !holder) return;
    const w = app.renderer.width / app.renderer.resolution;
    const h = app.renderer.height / app.renderer.resolution;
    if (compact) {
      fitScale = Math.min(w / model.width, h / model.height) * 2.0;
      holder.scale.set(fitScale);
      holder.x = (w - model.width * fitScale) / 2;
      holder.y = -model.height * fitScale * 0.02;
    } else {
      fitScale = Math.min((w * 0.92) / model.width, (h * 0.90) / model.height);
      holder.scale.set(fitScale);
      holder.x = (w - model.width * fitScale) / 2;
      holder.y = h - model.height * fitScale - h * 0.04;
    }
  }

  /** M4-5 I-4（§5.9 第 2 条）：与 live2d.js 同形状的 core 适配器。
   *  - 把 moodface 的 beforeModelUpdate(fn) / on('beforeModelUpdate', fn) 注册到 model.internalModel EventEmitter；
   *  - 保留 coreModel 字段与参数读写方法，其余方法从 coreModel 透传（this 绑定正确）；
   *  - internalModel.on 不可用时原样返回 coreModel → moodface 自动 static 回退，不崩溃。
   */
  function __lysmorCompanionCoreAdapter(model, coreModel) {
    if (!coreModel) return coreModel;
    const im = model && model.internalModel;
    if (!im || typeof im.on !== 'function') return coreModel;
    const adapter = {
      coreModel,
      beforeModelUpdate(fn) {
        if (typeof fn !== 'function') return false;
        try { im.on('beforeModelUpdate', fn); return true; } catch (e) { return false; }
      },
      on(event, fn) {
        if (event !== 'beforeModelUpdate') return false;
        return adapter.beforeModelUpdate(fn);
      },
      setParameterValueById(id, value) {
        if (typeof coreModel.setParameterValueById === 'function') return coreModel.setParameterValueById(id, value);
      },
      getParameterValueById(id) {
        if (typeof coreModel.getParameterValueById === 'function') return coreModel.getParameterValueById(id);
      },
    };
    if (typeof Proxy === 'function') {
      return new Proxy(adapter, {
        get(target, prop) {
          if (prop in target) return target[prop];
          const v = coreModel[prop];
          return typeof v === 'function' ? v.bind(coreModel) : v;
        },
      });
    }
    return adapter;
  }

  (async () => {
    try {
      model = await PIXI.live2d.Live2DModel.from('/static/live2d/companion/model3.json', {
        autoInteract: !compact,
      });
      holder = new PIXI.Container();
      holder.addChild(model);
      app.stage.addChild(holder);

      fit();
      window.addEventListener('resize', fit);
      window.__live2dReady = true;
      document.getElementById('avatar-picker')?.style.setProperty('display', 'none');
      const core = model.internalModel?.coreModel;
      window.__companionRegisterCore?.(__lysmorCompanionCoreAdapter(model, core));
      app.ticker.add(() => {
        const t = performance.now() / 1000;
        try {
          let gx = Number(window.__gazeX || 0);
          let gy = Number(window.__gazeY || 0);
          if (performance.now() - Number(window.__gazeTime || 0) > 450) {
            gx += (0 - gx) * 0.24;
            gy += (0 - gy) * 0.24;
            window.__gazeX = gx;
            window.__gazeY = gy;
          }
          // M4-5 I-4：与 live2d.js 同一协调规则 —— hook 模式下口型/表情/眨眼/look 由
          // beforeModelUpdate 钩子按顺序写；moodface 显式提供 __companionLookParams 时眼球交给钩子，
          // 避免 ticker 与钩子每帧双写。头部/身体/呼吸是 moodface 不碰的参数，仍由 ticker 驱动。
          const moodfaceHook = window.__companionMoodfaceMode === 'hook';
          const moodfaceOwnsLook = moodfaceHook && window.__companionLookParams && typeof window.__companionLookParams === 'object';
          if (!moodfaceOwnsLook) {
            core?.setParameterValueById('ParamEyeBallX', gx * 0.95);
            core?.setParameterValueById('ParamEyeBallY', -gy * 0.85);
          }
          core?.setParameterValueById('ParamAngleX', Math.sin(t * 0.7) * 2 + gx * 9);
          core?.setParameterValueById('ParamAngleY', Math.sin(t * 0.9 + 0.7) * 2 - gy * 7);
          core?.setParameterValueById('ParamBodyAngleX', Math.sin(t * 0.45) * 1.5 + gx * 2.5);
          core?.setParameterValueById('ParamBreath', (Math.sin(t * 1.25) + 1) * 0.5);
          if (!moodfaceHook) {
            core?.setParameterValueById('ParamMouthOpenY', Math.min(0.9, Number(window.__companionLevel || 0) * 2.2));
          }
        } catch (e) {}
      });
      console.log('Live2D ready', model.width, model.height);
    } catch (e) {
      console.error('Live2D load failed', e);
    }
  })();
})();




