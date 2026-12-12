export {
  buildMatrixProfiles,
  geolocationSchema,
  matrixConfigSchema,
  NETWORK_PRESETS,
  type GeolocationCoordinate,
  type MatrixConfig,
  type MatrixProfile,
  type NetworkCondition,
  type NetworkPresetName,
} from "./presets";
export {
  applyNetworkProfile,
  tagResultWithMatrixProfile,
  toPlaywrightContextOptions,
  type MatrixContextTarget,
  type NetworkApplicationResult,
  type TaggedMatrixResult,
} from "./apply";
