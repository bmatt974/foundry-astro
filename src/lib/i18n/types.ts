/** What every theme says around its two forms. */
export interface ThemeFormWords {
    contact: {
        name: string;
        email: string;
        subject: string;
        message: string;
        submit: string;
        /** Said once the server side confirmed the message was stored. */
        sent: string;
        /** Said whenever it did not; never says why. */
        error: string;
    };
    newsletter: {
        email: string;
        submit: string;
        /** The request was taken: same sentence for a new, a pending and a subscribed address. */
        sent: string;
        /** It was not; never says why. */
        error: string;
    };
    /** Label of the field no person should fill, for whoever sees it without the styles. */
    trap: string;
    /** Link back to the page, under the confirmation shown without JavaScript. */
    back: string;
    /** Under the failure page shown without JavaScript: the form is one step back, with its text. */
    errorBack: string;
}

/** Why the address is asked, read with the field. */
interface EmailHint {
    contact: { emailHint: string };
}

/** The subjects of a theme that offers a list; the slugs are the API's. */
interface Subjects {
    contact: { subjects: { general: string; report_content: string; my_data: string } };
}

/**
 * Shape of the localized strings dictionary, shared by every theme.
 *
 * Each locale file under `src/lib/i18n/<code>.ts` exports a
 * `Dictionary` so adding a new language is a matter of dropping a
 * sibling file and registering it in `index.ts`. TypeScript flags
 * any missing key at compile time.
 *
 * The convention for strings that carry an inline link is:
 *
 *   - `body`     — the full sentence with `{link}` where the link
 *                  goes ("Some links on this site are {link} — …").
 *   - `linkText` — the anchor text to substitute in place of {link}
 *                  ("affiliate links").
 *
 * Components split `body` on `{link}` to render the surrounding
 * fragments around the `<a>`. Punctuation lives inside `body`, so
 * locale-specific typography (space-before-colon in FR, em-dash in
 * EN, …) stays in the dictionary and not in component code.
 */
export interface Dictionary {
    toc: {
        /** Heading shown above the auto-generated table of contents. */
        label: string;
    };
    text: {
        /** Summary of the fold holding a text block's `details`. */
        details: string;
    };
    footer: {
        affiliateDisclosure: {
            /** `{link}` placeholder gets replaced by an `<a>linkText</a>`. */
            body: string;
            linkText: string;
        };
    };
    byline: {
        /** "By " — sits before the author name in the inline byline. */
        prefix: string;
        /** Locale-aware comma separator between authors in a co-authored
         *  byline. Most languages use ", " but some put a space before. */
        separator: string;
        /** Locale-aware "and" used between the last two authors:
         *  "By Jane, John and Marie" (EN) / "Par Jane, John et Marie" (FR). */
        conjunction: string;
    };
    pageMeta: {
        /** "Published on " — precedes the absolute date in the page header. */
        publishedOn: string;
        /** "Updated on " — precedes the absolute date when the page
         *  has been re-touched after publish. */
        updatedOn: string;
    };
    author: {
        /** Heading for the in-article AuthorBio card. */
        aboutLabel: string;
        /** Heading on the public /{authorsPrefix}/{slug} page above
         *  the bio markdown. Falls back to the author's `name`. */
        profileLabel: string;
        /** Inline "see profile →" link label on the bio card. */
        seeProfile: string;
        /** Section heading above the pinned articles list. */
        featuredLabel: string;
        /** Section heading above the chronological articles list. */
        latestLabel: string;
    };
    routes: {
        /** URL segment for the author profile page. Anti-footprint:
         *  every locale should use its native term ("authors" in EN,
         *  "auteurs" in FR, "autores" in ES …). The middleware /
         *  getStaticPaths reads this to drive
         *  `/{locale}/{authorsPrefix}/{slug}` route matching. */
        authorsPrefix: string;
        /** URL segment for the dedicated meta-search page
         *  ("search" in EN, "recherche" in FR …). Mirrors
         *  `LocalisedSegments::searchSlug` on the PHP side — the two
         *  must ship the same defaults so the scaffolded page and the
         *  front's named route agree. */
        searchSlug: string;
    };
    notFound: {
        /** Big heading on the 404 page. */
        title: string;
        /** Body paragraph explaining what happened. */
        body: string;
        /** Label of the "back home" CTA. */
        cta: string;
    };
    /**
     * Tickets renderer — 4-bucket section + 3-axis taxonomy.
     *
     * Slugs come from the foundry payload (`TicketFormat`,
     * `TicketGroupType`, `TicketExperienceType` backing values) — the
     * renderer maps them through this namespace at presentation time
     * so per-site `wording` overrides + locale fallbacks both apply
     * without a backend round-trip.
     *
     * Source of truth for the slug list :
     *   /docs/strategy/tickets/data-model.md
     */
    tickets: {
        /** Default block heading when the editor set none and several
         *  buckets survive ("Quel billet choisir ?"). Per-site wording
         *  overrides give the network label variety. */
        defaultHeading: string;
        /** Info line on satellite pages whose entry is granted by an
         *  umbrella place's official ticket (`:name` = umbrella name —
         *  "L'entrée est incluse dans le billet du Colisée…"). */
        entryIncludedIn: string;
        /** 4 top-level format buckets. */
        format: {
            access: string;
            guided: string;
            special_access: string;
            bundle: string;
            photo: string;
            immersive: string;
        };
        /** The 6 fixed shelves of the §2bis pivot — card headers.
         *  Stable slugs shipped by the payload; every tourist activity
         *  fits one of them. `around_visit` is the demoted group the
         *  API ships for offers whose venue-entry inclusion is not
         *  proven (bus tours, city passes, exterior walks). */
        shelf: {
            entry: string;
            audio_guided: string;
            guided: string;
            small_group: string;
            private: string;
            pass_combo: string;
            dining: string;
            around_visit: string;
        };
        /** Shelf section chrome — the declination sub-headers. Zone
         *  sections print the API's zone names verbatim; this labels
         *  the section with nothing to add. */
        entryIncluded: string;
        passesBy: string;
        shelfSection: {
            classic: string;
            /** Suffix after the zone names of offers selling them as an option. */
            onOption: string;
        };
        /** 3 group types — Axis 2. Card badge + filter chip + sub-section. */
        groupType: {
            standard: string;
            small_group: string;
            private: string;
        };
        /** 9 experience types — Axis 3. Card badge + filter chip + sub-section. */
        experienceType: {
            classic: string;
            photo: string;
            family: string;
            food: string;
            night: string;
            vr: string;
            workshop: string;
            adventure: string;
            wellness: string;
        };
        /** Bundle bucket sub-axis — sub-headers inside "Passes &
         *  Combos" (see lib/tickets/bundle-subgroups.ts). */
        bundleSubtype: {
            card: string;
            day_trip: string;
            bus: string;
            cruise: string;
            combo: string;
        };
        /** Access bucket sub-axis — sub-headers inside "Entrée"
         *  (see lib/tickets/access-subgroups.ts). */
        accessSubtype: {
            standard: string;
            audio_guide: string;
            priority: string;
        };
        /** "Quick picks" verdict strip above the comparator — one
         *  label per QuickPickSlot slug the API resolves. Title +
         *  labels are the anti-footprint wording surface : override
         *  per website via `wording`. */
        /** The picks strip's price scale: a label per step. */
        priceTiers: {
            essential: string;
            best: string;
            complete: string;
        };
        quickPicks: {
            title: string;
            recommended: string;
            /** The guided tour an official entry displaced from "recommended". */
            with_guide: string;
            cheapest: string;
            best_rated: string;
            most_complete: string;
            family: string;
            unusual: string;
            /** Header of the one-pick-per-shelf list ("Par type de billet"). */
            byCategory: string;
            /** Anchor link that scrolls to the ticket's row in the
             *  comparator below ("details"). */
            details: string;
            option: string;
            inYourLanguage: string;
        };
        /** Filter chip rows above each bucket. */
        filter: {
            /** Header above the group-type chips. */
            groupHeader: string;
            /** Header above the experience-type chips. */
            experienceHeader: string;
            /** "All" chip — clears the current filter. */
            all: string;
        };
        /** Bucket-level UI strings. */
        bucket: {
            /** Disclosure summary hiding the tail of an oversized
             *  group (":count" = hidden ticket count). Keeps a
             *  13-combo "Passes & Combos" bucket from owning the
             *  page's scroll. */
            showMore: string;
            /** Singular form of `showMore` ("Voir 1 autre offre"). */
            showMoreOne: string;
            /** Link from a hub's digest shelf to the child page that
             *  compares it in full ("Comparer les :count visites"). */
            seeAll: string;
            /** ":format (:count)" — header on each bucket section. */
            header: string;
            /** Shown when no tickets land in a bucket. */
            empty: string;
        };
        /** Per-card UI strings. */
        card: {
            /** "From :price" — price-from-cheapest-source prefix. */
            priceFrom: string;
            /** ":count providers" — link out for cross-provider compare. */
            providers: string;
            /** Singular form of `providers` — used when exactly one
             *  provider backs the ticket ("1 fournisseur", not
             *  "1 fournisseurs"). */
            providersOne: string;
            /** Disclosure summary of a provider's alternate listings —
             *  Trivago wording, names the provider ("Voir :count
             *  autres offres :provider"). */
            moreFromProvider: string;
            /** Singular form of `moreFromProvider`. */
            moreFromProviderOne: string;
            /** ":count reviews" — rating count on the card. */
            reviews: string;
            /** Static suffix glued into `formatRating()` output —
             *  produces "★ 4.5 (12,345 avis)" / "★ 4.5 (12,345 reviews)".
             *  Disambiguates the bare count for the visitor. */
            reviewsSuffix: string;
            /** ":hours h" — duration formatter (rounded hours). */
            durationHours: string;
            /** ":minutes min" — duration formatter (under 1h). */
            durationMinutes: string;
            /** CTA on the card. */
            book: string;
            /** Badge surfaced on the cheapest provider row when
             *  `settings.highlight_target === 'cheapest'`. */
            bestPrice: string;
            /** Badge surfaced on the highest-rated provider row when
             *  `settings.highlight_target === 'best_rated'`. */
            bestRated: string;
            /** Badge surfaced on provider rows whose price falls
             *  outside the ticket's reference band — bidirectional
             *  (catches both "much more expensive" AND "suspiciously
             *  cheap" cases). Neutral wording : we don't claim to
             *  know which side is the standard package, only that
             *  the price stands out and probably indicates a
             *  different product. */
            differentPackage: string;
            /** Discreet line under the ticket-level rating making
             *  it explicit that the (review) count is the cumulative
             *  total across the surviving providers, not a single
             *  marketplace's score. ":count" is the provider count.
             *  Renders only when count >= 2. */
            aggregatedAcross: string;
            /** Default CTA label used by the simple variant when the
             *  block's `settings.cta_label` is empty. Keeps every row
             *  with a visible tap target without requiring editors
             *  to remember to author one. */
            viewOffer: string;
        };
        /** Comparison-table UI strings — row labels in the left
         *  column of each bucket's `<table>` (variant = 'table'). */
        table: {
            /** "From" — row label for the price-from-cheapest value. */
            priceFrom: string;
            /** "Offer" — first column header of the shelves table layout. */
            offer: string;
            /** "Duration" — row label for `durationText`. */
            duration: string;
            /** "Rating" — row label for the aggregate rating. */
            rating: string;
            /** "Group type" — row label for the Private / Small group /
             *  Standard categorical tag. Only rendered when at least one
             *  ticket has a non-default group_type. */
            groupType: string;
            /** Glyph row : ticket has the feature (e.g. ✓). Used in
             *  every cell of a feature row. Locale-aware so right-to-
             *  left scripts can carry their own affirmative mark. */
            featurePresent: string;
            /** Glyph row : ticket lacks the feature (e.g. —). */
            featureAbsent: string;
            /** Per-column stamps surfaced on the cover-image area of
             *  the winning ticket. A ticket can carry several stamps
             *  at once when it tops multiple criteria. */
            stampBestPrice: string;
            stampBestRated: string;
            stampBestValue: string;
            stampMostReviewed: string;
        };
        /** "Compare" variant UI strings — single-row-per-format-bucket
         *  table (variant = 'compare'). Columns mirror what a fresh
         *  visitor scans first : feature presence ✓/✗, then price,
         *  then a per-row CTA. */
        compare: {
            colType: string;
            colSkipLine: string;
            colAudioGuide: string;
            colLiveGuide: string;
            colCancellation: string;
            colSupplier: string;
            colPrice: string;
            colRating: string;
            colAction: string;
            /** "+:count more options" — substitution for the
             *  "more tickets in this bucket" hint under the row title. */
            moreOptions: string;
            /** Singular form of `moreOptions` ("+1 more option"). */
            moreOptionsOne: string;
            /** "Prices updated on" — prefix before the relative date
             *  in the table footer. */
            pricesUpdated: string;
        };
        /** Per-feature badge labels (subset surfaced on cards). The full
         *  `TicketFeature` enum has 23 cases ; only the ones the renderer
         *  actually paints on cards live here. */
        feature: {
            skip_the_line: string;
            priority_entry: string;
            official_ticket: string;
            free_cancellation: string;
            mobile_ticket: string;
            instant_confirmation: string;
            family_friendly: string;
            audio_guide: string;
            hotel_pickup: string;
            transport_included: string;
            meal_included: string;
            wheelchair_accessible: string;
        };
    };
    /**
     * Newsletter sign-up block (`newsletterSignup`, declared just above
     * `contactForm`) and the pages its links land on: labels of the
     * controls and status sentences only. What subscribing means, the
     * wording of the partner-offers box and the legal line are the
     * API's (`newsletter_signup` payload) and are stored as proof of
     * consent; none of them may be written in a dictionary.
     */
    newsletterSignup: {
        /** Printed after the label of the address field. */
        required: string;
        /** Printed after the API's wording of the partner-offers box. */
        optional: string;
        /**
         * The page of a link that was only opened: a question and its
         * button. Opening a link changes nothing; the button does.
         */
        confirmPrompt: string;
        confirmButton: string;
        unsubscribePrompt: string;
        unsubscribeButton: string;
        partnerWithdrawPrompt: string;
        partnerWithdrawButton: string;
        /** Said under the confirmation question and after a confirmation: a status, not the consent wording. */
        partnersIncluded: string;
        partnersNotIncluded: string;
        /** Link, after a confirmation that includes them, to withdraw partner offers alone. */
        partnerWithdrawLink: string;
        /** Pages a pressed button lands on. */
        confirmed: string;
        unsubscribed: string;
        partnerWithdrawn: string;
        /** Expired, already used or altered link; also any outage. */
        invalidLink: string;
        /** Link back to the website under any of these pages. */
        back: string;
    };
    contactForm: {
        /** Printed after the label of a field that may stay empty. */
        optional: string;
        /** Printed after the label of a field that may not. */
        required: string;
    };
    /**
     * The words of the two forms, per theme: labels, the outcome, the
     * pages shown without JavaScript. No sentence is in two themes: a
     * common one would tie together websites of different looks.
     *
     * Where the imitated CMS has its own default sentence, it is that
     * one, in the project's published translation (read 2026-12-19):
     *   drupal-bartik  Drupal core 10.5.0, Simplenews 4.1.0 and
     *                  Honeypot 2.2.0, files of
     *                  https://ftp.drupal.org/files/translations/all/
     *   wp-classic     Contact Form 7 (contact) and MailPoet
     *                  (newsletter), stable, exported from
     *                  https://translate.wordpress.org/projects/wp-plugins/
     * A sentence the project leaves untranslated, or that two projects
     * translate alike, is our own in that language; so are the subjects,
     * the two back lines of wp-classic, `errorBack` of drupal-bartik
     * and everything in basic and bootstrap-classic.
     */
    themeForms: {
        basic: ThemeFormWords & EmailHint & Subjects;
        'wp-classic': ThemeFormWords & Subjects;
        'drupal-bartik': ThemeFormWords;
        'bootstrap-classic': ThemeFormWords & EmailHint & Subjects;
    };
    /**
     * Travel meta-search block — form-control chrome around the
     * API-composed `meta_search` payload (dumb-front contract: the
     * API decides partners, ordering and prefill; these label the
     * form's UI controls). Input NAMES stay the canonical params
     * (`d`, `ci`, `co`, …) — only the visible labels localize.
     */
    metaSearch: {
        /** Block heading when the editor set none ("Where are you
         *  going?"). Per-site wording overrides give the network
         *  label variety. */
        defaultHeading: string;
        /** Label of the destination input (`d`). */
        destinationLabel: string;
        /** Placeholder of the destination input ("City, region or
         *  landmark…"). */
        destinationPlaceholder: string;
        /** Label of the flight-origin input (`df`, the departure
         *  airport picked from the datalist). */
        originLabel: string;
        /** Label of the check-in / departure date input (`ci`). */
        checkinLabel: string;
        /** Label of the check-out / return date input (`co`). */
        checkoutLabel: string;
        /** Label of the adult-count input (`a`). */
        adultsLabel: string;
        /** `<details>` summary revealing the child-age selects. */
        childrenToggle: string;
        /** Label of one child-age select — ":n" is the 1-based
         *  child index ("Age of child 2"). */
        childAgeLabel: string;
        /** Label of the room-count input (`r`, hotels). */
        roomsLabel: string;
        /** Label of the cabin-class select (`cc`, flights). */
        cabinLabel: string;
        /** Accessible label of a partner's logo button — ":partner"
         *  is the partner name ("Search on Booking.com"). */
        searchOn: string;
        /** Where the flights land, under the flights section —
         *  ":airport" is the API-resolved hub label ("Flying to Rome
         *  (FCO)"). The visitor never types a flight destination. */
        flightTo: string;
        /** Honesty marker under a destination-only vertical's title
         *  (activities: Viator/Tiqets ignore dates and travelers by
         *  design — the click lands on the destination page, not on
         *  dated results). */
        destinationOnly: string;
        /** Section labels for the 3 verticals — stable slugs shipped
         *  by the payload, mapped here at presentation time. */
        vertical: {
            hotels: string;
            flights: string;
            activities: string;
        };
        /** Numbered step headers of the guided journey — the shared
         *  who/where/when card, then the vertical preparation rail. */
        step: {
            /** "Your trip" — header of the shared trip card. */
            trip: string;
            /** "Prepare your trip" — header of the preparation rail. */
            prepare: string;
        };
    };
    /** Visitor-facing header chips on place pages — labels for the
     *  API-composed `visitor_header` slugs (dumb-front contract: the
     *  API decides the facts, these localize the chrome). */
    visitorHeader: {
        /** :from / :to are preformatted durations. */
        duration: string;
        reservation: string;
        transitKind: {
            metro_station: string;
            train_station: string;
            tram_stop: string;
        };
        directions: string;
        mapTitle: string;
    };
}
