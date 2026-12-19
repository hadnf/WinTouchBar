const DEFAULT_INSET = 10;
const DEFAULT_GAP = 10;

export const calculateExpansionGeometry = (
  anchorBounds,
  { preferredWidthRatio = 0.5, inset = DEFAULT_INSET, gap = DEFAULT_GAP } = {},
) => {
  const overlayWidth = Math.max(0, window.innerWidth - inset * 2);
  const anchorLeft = anchorBounds.left - inset;
  const anchorRight = anchorBounds.right - inset;
  const availableLeft = Math.max(0, anchorLeft);
  const availableRight = Math.max(0, overlayWidth - anchorRight);
  const direction = availableRight >= availableLeft ? 'right' : 'left';
  const available = direction === 'right' ? availableRight : availableLeft;
  const panelWidth = Math.max(0, Math.min(overlayWidth * preferredWidthRatio, available - gap));
  const panelLeft = direction === 'right'
    ? anchorRight + gap
    : anchorLeft - gap - panelWidth;

  return {
    direction,
    anchorLeft,
    anchorWidth: anchorBounds.width,
    panelLeft: Math.max(0, panelLeft),
    panelWidth,
  };
};
