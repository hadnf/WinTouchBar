
const ProfileBase = ({ children, className = '', style = {} }) => {
  const baseStyle = {
    width: '100%', 
    height: '100%', 
    backgroundColor: '#000000ff',
    borderRadius: '15px',
    fontFamily: 'Arial, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Meiryo", sans-serif',
    color: '#ffffff',
    display: 'grid',
    gridTemplateColumns: 'repeat(32, 1fr)',
    alignItems: 'stretch',
    boxSizing: 'border-box',
    padding: '10px',
    gap: '10px',
    position: 'relative',
  };

  return (
    <div className={className} style={{ ...baseStyle, ...style }}>
      {children}
    </div>
  );
};

export default ProfileBase;
