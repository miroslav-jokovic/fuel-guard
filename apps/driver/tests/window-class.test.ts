import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { columnMaxWidth, showsTwoPanes, windowClass } from '@/lib/windowClass';

/**
 * S4.1 (D-DA11): the layout follows the WINDOW, by Android's own size classes. The widths below are the
 * fleet tablet's, measured by adb on 2026-11-27 (Galaxy Tab A9: 601 dp portrait, 1007 dp landscape),
 * and a phone's.
 */
describe('windowClass — Android size classes, by window width', () => {
  it('puts a phone at compact, the Tab A9 at medium in portrait and expanded in landscape', () => {
    expect(windowClass(393)).toBe('compact');
    expect(windowClass(601)).toBe('medium');
    expect(windowClass(1007)).toBe('expanded');
  });

  it('switches exactly at 600 and 840 dp', () => {
    expect(windowClass(599.9)).toBe('compact');
    expect(windowClass(600)).toBe('medium');
    expect(windowClass(839.9)).toBe('medium');
    expect(windowClass(840)).toBe('expanded');
  });

  it('treats a tablet in split screen as the window it is, not the device', () => {
    expect(windowClass(1007 / 2)).toBe('compact');
  });
});

describe('columnMaxWidth — a readable column, never a 1000 dp line', () => {
  it('is the whole width on a phone, 560 at medium and 640 at expanded', () => {
    expect(columnMaxWidth(393)).toBeNull();
    expect(columnMaxWidth(601)).toBe(560);
    expect(columnMaxWidth(1007)).toBe(640);
  });
});

describe('showsTwoPanes — list | detail only where both panes fit', () => {
  it('is off on a phone and on the Tab A9 in portrait, on in landscape', () => {
    expect(showsTwoPanes(393)).toBe(false);
    expect(showsTwoPanes(601)).toBe(false);
    expect(showsTwoPanes(1007)).toBe(true);
  });
});

describe('no screen decides layout from a raw width (S4.1)', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
    });

  it('has no `width >= 600`-style test outside windowClass.ts', () => {
    const root = join(__dirname, '..');
    const offenders = [...files(join(root, 'app')), ...files(join(root, 'src'))]
      .filter((path) => !path.endsWith('windowClass.ts'))
      .filter((path) => /\bwidth\s*>=?\s*(600|840)\b/.test(readFileSync(path, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
