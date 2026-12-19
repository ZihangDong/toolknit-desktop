// Video bitrate targets mirror Quality::video in the screen recording backend.
const captureMbps = { compact: 3, standard: 8, high: 16 };
// MB/min extrapolated from the same small-text and scrolling desktop sample
// at each quality tier, using the recording export encoder settings.
const desktopSample = {
  hevc: { compact: 26, standard: 8, high: 41 },
  av1: { compact: 21, standard: 3, high: 26 },
  vp9: { compact: 37, standard: 8, high: 67 }
};

export function recordingSizeEstimate({ codec, quality, audio, separateTracks, frameRate = 30 }) {
  const scale = Math.max(1, Math.sqrt(frameRate / 30));
  const captureVideo = captureMbps[quality] * 7.5 * scale;
  const mixedAudio = audio ? 0.192 * 7.5 : 0;
  // Two uncompressed 48 kHz stereo PCM stems are kept until saving finishes.
  const rawStems = separateTracks ? 2 * 48_000 * 2 * 2 * 60 / 1_000_000 : 0;
  return {
    output: (desktopSample[codec]?.[quality] ? desktopSample[codec][quality] * scale : captureVideo) + mixedAudio * (separateTracks ? 3 : 1),
    working: captureVideo + mixedAudio + rawStems,
    sampleBased: Object.hasOwn(desktopSample, codec)
  };
}
