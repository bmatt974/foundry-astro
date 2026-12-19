/**
 * Ids the way Drupal's `Html::getUniqueId()` prints them: the plain
 * name the first time, then `name--2`, `name--3`… on the same page, so
 * the contact form and a newsletter block can both have an
 * `edit-submit`. `data-drupal-selector` always keeps the plain name.
 *
 * @param page  `Astro.locals`
 */
import { occurrence } from '../../../lib/forms/occurrence.ts';

export function uniqueId(page: object, id: string): string {
    const count = occurrence(page, `id:${id}`);

    return count === 1 ? id : `${id}--${count}`;
}
