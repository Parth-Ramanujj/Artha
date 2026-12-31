import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LoadError } from './LoadError';

describe('LoadError', () => {
  afterEach(cleanup);

  it('announces the failure as an alert and retries on click', () => {
    const onRetry = vi.fn();
    render(<LoadError message="Could not load contacts" onRetry={onRetry} />);
    expect(screen.getByRole('alert').textContent).toContain('Could not load contacts');
    fireEvent.click(screen.getByRole('button'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
