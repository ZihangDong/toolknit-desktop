import { toolTopbarMarkup } from '../../shared/tool-page-shell.js';

const text = key => `data-i18n="home.screenRecording.${key}"`;

export default `<div id="screenRecordingOverlay" class="pdf-merge-overlay pdf-merge-v2 tool-page-v2-light screen-recording" data-tool-page-chrome data-ui role="dialog" aria-modal="true" aria-hidden="true" aria-labelledby="screenRecordingTitle" inert>
  ${toolTopbarMarkup({ tag: '' })}
  <main class="screen-recording-workbench">
    <h1 id="screenRecordingTitle" data-i18n="home.toolNames.screenRecording"></h1>
    <div class="screen-recording-layout">
      <section class="screen-recording-controls">
        <div class="screen-recording-field">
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
          <p class="screen-recording-meta" data-rec-mask-hint hidden ${text('maskHint')}></p>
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
        <fieldset class="screen-recording-field screen-recording-audio" data-rec-audio>
          <legend ${text('audio')}></legend>
          <label><input type="checkbox" data-rec-system-sound aria-describedby="screenRecordingSystemSoundHint"><span ${text('systemSound')}></span></label>
          <label data-rec-application-field hidden><input type="checkbox" data-rec-application-audio><span ${text('applicationAudio')}></span></label>
          <meter data-rec-system-level min="0" max="1" hidden></meter>
          <p id="screenRecordingSystemSoundHint" class="screen-recording-meta" ${text('systemSoundHint')}></p>
          <label><input type="checkbox" data-rec-microphone><span ${text('microphone')}></span></label>
          <label class="screen-recording-device" data-rec-microphone-field hidden><span ${text('microphoneDevice')}></span>
            <select data-rec-microphone-device></select>
          </label>
          <meter data-rec-microphone-level min="0" max="1" hidden></meter>
          <p class="screen-recording-meta" data-rec-audio-warning role="status" hidden></p>
          <label data-rec-tracks-field hidden><input type="checkbox" data-rec-tracks><span ${text('separateTracks')}></span></label>
        </fieldset>
        <fieldset class="screen-recording-field screen-recording-options" data-rec-options>
          <legend ${text('recordingOptions')}></legend>
          <label><span ${text('outputContainer')}></span><select data-rec-container>
            <option value="mp4">MP4</option><option value="mov">MOV</option><option value="mkv">MKV</option><option value="webm">WebM</option>
          </select></label>
          <label><span ${text('outputCodec')}></span><select data-rec-codec></select></label>
          <p class="screen-recording-meta screen-recording-recovery-option" data-rec-postprocess hidden ${text('outputPostprocess')}></p>
          <label><span ${text('quality')}></span><select data-rec-quality>
            <option value="compact" ${text('qualityCompact')}></option>
            <option value="standard" selected ${text('qualityStandard')}></option>
            <option value="high" ${text('qualityHigh')}></option>
          </select></label>
          <label><span ${text('cursor')}></span><select data-rec-cursor>
            <option value="show" ${text('cursorShow')}></option>
            <option value="hide" ${text('cursorHide')}></option>
            <option value="highlight" ${text('cursorHighlight')}></option>
          </select></label>
          <div class="screen-recording-size">
            <p data-rec-size-estimate></p>
            <p class="screen-recording-meta" data-rec-working-size hidden></p>
            <p class="screen-recording-meta" ${text('sizeEstimateNote')}></p>
          </div>
          <label><span ${text('countdown')}></span><select data-rec-countdown>
            <option value="3" ${text('countdownThree')}></option>
            <option value="0" ${text('countdownOff')}></option>
          </select></label>
          <label class="screen-recording-recovery-option"><input type="checkbox" data-rec-include-toolbar checked><span ${text('includeToolbar')}></span></label>
          <label><span ${text('stopAfterMinutes')}></span><input type="number" min="1" max="1440" step="1" data-rec-stop-minutes placeholder="—" aria-describedby="screenRecordingLimitsHint"></label>
          <label><span ${text('splitSizeMb')}></span><input type="number" min="1" max="100000" step="1" data-rec-split-mb placeholder="—" aria-describedby="screenRecordingLimitsHint"></label>
          <p id="screenRecordingLimitsHint" class="screen-recording-meta screen-recording-recovery-option" ${text('limitsHint')}></p>
          <label class="screen-recording-recovery-option"><input type="checkbox" data-rec-recovery><span ${text('recoverable')}></span></label>
          <label class="screen-recording-recovery-option"><input type="checkbox" data-rec-camera><span ${text('cameraPip')}></span></label>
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
          <p class="screen-recording-meta" data-rec-annotation-hint role="status" hidden></p>
          <section class="screen-recording-camera-control" data-rec-camera-control hidden>
            <label><span ${text('cameraSize')}></span><input type="range" min="10" max="50" step="1" data-rec-camera-size></label>
            <div class="screen-recording-camera-stage" data-rec-camera-stage>
              <button type="button" data-rec-camera-position ${text('cameraPosition')}></button>
            </div>
          </section>
          <p class="screen-recording-meta" data-rec-tray-hint ${text('trayHint')} hidden></p>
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
          <section class="screen-recording-markers" aria-labelledby="screenRecordingMarkersTitle">
            <header class="screen-recording-history-header">
              <h3 id="screenRecordingMarkersTitle" ${text('timelineMarkers')}></h3>
              <button type="button" data-rec-mark ${text('mark')} disabled></button>
            </header>
            <p class="screen-recording-meta" data-rec-marker-count role="status"></p>
            <ol data-rec-marker-list aria-labelledby="screenRecordingMarkersTitle" tabindex="0" hidden></ol>
          </section>
        </section>
        <section class="screen-recording-profile-panel">
          <fieldset class="screen-recording-profile" data-rec-profiles>
            <legend ${text('profiles')}></legend>
            <p class="screen-recording-meta" ${text('profileExplanation')}></p>
            <label><span ${text('activeProfile')}></span><select data-rec-profile-list></select></label>
            <div class="screen-recording-actions">
              <button type="button" data-rec-profile-start ${text('startProfile')}></button>
              <button type="button" data-rec-profile-remove ${text('removeProfile')}></button>
            </div>
            <label><span ${text('profileName')}></span><input type="text" maxlength="72" data-rec-profile-name></label>
            <button type="button" data-rec-profile-save ${text('saveProfile')}></button>
            <p class="screen-recording-meta" ${text('profileShortcut')}></p>
          </fieldset>
        </section>
      </div>
    </div>
    <section class="screen-recording-review" data-rec-review-panel aria-labelledby="screenRecordingReviewTitle" hidden>
      <header class="screen-recording-history-header">
        <h2 id="screenRecordingReviewTitle" ${text('review')}></h2>
        <button type="button" data-rec-review-close ${text('closeReview')}></button>
      </header>
      <div class="screen-recording-actions" data-rec-review-notice hidden>
        <span role="status" ${text('newRecordingSaved')}></span>
        <button type="button" data-rec-review-latest ${text('switchRecording')}></button>
      </div>
      <video data-rec-video controls preload="metadata"></video>
      <div class="screen-recording-actions" data-rec-external-preview hidden>
        <button type="button" data-rec-open-player ${text('openSystemPlayer')}></button>
      </div>
      <div class="screen-recording-review-marks" data-rec-review-marks hidden></div>
      <div class="screen-recording-actions" data-rec-chapter-actions hidden>
        <button type="button" data-rec-chapter-save ${text('saveChapterTitles')}></button>
        <button type="button" data-rec-chapter-export ${text('exportChapters')}></button>
      </div>
      <div class="screen-recording-actions screen-recording-trim-controls">
        <label><span ${text('trimStart')}></span><input data-rec-trim-start type="range" min="0" max="0" step="0.001" disabled><output data-rec-trim-start-time></output></label>
        <label><span ${text('trimEnd')}></span><input data-rec-trim-end type="range" min="0" max="0" step="0.001" disabled><output data-rec-trim-end-time></output></label>
        <button type="button" data-rec-trim ${text('trim')}></button>
        <button type="button" data-rec-cut ${text('cutSelection')}></button>
        <button type="button" data-rec-subtitles ${text('subtitles')}></button>
      </div>
      <div class="screen-recording-review-marks" data-rec-cuts hidden></div>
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
    <section class="screen-recording-history" aria-labelledby="screenRecordingHistoryTitle" data-rec-history hidden>
      <header class="screen-recording-history-header">
        <h2 id="screenRecordingHistoryTitle" ${text('history')}></h2>
        <button type="button" data-history-refresh ${text('refresh')}></button>
      </header>
      <p data-history-message class="screen-recording-meta" role="status" hidden></p>
      <ul data-history-list></ul>
    </section>
  </main>
</div>`;
