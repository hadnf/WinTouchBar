import { useState } from 'react';

const Button = ({
  onClick,
  children,
  icon,
  gridColumn = 'span 1',
  style = {},
  ...props
}) => {
  const [isPressed, setIsPressed] = useState(false);

  const defaultStyle = {
    backgroundColor: isPressed ? '#555' : '#333',
    color: '#ffffff',
    border: 'none',
    borderRadius: '8px',
    fontFamily: 'inherit',
    cursor: 'pointer',
    width: '100%',
    height: '100%',
    fontSize: '1em',
    transition: 'background-color 0.05s ease',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 0,
  };

  const combinedStyle = {
    ...defaultStyle,
    ...style,
    gridColumn: gridColumn,
  };

  const iconStyle = {
    width: '40%',
    height: '40%',
    objectFit: 'contain',
  };

  return (
    <button 
      style={combinedStyle} 
      onClick={onClick}
      onMouseDown={() => setIsPressed(true)}
      onMouseUp={() => setIsPressed(false)}
      onMouseLeave={() => setIsPressed(false)}
      {...props}
    >
      {icon ? <img src={icon} alt="" style={iconStyle} /> : children}
    </button>
  );
};

export default Button;