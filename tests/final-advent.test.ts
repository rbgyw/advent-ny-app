import { describe, expect, it } from 'vitest';
import { hasCompletedMandatoryCalendarDays, mandatoryCalendarDays } from '../src/utils/calendar';
import { shuffledCollection } from '../src/utils/collection';

describe('mandatory completion banner', () => {
  const owner = 'first-account';
  function state() {
    return { currentUserId: owner, loading: false, loadedAt: 1, error: null as string | null,
      tasks: mandatoryCalendarDays.map(position => ({ position, task_id: position + 100, user_id: owner, status: 'completed' as 'completed' | 'in_progress' | 'not_started' })) };
  }
  it('counts completed positions, not task IDs, including the 6/7 to 7/7 transition', () => {
    const value = state();
    value.tasks[1]!.status = 'in_progress';
    expect(hasCompletedMandatoryCalendarDays(value, owner)).toBe(false);
    value.tasks[1]!.status = 'completed';
    expect(hasCompletedMandatoryCalendarDays(value, owner)).toBe(true);
    expect(hasCompletedMandatoryCalendarDays({...value, tasks: value.tasks.slice(1)}, owner)).toBe(false);
  });
  it('never shows during loading, failed load, logout or account change', () => {
    const value = state();
    expect(hasCompletedMandatoryCalendarDays({...value, loading: true}, owner)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays({...value, loadedAt: 0}, owner)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays({...value, error: 'failed'}, owner)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays(value, undefined)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays(value, 'second-account')).toBe(false);
    expect(hasCompletedMandatoryCalendarDays({...value, currentUserId: 'second-account'}, 'second-account')).toBe(false);
    expect(hasCompletedMandatoryCalendarDays(state(), owner)).toBe(true);
  });
});
it('shuffles without changing the source or losing items', () => {
  const original = [1, 2, 3, 4];
  expect(shuffledCollection(original, () => 0)).toEqual([2, 3, 4, 1]);
  expect(original).toEqual([1, 2, 3, 4]);
  expect(shuffledCollection(original, () => 0.99)).toEqual(original);
});
