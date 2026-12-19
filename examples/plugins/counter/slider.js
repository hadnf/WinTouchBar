touchBar.on('visible', () => touchBar.setDisplay({ title: 'Level' }));
touchBar.on('change', ({ value }) => touchBar.setDisplay({ title: `${value}%` }));
touchBar.on('commit', ({ value }) => {
  touchBar.state.level = value;
  touchBar.setDisplay({ title: `${value}%` });
});
touchBar.on('cancel', () => touchBar.setDisplay({ title: `${touchBar.state.level ?? 0}%` }));
