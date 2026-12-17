import manifest from '../../package.json' with { type: 'json' };

export const APP_VERSION = manifest.version;
export const CURRENT_SERIES = APP_VERSION.split('.').slice(0, 2).join('.');

export function releaseLabelKey(series) {
  if (series === CURRENT_SERIES) return 'newFeatureCurrentRelease';
  const [major, minor] = series.split('.').map(Number);
  const [currentMajor, currentMinor] = CURRENT_SERIES.split('.').map(Number);
  return major > currentMajor || (major === currentMajor && minor > currentMinor)
    ? 'newFeaturePlannedRelease' : 'newFeaturePreviousRelease';
}

export function seriesHeading(version, translate) {
  return `V${version} ${translate(`home.${releaseLabelKey(version)}`)}`;
}
