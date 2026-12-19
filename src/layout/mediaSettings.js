export const normalizeMediaSettings = (settings) => ({
  spinningArtwork: settings?.spinningArtwork !== false,
  showProgress: settings?.showProgress !== false,
});
