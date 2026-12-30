import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SearchBox } from './kit';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('keeps what is typed while the search is on its way, and follows a link or the back button', () => {
  const onSearch = vi.fn();
  const box = (value: string) => <SearchBox value={value} onSearch={onSearch} label="Search" />;
  const { rerender } = render(box(''));
  const field = screen.getByRole<HTMLInputElement>('searchbox');
  const type = (value: string) => fireEvent.change(field, { target: { value } });

  type('ab');
  vi.advanceTimersByTime(300);
  expect(onSearch).toHaveBeenLastCalledWith('ab');
  type('abc'); // before the address has the first two letters
  rerender(box('ab'));
  expect(field.value).toBe('abc');
  vi.advanceTimersByTime(300);
  expect(onSearch).toHaveBeenLastCalledWith('abc');
  rerender(box('abc'));

  rerender(box('ab')); // the back button
  expect(field.value).toBe('ab');
  rerender(box('')); // "Show all"
  expect(field.value).toBe('');
  rerender(box('ab')); // a link with the same text again
  expect(field.value).toBe('ab');

  type('');
  vi.advanceTimersByTime(300);
  expect(onSearch).toHaveBeenLastCalledWith('');
  rerender(box(''));
  expect(field.value).toBe('');
});
