import { layoutMarkup } from './layout.js';
import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

const text = key => `data-i18n="home.screenRecording.${key}"`;

export default `<div id="screenRecordingOverlay" class="pdf-merge-overlay pdf-merge-v2 tool-page-v2-light screen-recording" data-tool-page-chrome data-ui role="dialog" aria-modal="true" aria-hidden="true" aria-labelledby="screenRecordingTitle" inert>
  ${toolTopbarMarkup({ tag: 'SCREEN RECORDER' })}
  <main class="screen-recording-workbench">
    <div class="rec-setup" data-rec-setup>
      <aside class="rec-poster">
        <div class="rec-poster-kicker">SCREEN RECORDER</div>
        <h1 id="screenRecordingTitle" class="rec-title" data-i18n="home.toolNames.screenRecording"></h1>
        <p class="rec-subtitle" ${text('studioIntro')}></p>
        <div class="rec-poster-note"><span>LOCAL ONLY</span><strong ${text('studioLocal')}></strong></div>
        <div class="rec-steps">
          ${['source', 'start', 'studioEdit', 'studioExport'].map((key, i) => `<div class="rec-step${i ? '' : ' is-active'}"><span>0${i+1}</span><div><strong ${text(key)}></strong><p ${text('studioStep'+i)}></p></div></div>`).join('')}
        </div>
      </aside>
      <div class="rec-console">
        <header class="rec-heading">
          <div class="rec-tabs">
            ${['settings','advanced','history'].map(key => `<button type="button" data-rec-tab="${key}" ${text(key)}></button>`).join('')}
          </div>
          ${layoutMarkup(text)}
        </header>
        <div class="rec-scroll" data-rec-scroll>
          <section class="screen-recording-controls" data-rec-pane="settings">
            <div class="screen-recording-field" data-rec-part="source">
              <label for="screenRecordingSource" ${text('source')}></label>
              <div class="rec-sources">
                ${['monitor','window','region'].map(key => `<button type="button" data-rec-kind="${key}"><i data-lucide="${key==='monitor'?'monitor':key==='window'?'app-window':'scan'}"></i><span ${text('mode'+key)}></span></button>`).join('')}
              </div>
              <div class="screen-recording-row">
                <select id="screenRecordingSource" data-rec-source aria-describedby="screenRecordingSourceError"></select>
                <button type="button" data-rec-refresh ${text('refresh')}></button>
              </div>
              <p id="screenRecordingSourceError" data-rec-source-error role="status" hidden></p>
              <div class="screen-recording-row screen-recording-region" data-rec-region hidden>
                <output data-rec-region-size aria-live="polite"></output>
                <button type="button" data-rec-pick-region ${text('pickRegion')}></button>
              </div>
              <button type="button" class="screen-recording-preview-button" aria-expanded="false" data-rec-preview-source ${text('previewSource')}></button>
              <div class="rec-source-stage" data-rec-source-stage hidden>
                <div data-rec-source-image hidden></div>
              </div>
              <div class="screen-recording-actions" data-rec-mask-actions hidden>
                <button type="button" data-rec-mask-draw aria-pressed="false"><i data-lucide="scan"></i><span ${text('maskDraw')}></span></button>
                <button type="button" data-rec-mask-undo><i data-lucide="undo-2"></i><span ${text('maskUndo')}></span></button>
              </div>
              <p class="screen-recording-meta" data-rec-mask-hint data-rec-part="hints" hidden ${text('maskHint')}></p>
            </div>
            <fieldset class="screen-recording-field screen-recording-options" data-rec-part="quality">
              <legend ${text('videoQuality')}></legend>
              <label data-rec-part="quality"><span ${text('quality')}></span><select data-rec-quality>
                  <option value="compact" ${text('qualityCompact')}></option>
                  <option value="standard" selected ${text('qualityStandard')}></option>
                  <option value="high" ${text('qualityHigh')}></option>
                </select></label>
              <label data-rec-part="quality"><span ${text('frameRate')}></span><select data-rec-frame-rate aria-describedby="recRateInfo"><option value="30">30 FPS</option></select></label>
              <p class="screen-recording-meta screen-recording-recovery-option" data-rec-part="quality" id="recRateInfo"><span data-rec-rate-info></span> <span data-rec-part="hints" data-rec-rate-hint ${text('rateHint')}></span></p>
            </fieldset>
            <fieldset class="screen-recording-field screen-recording-audio" data-rec-audio data-rec-part="audio">
              <legend ${text('audio')}></legend>
              <label class="rec-switch-field"><span ${text('systemSound')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-system-sound aria-describedby="screenRecordingSystemSoundHint"><span aria-hidden="true"></span></span></label>
              <label class="rec-switch-field" data-rec-application-field hidden><span ${text('applicationAudio')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-application-audio><span aria-hidden="true"></span></span></label>
              <meter data-rec-system-level min="0" max="1" hidden></meter>
              <p id="screenRecordingSystemSoundHint" data-rec-part="hints" class="screen-recording-meta" ${text('systemSoundHint')}></p>
              <label class="rec-switch-field"><span ${text('microphone')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-microphone><span aria-hidden="true"></span></span></label>
              <label class="screen-recording-device" data-rec-microphone-field hidden><span ${text('microphoneDevice')}></span>
                <select data-rec-microphone-device></select>
              </label>
              <meter data-rec-microphone-level min="0" max="1" hidden></meter>
              <p class="screen-recording-meta" data-rec-audio-warning role="status" hidden></p>
              <label class="rec-switch-field" data-rec-tracks-field hidden><span ${text('separateTracks')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-tracks><span aria-hidden="true"></span></span></label>
            </fieldset>
            <div class="screen-recording-field">
              <span id="screenRecordingOutputLabel" ${text('output')}></span>
              <div class="screen-recording-row">
                <output aria-labelledby="screenRecordingOutputLabel" data-rec-output></output>
                <button type="button" data-rec-choose ${text('choose')}></button>
              </div>
              <p class="screen-recording-meta" data-rec-format></p>
              <p class="screen-recording-meta" data-rec-disk role="status" hidden></p>
            </div>
          </section>
          <section class="screen-recording-controls" data-rec-pane="advanced" hidden>
            <div class="rec-utilities">
              <button type="button" data-open-recording-shortcuts><i data-lucide="keyboard"></i><span data-i18n="settings.shortcuts.title"></span><i data-lucide="chevron-right"></i></button>
              <button type="button" data-rec-preflight><i data-lucide="activity"></i><span data-i18n="captureDiagnostics.preflight"></span><i data-lucide="chevron-right"></i></button>
            </div>
            <fieldset class="screen-recording-field screen-recording-options" data-rec-options>
              <legend class="rec-visually-hidden" ${text('recordingOptions')}></legend>
              <section class="rec-option-group">
                <h3 ${text('encoding')}></h3>
                <label data-rec-part="format"><span ${text('outputContainer')}></span><select data-rec-container>
                    <option value="mp4">MP4</option><option value="mov">MOV</option><option value="mkv">MKV</option><option value="webm">WebM</option>
                  </select></label>
                <label data-rec-part="format"><span ${text('outputCodec')}></span><select data-rec-codec></select></label>
                <p class="screen-recording-meta screen-recording-recovery-option" data-rec-postprocess hidden ${text('outputPostprocess')} data-rec-part="format hints"></p>
                <div class="screen-recording-size" data-rec-part="estimate">
                  <p data-rec-size-estimate></p>
                  <p class="screen-recording-meta" data-rec-working-size hidden></p>
                  <p class="screen-recording-meta" ${text('sizeEstimateNote')} data-rec-part="hints"></p>
                </div>
              </section>
              <section class="rec-option-group">
                <h3 ${text('cameraCursor')}></h3>
                <label class="rec-switch-field" data-rec-part="cursor"><span ${text('showCursor')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-show-cursor checked><span aria-hidden="true"></span></span></label>
                <label data-rec-part="cursor"><span ${text('cursorStyle')}></span><select data-rec-cursor>
                    <option value="show" ${text('cursorNormal')}></option>
                    <option value="highlight" ${text('cursorHighlight')}></option>
                    <option value="ring" ${text('cursorRing')}></option>
                  </select></label>
                <p class="screen-recording-meta screen-recording-recovery-option" ${text('cursorTrackHint')} data-rec-part="cursor hints"></p>
                <label class="rec-switch-field screen-recording-recovery-option" data-rec-part="camera"><span ${text('cameraPip')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-camera><span aria-hidden="true"></span></span></label>
              </section>
              <section class="rec-option-group">
                <h3 ${text('timing')}></h3>
                <label data-rec-part="countdown"><span ${text('countdown')}></span><select data-rec-countdown>
                    <option value="3" ${text('countdownThree')}></option>
                    <option value="0" ${text('countdownOff')}></option>
                  </select></label>
                <label data-rec-part="limits"><span ${text('stopAfterMinutes')}></span><input type="number" min="1" max="1440" step="1" data-rec-stop-minutes placeholder="—" aria-describedby="screenRecordingLimitsHint"></label>
                <label data-rec-part="limits"><span ${text('splitSizeMb')}></span><input type="number" min="1" max="100000" step="1" data-rec-split-mb placeholder="—" aria-describedby="screenRecordingLimitsHint"></label>
                <p id="screenRecordingLimitsHint" class="screen-recording-meta screen-recording-recovery-option" ${text('limitsHint')} data-rec-part="limits hints"></p>
                <label class="rec-switch-field screen-recording-recovery-option" data-rec-part="recovery"><span ${text('recoverable')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-recovery><span aria-hidden="true"></span></span></label>
              </section>
              <section class="rec-option-group">
                <h3 ${text('windowOptions')}></h3>
                <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="mainWindow"><span ${text('hideMainOnStart')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-hide-main checked aria-describedby="recMainWindowHint"><span aria-hidden="true"></span></span></label>
                <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="mainWindow"><span ${text('minimizeMainOnStart')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-minimize-main checked aria-describedby="recMainWindowHint"><span aria-hidden="true"></span></span></label>
                <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="mainWindow"><span ${text('showMainOnFinish')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-show-main checked aria-describedby="recMainWindowHint"><span aria-hidden="true"></span></span></label>
                <p class="screen-recording-meta screen-recording-recovery-option" id="recMainWindowHint" data-rec-main-hint data-rec-part="mainWindow" hidden></p>
                <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="toolbar"><span ${text('includeToolbar')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-include-toolbar checked><span aria-hidden="true"></span></span></label>
              </section>
            </fieldset>
            <section class="screen-recording-profile-panel" data-rec-part="profiles">
              <fieldset class="screen-recording-profile" data-rec-profiles>
                <legend ${text('profiles')}></legend>
                <p data-rec-part="hints" class="screen-recording-meta" ${text('profileExplanation')}></p>
                <label><span ${text('activeProfile')}></span><select data-rec-profile-list></select></label>
                <div class="screen-recording-actions">
                  <button type="button" data-rec-profile-start ${text('startProfile')}></button>
                  <button type="button" data-rec-profile-remove ${text('removeProfile')}></button>
                </div>
                <label><span ${text('profileName')}></span><input type="text" maxlength="72" data-rec-profile-name></label>
                <button type="button" data-rec-profile-save ${text('saveProfile')}></button>
                <p data-rec-part="hints" class="screen-recording-meta" ${text('profileShortcut')}></p>
              </fieldset>
            </section>
          </section>
          <section data-rec-pane="history" hidden>
            <section class="screen-recording-history" data-rec-recoveries aria-labelledby="screenRecordingRecoveryTitle" hidden>
              <header class="screen-recording-history-header">
                <h2 id="screenRecordingRecoveryTitle" data-rec-recovery-title tabindex="-1" ${text('recoveries')}></h2>
                <button type="button" data-rec-retry-recovery-read ${text('retryRecoveryRead')} hidden></button>
              </header>
              <p class="screen-recording-meta" data-rec-recovery-action-error role="status" hidden></p>
              <p class="screen-recording-meta" data-rec-recoveries-error role="status" hidden></p>
              <ul data-rec-recovery-list></ul>
              <p class="screen-recording-meta" data-rec-interruptions-error role="status" hidden></p>
              <ul data-rec-interruption-list></ul>
            </section>
            <section class="screen-recording-history" aria-labelledby="screenRecordingHistoryTitle" data-rec-history data-rec-part="history" hidden >
              <header class="screen-recording-history-header">
                <h2 id="screenRecordingHistoryTitle" ${text('history')}></h2>
                <button type="button" data-history-refresh ${text('refresh')}></button>
              </header>
              <p data-history-message class="screen-recording-meta" role="status" hidden></p>
              <ul data-history-list></ul>
            </section>
          </section>
          <section class="screen-recording-session">
            <p class="screen-recording-meta" data-rec-hidden-summary hidden></p>
            <button type="button" data-rec-fix-limits hidden ${text('layoutFixLimits')}></button>
            <p class="screen-recording-meta" data-rec-annotation-hint role="status" hidden></p>
            <section class="screen-recording-camera-control" data-rec-camera-control data-rec-part="camera" hidden>
              <label><span ${text('cameraSize')}></span><input type="range" min="10" max="50" step="1" data-rec-camera-size></label>
              <div class="screen-recording-camera-stage" data-rec-camera-stage>
                <button type="button" data-rec-camera-position ${text('cameraPosition')}></button>
              </div>
            </section>
            <p class="screen-recording-meta" data-rec-tray-hint data-rec-part="hints" ${text('trayHint')} hidden></p>
            <p class="screen-recording-message" data-rec-message role="alert" hidden></p>
            <p class="screen-recording-meta" data-rec-health role="status" hidden></p>
            <ul class="capture-checks" data-rec-checks aria-live="polite" hidden></ul>
            <div class="screen-recording-actions">
              <button type="button" data-rec-fix-microphone ${text('chooseMicrophone')} hidden></button>
              <button type="button" data-rec-disable-microphone ${text('retryWithoutMicrophone')} hidden></button>
              <button type="button" data-rec-fix-output ${text('chooseAnotherOutput')} hidden></button>
              <button type="button" data-rec-retry-save ${text('saveRecordingAs')} hidden></button>
            </div>
            <div class="rec-last">
              <strong ${text('latestSession')}></strong>
              <p class="screen-recording-path" data-rec-saved-path hidden></p>
              <button type="button" data-rec-diagnosis data-i18n="captureDiagnostics.open" hidden></button>
            </div>
            <p class="screen-recording-meta" data-rec-volume-count role="status" hidden></p>
            <section class="screen-recording-markers" data-rec-part="markers" aria-labelledby="screenRecordingMarkersTitle">
              <header class="screen-recording-history-header">
                <h3 id="screenRecordingMarkersTitle" ${text('timelineMarkers')}></h3>
                <button type="button" data-rec-mark ${text('mark')} disabled></button>
              </header>
              <p class="screen-recording-meta" data-rec-marker-count role="status"></p>
              <ol data-rec-marker-list aria-labelledby="screenRecordingMarkersTitle" tabindex="0" hidden></ol>
            </section>
          </section>
        </div>
        <footer class="rec-dock">
          <div class="rec-status">
            <div class="screen-recording-indicator"><span data-rec-indicator></span><span data-rec-phase role="status"></span></div>
            <time class="screen-recording-clock" data-rec-clock></time>
          </div>
          <div class="screen-recording-actions">
            <button type="button" data-rec-play ${text('play')} hidden></button>
            <button type="button" data-rec-review ${text('review')} hidden></button>
            <button type="button" data-rec-annotate hidden></button>
            <button type="button" data-rec-show-toolbar ${text('showToolbar')} hidden></button>
            <button type="button" data-rec-camera-toggle hidden></button>
            <button type="button" data-rec-reveal ${text('reveal')} hidden></button>
            <label class="rec-switch-field" data-rec-preference><span ${text('setupFloat')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-float checked><span aria-hidden="true"></span></span></label>
            <button type="button" data-rec-pause-toggle hidden></button>
            <button type="button" class="screen-recording-primary" data-rec-stop ${text('stop')}></button>
            <button type="button" class="screen-recording-primary" data-rec-start ${text('start')}></button>
          </div>
        </footer>
      </div>
    </div>
    <section class="screen-recording-review" data-rec-review-panel aria-labelledby="screenRecordingReviewTitle" hidden>
      <div class="rec-stage">
        <button type="button" data-rec-fullscreen disabled>
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"/></svg>
          <span ${text('fullscreen')}></span>
        </button>
        <div class="rec-preview" data-rec-player tabindex="-1">
          <div class="rec-viewport" data-rec-viewport>
            <video data-rec-video playsinline preload="metadata"></video>
          </div>
          <div class="rec-viewer-controls" data-rec-viewer-controls hidden>
            <button type="button" class="rec-play" data-rec-viewer-play></button>
            <input type="range" data-rec-viewer-seek min="0" step="1" value="0">
            <output data-rec-viewer-time aria-live="off"></output>
            <button type="button" data-rec-viewer-mute></button>
            <button type="button" data-rec-exit-fullscreen ${text('exitFullscreen')}></button>
          </div>
        </div>
        <div class="rec-transport">
          <button type="button" class="rec-play" data-rec-toggle-play></button>
          <input data-rec-scrub type="range" min="0" max="0" step="1" value="0">
          <output data-rec-time></output>
          <button type="button" data-rec-mute></button>
          <input data-rec-volume type="range" min="0" max="1" step="0.01" value="1">
        </div>
        <div class="rec-filename"><strong data-rec-filename></strong><button type="button" data-rec-location ${text('reveal')}></button></div>
      </div>
      <div class="rec-inspector">
        <header class="screen-recording-history-header">
          <div><small>VIDEO EDITOR</small><h2 id="screenRecordingReviewTitle" ${text('studioEdit')}></h2></div>
          <button type="button" data-rec-review-close ${text('studioBack')}></button>
        </header>
        <div class="screen-recording-actions" data-rec-review-notice hidden>
          <span role="status" ${text('newRecordingSaved')}></span>
          <button type="button" data-rec-review-latest ${text('switchRecording')}></button>
        </div>
        <div class="rec-scroll" data-rec-edit-scroll>
          <div class="screen-recording-actions" data-rec-external-preview hidden>
            <button type="button" data-rec-open-player ${text('openSystemPlayer')}></button>
          </div>
          <section class="rec-editor" data-rec-editor hidden>
            <section class="rec-edit-card">
            <div class="rec-axis"><output data-rec-edit-time></output>
              <button type="button" data-rec-out>−</button><button type="button" data-rec-in>+</button>
            </div>
            <div class="rec-tracks">
              <div class="rec-labels"><span ${text('sourceTrack')}></span><span ${text('zoomTrack')}></span></div>
              <div class="rec-rail" data-rec-rail>
                <div class="rec-timeline" data-rec-timeline>
                  <div class="rec-ruler" data-rec-ruler></div>
                  <div class="rec-film">
                    <canvas data-rec-frames width="1200" height="72" aria-hidden="true"></canvas>
                    <div data-rec-cut-shading></div>
                    <input data-rec-seek type="range" min="0" max="0" step="1" value="0">
                  </div>
                  <div class="rec-segments" data-rec-segments></div>
                  <span class="rec-head" aria-hidden="true"></span>
                </div>
              </div>
            </div>
            <div class="screen-recording-actions">
              <button type="button" data-rec-split ${text('splitZoom')}></button>
              <button type="button" data-rec-merge ${text('mergeZoom')}></button>
              <button type="button" data-rec-reset-zoom ${text('resetZoom')}></button>
            </div>
            </section>
            <section class="rec-edit-card">
            <h3 ${text('currentSegment')}></h3>
            <div class="rec-zoom-row screen-recording-actions">
              <select data-rec-segment></select>
              <span ${text('zoomFactor')}></span>
              <div role="group" data-rec-zoom>
                ${[1, 1.5, 2, 2.5, 3].map(z => `<button type="button" data-rec-factor="${z}" aria-pressed="false">${z}×</button>`).join('')}
              </div>
            </div>
            <p class="screen-recording-meta" data-rec-zoom-hint></p>
            </section>
          </section>
          <div class="screen-recording-actions screen-recording-trim-controls" role="group" data-i18n-aria-label="home.screenRecording.studioTrim">
            <label><span ${text('trimStart')}></span><input data-rec-trim-start type="range" min="0" max="0" step="0.001" disabled><output data-rec-trim-start-time></output></label>
            <label><span ${text('trimEnd')}></span><input data-rec-trim-end type="range" min="0" max="0" step="0.001" disabled><output data-rec-trim-end-time></output></label>
            <button type="button" data-rec-cut ${text('cutSelection')}></button>
          </div>
          <div class="screen-recording-review-marks" data-rec-cuts hidden></div>
          <details data-rec-extras>
            <summary ${text('extraEdits')}></summary>
            <label class="rec-export-rate" data-rec-export-rate-field hidden><span ${text('zoomFrameRate')}></span>
              <select data-rec-export-rate>
                <option value="0" ${text('zoomFrameAuto')}></option>
                <option value="60">60 FPS</option><option value="90">90 FPS</option>
                <option value="120">120 FPS</option><option value="144">144 FPS</option>
                <option value="165">165 FPS</option><option value="180">180 FPS</option>
                <option value="240">240 FPS</option>
              </select>
            </label>
            <button type="button" data-rec-subtitles ${text('subtitles')}></button>
            <div class="screen-recording-review-marks" data-rec-review-marks hidden></div>
            <div class="screen-recording-actions" data-rec-chapter-actions hidden>
              <button type="button" data-rec-chapter-save ${text('saveChapterTitles')}></button>
              <button type="button" data-rec-chapter-export ${text('exportChapters')}></button>
            </div>
            <div class="screen-recording-target">
              <div class="screen-recording-actions">
                <label><span ${text('targetSizeMb')}></span><input type="number" min="1" max="100000" step="1" value="100" data-rec-target-mb></label>
                <button type="button" data-rec-estimate-target ${text('estimateTargetSize')}></button>
                <button type="button" data-rec-export-target ${text('exportTargetSize')}></button>
              </div>
              <p class="screen-recording-meta" data-rec-target-result role="status" hidden></p>
            </div>
          </details>
        </div>
        <footer>
          <p class="screen-recording-meta" data-rec-review-message role="status" hidden></p>
          <button type="button" class="screen-recording-primary" data-rec-trim ${text('studioExport')}></button>
        </footer>
      </div>
      <dialog class="rec-discard" data-rec-discard aria-labelledby="recDiscardText">
        <p id="recDiscardText" ${text('discardEdits')}></p>
        <form method="dialog" class="screen-recording-actions">
          <button type="submit" value="stay" autofocus ${text('studioStay')}></button>
          <button type="submit" value="leave" ${text('studioLeave')}></button>
        </form>
      </dialog>
    </section>
  </main>
</div>`;
