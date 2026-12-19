/**
 * How many times something was printed on the page being rendered:
 * 1 the first time, then 2, 3… Two blocks of a page use it to share
 * one script tag, or to number ids a page may hold only once.
 *
 * @param page  what identifies the render: `Astro.locals`
 */
const printed = new WeakMap<object, Map<string, number>>();

export function occurrence(page: object, key: string): number {
    const counts = printed.get(page) ?? new Map<string, number>();
    printed.set(page, counts);
    counts.set(key, (counts.get(key) ?? 0) + 1);

    return counts.get(key)!;
}
