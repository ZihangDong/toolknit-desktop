const formats = {
  mp4: ['h264', 'hevc', 'av1'],
  mov: ['h264', 'hevc'],
  mkv: ['h264', 'hevc', 'av1', 'vp9'],
  webm: ['vp9', 'av1']
};

const names = { h264: 'H.264', hevc: 'H.265 / HEVC', av1: 'AV1', vp9: 'VP9' };

export function bindVideoOutput(container, codec, update) {
  function fillCodecs() {
    const value = codec.value;
    const options = formats[container.value];
    codec.replaceChildren(...options.map(key => {
      const option = codec.ownerDocument.createElement('option');
      option.value = key;
      option.textContent = names[key];
      return option;
    }));
    if (options.includes(value)) codec.value = value;
  }
  fillCodecs();
  const onContainer = () => { fillCodecs(); update(); };
  container.addEventListener('change', onContainer);
  codec.addEventListener('change', update);
  return () => {
    container.removeEventListener('change', onContainer);
    codec.removeEventListener('change', update);
  };
}

export function videoOutput(container, codec) {
  return { container: container.value, codec: codec.value };
}

export function videoOutputLabel(output, withAudio, silent) {
  return [output.container.toUpperCase(), names[output.codec],
    withAudio ? (output.container === 'webm' ? 'Opus' : 'AAC') : silent].join(' · ');
}

export function videoExtension(path) {
  const extension = String(path ?? '').split('.').at(-1).toLowerCase();
  return Object.hasOwn(formats, extension) && String(path).includes('.') ? extension : null;
}

export function videoStem(path) {
  const file = String(path).split(/[\\/]/).at(-1);
  return videoExtension(file) ? file.slice(0, file.lastIndexOf('.')) : file;
}

export function videoSaveFilters(extension) {
  return [{ name: extension.toUpperCase(), extensions: [extension] }];
}
