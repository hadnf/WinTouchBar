function render() {
  const { count } = touchBar.state;
  const label = touchBar.settings.label || 'Count';
  touchBar.setDisplay({
    icon: touchBar.layout.span === 1 ? '' : '＋',
    title: touchBar.layout.span === 1 ? String(count) : `${label} ${count}`,
  });
}

touchBar.on('visible', () => {
  touchBar.state.count = 0;
  render();
});
touchBar.on('tap', () => {
  touchBar.state.count += Number(touchBar.settings.increment) || 1;
  render();
});
touchBar.on('longPress', () => {
  touchBar.state.count = 0;
  render();
});
touchBar.on('layoutChanged', render);
touchBar.on('settingsChanged', render);
touchBar.on('gameModeChanged', ({ active }) => touchBar.log(`Game mode: ${active}`));
