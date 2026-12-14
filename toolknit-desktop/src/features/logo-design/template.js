export default `<div id="logoDesignOverlay" class="logo-design-overlay" role="dialog" aria-modal="true" aria-labelledby="logoDesignTitle" aria-hidden="true" inert>
  <header class="logo-design-header"><button id="logoDesignBack" type="button" data-tool-close aria-label="返回首页">← <span>返回首页</span></button><span>TOOLKNIT · 图像工具</span></header>
  <main class="logo-design-main"><section class="logo-design-intro"><p>BRAND MARK STUDIO</p><h1 id="logoDesignTitle">Logo 设计器</h1><span>编辑字标、选择图形与配色，实时预览并导出矢量文件。</span></section>
    <div class="logo-design-workbench"><section class="logo-design-controls" aria-label="Logo 设置">
      <label>品牌名称<input id="logoDesignName" maxlength="32" value="NORTHLINE" autocomplete="off"></label>
      <label>副标题<input id="logoDesignTagline" maxlength="48" value="DESIGN FOR EVERY DAY" autocomplete="off"></label>
      <label>图形<select id="logoDesignMark"><option value="orbit">轨道</option><option value="diamond">菱形</option><option value="leaf">叶片</option><option value="initial">首字母</option></select></label>
      <label>排版<select id="logoDesignLayout"><option value="horizontal">图文横排</option><option value="stacked">上下排列</option><option value="wordmark">纯字标</option></select></label>
      <fieldset><legend>主色</legend><div class="logo-design-swatches"><button type="button" data-logo-color="#1b3a35" aria-label="森林绿" aria-pressed="true"></button><button type="button" data-logo-color="#263a73" aria-label="靛蓝" aria-pressed="false"></button><button type="button" data-logo-color="#a34b32" aria-label="陶土红" aria-pressed="false"></button><button type="button" data-logo-color="#202124" aria-label="石墨黑" aria-pressed="false"></button><input id="logoDesignCustomColor" type="color" value="#1b3a35" aria-label="自定义主色"></div></fieldset>
    </section><section class="logo-design-preview-area"><div class="logo-design-preview-head"><span>实时预览</span><span>SVG · 可缩放</span></div><div class="logo-design-paper"><div id="logoDesignPreview" aria-live="polite"></div></div><p>所有绘制在本机完成，导出后可继续在矢量编辑器中调整。</p><div class="logo-design-export"><button id="logoDesignExportSvg" type="button">导出 SVG</button><button id="logoDesignExportPng" type="button">导出 PNG</button></div></section></div>
  </main>
</div>`;
