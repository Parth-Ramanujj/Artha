import type { KeyboardEvent } from 'react';

/** Makes a clickable row that is not a <button> work with the keyboard and screen readers too. */
export function pressable(onPress: () => void) {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: onPress,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault(); // Space would scroll the list
      onPress();
    },
  };
}
