import { backoffMs, channelQty } from './sync-rules';

describe('sync rules', () => {
  it.each([
    [10, 3, 7],
    [2, 5, 0],
    [4.9, 0, 4],
  ])('of stock %p with buffer %p a marketplace gets %p', (stock, buffer, qty) => {
    expect(channelQty(stock, buffer)).toBe(qty);
  });

  it.each([
    [1, 30],
    [2, 60],
    [3, 120],
    [8, 3600],
    [10, 3600],
  ])('waits after try %p for %p seconds, and at most 20% less or more', (attempt, seconds) => {
    expect(backoffMs(attempt)).toBe(seconds * 1000);
    expect(backoffMs(attempt, -1)).toBe(seconds * 800);
    expect(backoffMs(attempt, 1)).toBe(seconds * 1200);
  });
});
