import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PageTabs } from './PageTabs';

afterEach(cleanup);

const tabs = ['One', 'Two', 'Three'].map(label => ({ id: label, label }));
const row = (value: string, onChange = vi.fn()) => (
  <PageTabs tabs={tabs} value={value} onChange={onChange} label="Page" />
);
const tab = (name: string) => screen.getByRole('tab', { name });
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

it('moves the focus when the other tab is there, however long its code takes', () => {
  const onChange = vi.fn();
  const { rerender } = render(row('One', onChange));
  tab('One').focus();
  press('ArrowRight');
  expect(onChange).toHaveBeenLastCalledWith('Two');
  expect(document.activeElement).toBe(tab('One')); // still loading, or the page said no
  rerender(row('Two', onChange));
  expect(document.activeElement).toBe(tab('Two'));

  tab('Two').blur(); // the person went on
  rerender(row('Three', onChange));
  expect(document.activeElement).toBe(document.body);
});

it('can be reached with the keyboard when the open tab is not in the row', () => {
  const onChange = vi.fn();
  render(row('Gone', onChange));
  expect(screen.getAllByRole('tab').map(t => t.tabIndex)).toEqual([0, -1, -1]);
  tab('One').focus();
  press('ArrowLeft');
  expect(onChange).toHaveBeenLastCalledWith('Three');
  press('ArrowRight');
  expect(onChange).toHaveBeenLastCalledWith('Two');
});
