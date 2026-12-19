import { layoutMarkup } from './layout.js';
import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

const text = key => `data-i18n="home.screenRecording.${key}"`;

export default `<div id="screenRecordingOverlay" class="pdf-merge-overlay pdf-merge-v2 tool-page-v2-light screen-recording" data-tool-page-chrome data-ui role="dialog" aria-modal="true" aria-hidden="true" aria-labelledby="screenRecordingTitle" inert>
  ${toolTopbarMarkup({ tag: '' })}
  <main class="screen-recording-workbench">
    <header class="rec-heading">
      <h1 id="screenRecordingTitle" data-i18n="home.toolNames.screenRecording"></h1>
      ${layoutMarkup(text)}
    </header>
    <div class="screen-recording-layout">
      <section class="screen-recording-controls">
        <div class="screen-recording-field" data-rec-part="source">
          <label for="screenRecordingSource" ${text('source')}></label>
          <div class="screen-recording-row">
            <select id="screenRecordingSource" data-rec-source aria-describedby="screenRecordingSourceError"></select>
            <button type="button" data-rec-refresh ${text('refresh')}></button>
          </div>
          <p id="screenRecordingSourceError" data-rec-source-error role="status" hidden></p>
          <div class="screen-recording-row screen-recording-region" data-rec-region hidden>
            <output data-rec-region-size aria-live="polite"></output>
            <button type="button" data-rec-pick-region ${text('pickRegion')}></button>
          </div>
          <button type="button" class="screen-recording-preview-button" data-rec-preview-source ${text('previewSource')}></button>
          <div data-rec-source-image hidden></div>
          <div class="screen-recording-actions" data-rec-mask-actions hidden>
            <button type="button" data-rec-mask-draw aria-pressed="false" ${text('maskDraw')}></button>
            <button type="button" data-rec-mask-undo ${text('maskUndo')}></button>
          </div>
          <p class="screen-recording-meta" data-rec-mask-hint data-rec-part="hints" hidden ${text('maskHint')}></p>
        </div>
        <div class="screen-recording-field">
          <span id="screenRecordingOutputLabel" ${text('output')}></span>
          <div class="screen-recording-row">
            <output aria-labelledby="screenRecordingOutputLabel" data-rec-output></output>
            <button type="button" data-rec-choose ${text('choose')}></button>
          </div>
          <p class="screen-recording-meta" data-rec-format></p>
          <p class="screen-recording-meta" data-rec-disk role="status" hidden></p>
        </div>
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
        <fieldset class="screen-recording-field screen-recording-options" data-rec-options>
          <legend ${text('recordingOptions')}></legend>
          <label data-rec-part="format"><span ${text('outputContainer')}></span><select data-rec-container>
            <option value="mp4">MP4</option><option value="mov">MOV</option><option value="mkv">MKV</option><option value="webm">WebM</option>
          </select></label>
          <label data-rec-part="format"><span ${text('outputCodec')}></span><select data-rec-codec></select></label>
          <p class="screen-recording-meta screen-recording-recovery-option" data-rec-postprocess hidden ${text('outputPostprocess')} data-rec-part="format hints"></p>
          <label data-rec-part="quality"><span ${text('quality')}></span><select data-rec-quality>
            <option value="compact" ${text('qualityCompact')}></option>
            <option value="standard" selected ${text('qualityStandard')}></option>
            <option value="high" ${text('qualityHigh')}></option>
          </select></label>
          <label data-rec-part="quality"><span ${text('frameRate')}></span><select data-rec-frame-rate aria-describedby="recRateInfo"><option value="30">30 FPS</option></select></label>
          <p class="screen-recording-meta screen-recording-recovery-option" data-rec-part="quality" id="recRateInfo"><span data-rec-rate-info></span> <span data-rec-part="hints" data-rec-rate-hint ${text('rateHint')}></span></p>
          <label class="rec-switch-field" data-rec-part="cursor"><span ${text('showCursor')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-show-cursor checked><span aria-hidden="true"></span></span></label>
          <label data-rec-part="cursor"><span ${text('cursorStyle')}></span><select data-rec-cursor>
            <option value="show" ${text('cursorNormal')}></option>
            <option value="highlight" ${text('cursorHighlight')}></option>
            <option value="ring" ${text('cursorRing')}></option>
          </select></label>
          <div class="screen-recording-size" data-rec-part="estimate">
            <p data-rec-size-estimate></p>
            <p class="screen-recording-meta" data-rec-working-size hidden></p>
            <p class="screen-recording-meta" ${text('sizeEstimateNote')} data-rec-part="hints"></p>
          </div>
          <label data-rec-part="countdown"><span ${text('countdown')}></span><select data-rec-countdown>
            <option value="3" ${text('countdownThree')}></option>
            <option value="0" ${text('countdownOff')}></option>
          </select></label>
          <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="mainWindow"><span ${text('hideMainOnStart')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-hide-main checked aria-describedby="recMainWindowHint"><span aria-hidden="true"></span></span></label>
          <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="mainWindow"><span ${text('minimizeMainOnStart')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-minimize-main checked aria-describedby="recMainWindowHint"><span aria-hidden="true"></span></span></label>
          <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="mainWindow"><span ${text('showMainOnFinish')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-show-main checked aria-describedby="recMainWindowHint"><span aria-hidden="true"></span></span></label>
          <p class="screen-recording-meta screen-recording-recovery-option" id="recMainWindowHint" data-rec-main-hint data-rec-part="mainWindow" hidden></p>
          <label class="screen-recording-recovery-option rec-switch-field" data-rec-part="toolbar"><span ${text('includeToolbar')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-include-toolbar checked><span aria-hidden="true"></span></span></label>
          <p class="screen-recording-meta screen-recording-recovery-option" ${text('cursorTrackHint')} data-rec-part="cursor hints"></p>
          <label data-rec-part="limits"><span ${text('stopAfterMinutes')}></span><input type="number" min="1" max="1440" step="1" data-rec-stop-minutes placeholder="—" aria-describedby="screenRecordingLimitsHint"></label>
          <label data-rec-part="limits"><span ${text('splitSizeMb')}></span><input type="number" min="1" max="100000" step="1" data-rec-split-mb placeholder="—" aria-describedby="screenRecordingLimitsHint"></label>
          <p id="screenRecordingLimitsHint" class="screen-recording-meta screen-recording-recovery-option" ${text('limitsHint')} data-rec-part="limits hints"></p>
          <label class="rec-switch-field screen-recording-recovery-option" data-rec-part="recovery"><span ${text('recoverable')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-recovery><span aria-hidden="true"></span></span></label>
          <label class="rec-switch-field screen-recording-recovery-option" data-rec-part="camera"><span ${text('cameraPip')}></span><span class="rec-toggle"><input type="checkbox" role="switch" data-rec-camera><span aria-hidden="true"></span></span></label>
        </fieldset>
      </section>
      <div class="screen-recording-sidebar">
        <section class="screen-recording-session" aria-labelledby="screenRecordingSessionTitle">
          <header class="screen-recording-history-header screen-recording-session-header">
            <h2 id="screenRecordingSessionTitle" ${text('session')}></h2>
            <button type="button" data-open-recording-shortcuts data-i18n="settings.shortcuts.title"></button>
          </header>
          <div class="screen-recording-indicator"><span data-rec-indicator></span><span data-rec-phase role="status"></span></div>
          <time class="screen-recording-clock" data-rec-clock></time>
          <div class="screen-recording-actions">
            <button type="button" class="screen-recording-primary" data-rec-start ${text('start')}></button>
            <button type="button" data-rec-preflight data-i18n="captureDiagnostics.preflight"></button>
            <button type="button" data-rec-pause-toggle hidden></button>
            <button type="button" class="screen-recording-primary" data-rec-stop ${text('stop')}></button>
            <button type="button" data-rec-play ${text('play')} hidden></button>
            <button type="button" data-rec-review ${text('review')} hidden></button>
            <button type="button" data-rec-annotate hidden></button>
            <button type="button" data-rec-show-toolbar ${text('showToolbar')} hidden></button>
            <button type="button" data-rec-camera-toggle hidden></button>
            <button type="button" data-rec-reveal ${text('reveal')} hidden></button>
          </div>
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
            <button type="button" data-rec-diagnosis data-i18n="captureDiagnostics.open" hidden></button>
            <button type="button" data-rec-fix-microphone ${text('chooseMicrophone')} hidden></button>
            <button type="button" data-rec-disable-microphone ${text('retryWithoutMicrophone')} hidden></button>
            <button type="button" data-rec-fix-output ${text('chooseAnotherOutput')} hidden></button>
            <button type="button" data-rec-retry-save ${text('saveRecordingAs')} hidden></button>
          </div>
          <p class="screen-recording-path" data-rec-saved-path hidden></p>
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
        <div class="rec-audio-slot" data-rec-audio-slot></div>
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
      </div>
    </div>
    <section class="screen-recording-review" data-rec-review-panel aria-labelledby="screenRecordingReviewTitle" hidden>
      <header class="screen-recording-history-header">
        <h2 id="screenRecordingReviewTitle" ${text('review')}></h2>
        <div class="screen-recording-actions">
          <button type="button" data-rec-fullscreen disabled>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"/></svg>
            <span ${text('fullscreen')}></span>
          </button>
          <button type="button" data-rec-review-close ${text('closeReview')}></button>
        </div>
      </header>
      <div class="screen-recording-actions" data-rec-review-notice hidden>
        <span role="status" ${text('newRecordingSaved')}></span>
        <button type="button" data-rec-review-latest ${text('switchRecording')}></button>
      </div>
      <div class="rec-preview" data-rec-player tabindex="-1">
        <div class="rec-viewport" data-rec-viewport>
          <video data-rec-video playsinline preload="metadata"></video>
        </div>
        <div class="rec-viewer-controls" data-rec-viewer-controls hidden>
          <button type="button" data-rec-viewer-play></button>
          <input type="range" data-rec-viewer-seek min="0" step="1" value="0">
          <output data-rec-viewer-time aria-live="off"></output>
          <button type="button" data-rec-viewer-mute></button>
          <button type="button" data-rec-exit-fullscreen ${text('exitFullscreen')}></button>
        </div>
      </div>
      <section class="rec-editor" data-rec-editor hidden>
        <div class="rec-transport screen-recording-actions">
          <button type="button" data-rec-toggle-play></button>
          <output data-rec-time></output>
          <button type="button" data-rec-mute></button>
          <button type="button" data-rec-split ${text('splitZoom')}></button>
          <button type="button" data-rec-merge ${text('mergeZoom')}></button>
        </div>
        <div class="rec-tracks">
          <div class="rec-labels"><span ${text('sourceTrack')}></span><span ${text('zoomTrack')}></span></div>
          <div class="rec-timeline" data-rec-timeline>
            <div class="rec-film">
              <canvas data-rec-frames width="1200" height="72" aria-hidden="true"></canvas>
              <div data-rec-cut-shading></div>
              <input data-rec-seek type="range" min="0" max="0" step="1" value="0">
            </div>
            <div class="rec-segments" data-rec-segments></div>
            <span class="rec-head" aria-hidden="true"></span>
          </div>
        </div>
        <div class="rec-zoom-row screen-recording-actions">
          <select data-rec-segment></select>
          <label><span ${text('zoomFactor')}></span>
            <input type="range" min="1" max="6" step="0.1" value="1" data-rec-zoom>
          </label>
          <label class="rec-factor"><input type="number" min="1" max="6" step="0.1" value="1" data-rec-factor>×</label>
          <button type="button" data-rec-reset-zoom ${text('resetZoom')}></button>
        </div>
        <label class="rec-export-rate" data-rec-export-rate-field hidden><span ${text('zoomFrameRate')}></span>
          <select data-rec-export-rate>
            <option value="0" ${text('zoomFrameAuto')}></option>
            <option value="60">60 FPS</option><option value="90">90 FPS</option>
            <option value="120">120 FPS</option><option value="144">144 FPS</option>
            <option value="165">165 FPS</option><option value="180">180 FPS</option>
            <option value="240">240 FPS</option>
          </select>
        </label>
        <p class="screen-recording-meta" data-rec-zoom-hint></p>
      </section>
      <div class="screen-recording-actions" data-rec-external-preview hidden>
        <button type="button" data-rec-open-player ${text('openSystemPlayer')}></button>
      </div>
      <div class="screen-recording-actions screen-recording-trim-controls">
        <label><span ${text('trimStart')}></span><input data-rec-trim-start type="range" min="0" max="0" step="0.001" disabled><output data-rec-trim-start-time></output></label>
        <label><span ${text('trimEnd')}></span><input data-rec-trim-end type="range" min="0" max="0" step="0.001" disabled><output data-rec-trim-end-time></output></label>
        <button type="button" data-rec-trim ${text('trim')}></button>
        <button type="button" data-rec-cut ${text('cutSelection')}></button>
        <button type="button" data-rec-subtitles ${text('subtitles')}></button>
      </div>
      <div class="screen-recording-review-marks" data-rec-cuts hidden></div>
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
      <p class="screen-recording-meta" data-rec-review-message role="status" hidden></p>
    </section>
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
    <section class="screen-recording-history" aria-labelledby="screenRecordingHistoryTitle" data-rec-history hidden data-rec-part="history">
      <header class="screen-recording-history-header">
        <h2 id="screenRecordingHistoryTitle" ${text('history')}></h2>
        <button type="button" data-history-refresh ${text('refresh')}></button>
      </header>
      <p data-history-message class="screen-recording-meta" role="status" hidden></p>
      <ul data-history-list></ul>
    </section>
  </main>
</div>`;
