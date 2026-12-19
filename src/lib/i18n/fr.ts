import type { Dictionary } from './types.ts';

const fr: Dictionary = {
    toc: {
        label: 'Sommaire',
    },
    text: {
        /** Folds what a text block ships apart (`details`): the rules read after choosing. */
        details: 'Toutes les conditions',
    },
    footer: {
        affiliateDisclosure: {
            body: 'Certains liens de ce site sont {link} : un achat via ces liens peut nous verser une commission, sans coût supplémentaire pour vous.',
            linkText: 'affiliés',
        },
    },
    byline: {
        prefix: 'par',
        separator: ', ',
        conjunction: 'et',
    },
    pageMeta: {
        publishedOn: 'Publié le',
        updatedOn: 'Mis à jour le',
    },
    author: {
        aboutLabel: 'À propos de l\'auteur',
        profileLabel: 'À propos',
        seeProfile: 'Voir le profil',
        featuredLabel: 'À la une',
        latestLabel: 'Articles récents',
    },
    routes: {
        authorsPrefix: 'auteurs',
        searchSlug: 'recherche',
    },
    notFound: {
        title: 'Page introuvable',
        body: "Désolé, nous n'avons pas trouvé la page que vous cherchiez. Elle a peut-être été déplacée, ou l'adresse contient peut-être une faute de frappe.",
        cta: "Retour à l'accueil",
    },
    tickets: {
        defaultHeading: 'Comparer toutes les offres',
        entryIncludedIn:
            "L'entrée est incluse dans le billet du :name. Toutes les offres ci-dessous y donnent accès.",
        format: {
            access: 'Entrée',
            guided: 'Visite guidée',
            special_access: 'Accès spécial',
            bundle: 'Pass & Combos',
            photo: 'Séance photo',
            immersive: 'Expérience immersive',
        },
        shelf: {
            // NOT « Entrée libre » — that means free admission in
            // French, and this shelf sells paid tickets.
            entry: 'Billet d’entrée',
            audio_guided: 'Entrée + audioguide',
            guided: 'Visite guidée',
            small_group: 'Visite en petit groupe',
            private: 'Visite privée',
            pass_combo: 'Pass & Combos',
            // The product IS a meal at the venue, not a way in — see
            // TicketShelf::Dining. Naming the venue would be wrong on a
            // shelf shared by several restaurants.
            dining: 'Repas au monument',
            // Scoped to THIS monument, never to the product: these
            // rows routinely include admission elsewhere (a Paris day
            // tour covering the Louvre and Notre-Dame), and the old
            // wording — « sans billet d’entrée » — read as "no ticket
            // at all" right above a row listing the venues it covers.
            around_visit: 'Autour de la visite (entrée au monument non incluse)',
        },
        // Worn by a row whose shelf does not already state it — today
        // only the dining shelf, where a meal really does let you in.
        entryIncluded: 'Entrée incluse',
        // Prefix for venues the product only PASSES BY. Kept apart from
        // the "+ X" inclusion prefix — the provider makes the same
        // distinction on its own listing: « Notre-Dame (exterior) ».
        passesBy: 'passe par',
        shelfSection: {
            classic: 'Parcours classique',
            onOption: '(en option)',
        },
        groupType: {
            standard: 'Standard',
            small_group: 'Petit groupe',
            private: 'Privé',
        },
        experienceType: {
            classic: 'Classique',
            photo: 'Photoshoot',
            family: 'Famille',
            food: 'Gastronomie',
            night: 'Nocturne',
            vr: 'Réalité virtuelle',
            workshop: 'Atelier',
            adventure: 'Aventure',
            wellness: 'Bien-être',
        },
        bundleSubtype: {
            card: 'Pass & cartes',
            day_trip: 'Excursions',
            bus: 'Bus touristique',
            cruise: 'Croisières',
            combo: 'Combos',
        },
        accessSubtype: {
            standard: 'Officiel',
            audio_guide: 'Avec audio guide',
            priority: 'Coupe-file',
        },
        /** The picks strip's price scale: a label per step. */
        priceTiers: {
            essential: "L'essentiel",
            best: 'Le meilleur choix',
            complete: "L'expérience complète",
        },
        quickPicks: {
            title: 'Nos billets conseillés',
            recommended: 'Notre recommandation',
            with_guide: 'Pour comprendre le monument, avec un guide',
            cheapest: 'Le moins cher',
            best_rated: 'Le mieux noté',
            most_complete: 'Le plus complet',
            family: 'Avec des enfants',
            unusual: 'Le plus insolite',
            /** Header of the one-pick-per-shelf list. */
            byCategory: 'Par type de billet',
            details: 'détails',
            /** After the price: the seller's option the pick is priced at. */
            option: 'option à choisir : « :option »',
            // Appended to « Notre recommandation » when the winning
            // offer is delivered in the page's language — the reason
            // the resolver preferred it over a cheaper foreign one.
            inYourLanguage: 'en français',
        },
        filter: {
            groupHeader: 'Avec qui',
            experienceHeader: 'Expérience',
            all: 'Tous',
        },
        bucket: {
            showMore: 'Voir :count autres offres',
            showMoreOne: 'Voir 1 autre offre',
            seeAll: 'Comparer les :count offres',
            header: ':format (:count)',
            empty: 'Aucun billet dans cette catégorie pour le moment.',
        },
        card: {
            priceFrom: 'À partir de :price',
            providers: ':count fournisseurs',
            providersOne: '1 fournisseur',
            moreFromProvider: 'Voir :count autres offres :provider',
            moreFromProviderOne: 'Voir 1 autre offre :provider',
            reviews: ':count avis',
            reviewsSuffix: 'avis',
            durationHours: ':hours h',
            durationMinutes: ':minutes min',
            book: 'Réserver',
            bestPrice: 'Meilleur prix',
            bestRated: 'Meilleure note',
            differentPackage: 'Inclusions différentes',
            aggregatedAcross: 'Agrégé sur :count fournisseurs',
            viewOffer: 'Voir l\'offre',
        },
        table: {
            priceFrom: 'À partir de',
            offer: 'Offre',
            duration: 'Durée',
            rating: 'Note',
            groupType: 'Type de groupe',
            featurePresent: '✓',
            featureAbsent: '-',
            stampBestPrice: 'Meilleur prix',
            stampBestRated: 'Meilleure note',
            stampBestValue: 'Qualité-prix',
            stampMostReviewed: 'Le plus d\'avis',
        },
        compare: {
            colType: 'Type',
            colSkipLine: 'Coupe-file',
            colAudioGuide: 'Audio guide',
            colLiveGuide: 'Guide live',
            colCancellation: 'Annulation',
            colSupplier: 'Vendeur',
            colPrice: 'Prix',
            colRating: 'Note',
            colAction: 'Action',
            moreOptions: '+:count autres options',
            moreOptionsOne: '+1 autre option',
            pricesUpdated: 'Tarifs mis à jour le',
        },
        feature: {
            skip_the_line: 'Coupe-file',
            priority_entry: 'Entrée prioritaire',
            official_ticket: 'Officiel',
            free_cancellation: 'Annulation gratuite',
            mobile_ticket: 'Billet mobile',
            instant_confirmation: 'Confirmation immédiate',
            family_friendly: 'Adapté aux familles',
            audio_guide: 'Audioguide',
            hotel_pickup: "Prise en charge à l'hôtel",
            transport_included: 'Transport inclus',
            meal_included: 'Repas inclus',
            wheelchair_accessible: 'Accessible PMR',
        },
    },
    newsletterSignup: {
        required: "obligatoire",
        optional: "facultatif",
        confirmPrompt: "Encore une étape : appuyez sur le bouton pour confirmer votre inscription à la lettre d'information.",
        confirmButton: "Confirmer mon inscription",
        unsubscribePrompt: "Appuyez sur le bouton pour vous désinscrire de la lettre d'information.",
        unsubscribeButton: "Me désinscrire",
        partnerWithdrawPrompt: "Appuyez sur le bouton pour ne plus recevoir les offres de partenaires. Votre inscription à la lettre d'information continue.",
        partnerWithdrawButton: "Ne plus recevoir les offres de partenaires",
        partnersIncluded: "Cette inscription inclut les offres de partenaires.",
        partnersNotIncluded: "Cette inscription n'inclut pas les offres de partenaires.",
        partnerWithdrawLink: "Ne plus recevoir seulement les offres de partenaires",
        confirmed: "Votre inscription est confirmée. Merci.",
        unsubscribed: "Vous êtes désinscrit. Vous ne recevrez plus rien de ce site.",
        partnerWithdrawn: "C'est fait : vous ne recevrez plus d'offres de partenaires. Votre inscription à la lettre d'information continue.",
        invalidLink: "Ce lien n'est plus valable. Il a peut-être expiré ou déjà servi.",
        back: "Retour au site",
    },
    contactForm: {
        optional: "facultatif",
        required: "obligatoire",
    },
    themeForms: {
        basic: {
            contact: {
                name: "Nom",
                email: "E-mail",
                emailHint: "Uniquement pour la réponse à ce message.",
                subject: "Thème",
                message: "Message",
                submit: "Envoyer",
                sent: "C'est noté, merci : votre message nous est parvenu.",
                error: "L'envoi n'a pas abouti. Relisez le formulaire, puis renvoyez-le.",
                subjects: {
                    general: "À propos du site",
                    report_content: "Un problème sur une page",
                    my_data: "Mes propres données",
                },
            },
            newsletter: {
                email: "E-mail",
                submit: "Je m'inscris",
                sent: "Regardez votre boîte de réception : le lien reçu termine votre inscription.",
                error: "L'inscription n'a pas abouti. Relisez l'adresse, puis recommencez.",
            },
            trap: "Réservé aux robots, passez au suivant",
            back: "Revenir à la page",
            errorBack: "Revenez en arrière dans votre navigateur pour retrouver votre saisie.",
        },
        "wp-classic": {
            contact: {
                name: "Votre nom",
                email: "Votre e-mail",
                subject: "Objet",
                message: "Votre message",
                submit: "Envoyer",
                sent: "Merci pour votre message. Il a été envoyé.",
                error: "Une erreur s’est produite lors de l’envoi de votre message. Veuillez essayer à nouveau plus tard.",
                subjects: {
                    general: "Question générale",
                    report_content: "Contenu à signaler",
                    my_data: "Données personnelles",
                },
            },
            newsletter: {
                email: "Adresse e-mail",
                submit: "Je m’abonne !",
                sent: "Vérifiez votre boite de réception ou votre répertoire d’indésirables pour confirmer votre abonnement.",
                error: "Une erreur est survenue lors du traitement de la demande, veuillez réessayer plus tard.",
            },
            trap: "Veuillez laisser ce champ vide",
            back: "« Retour",
            errorBack: "Retournez à la page précédente pour corriger le formulaire.",
        },
        "drupal-bartik": {
            contact: {
                name: "Votre nom",
                email: "Votre adresse de courriel",
                subject: "Objet",
                message: "Message",
                submit: "Envoyer le message",
                sent: "Votre message a été envoyé.",
                error: "Le site Web a rencontré une erreur inattendue.",
            },
            newsletter: {
                email: "Courriel",
                submit: "S'abonner",
                sent: "Vous recevrez sous peu un courriel de confirmation contenant les instructions nécessaires pour compléter votre demande d'abonnement.",
                error: "Le site Web a rencontré une erreur inattendue.",
            },
            trap: "Laisser ce champ vide",
            back: "Retour au site",
            errorBack: "Le formulaire est toujours ouvert sur la page précédente.",
        },
        "bootstrap-classic": {
            contact: {
                name: "Nom complet",
                email: "Adresse e-mail",
                emailHint: "Nous ne l'utiliserons que pour vous répondre.",
                subject: "Motif du contact",
                message: "Comment pouvons-nous vous aider ?",
                submit: "Envoyer le message",
                sent: "Merci ! Votre message est en route vers notre équipe.",
                error: "Désolé, un problème est survenu et votre message n'est pas parti. Merci de réessayer.",
                subjects: {
                    general: "Demande générale",
                    report_content: "Signaler une page",
                    my_data: "Demande sur la vie privée",
                },
            },
            newsletter: {
                email: "Adresse e-mail",
                submit: "Rejoindre la liste",
                sent: "Dernière étape : confirmez votre adresse depuis l'e-mail qui vous parvient.",
                error: "Désolé, un problème est survenu et votre adresse n'a pas été ajoutée. Merci de réessayer.",
            },
            trap: "Ne remplissez pas ceci",
            back: "Continuer vers le site",
            errorBack: "Appuyez sur Précédent dans votre navigateur, votre saisie devrait y être encore.",
        },
    },
    metaSearch: {
        defaultHeading: 'Où partez-vous ?',
        destinationLabel: 'Destination',
        destinationPlaceholder: 'Ville, région ou monument',
        originLabel: 'Ville de départ',
        checkinLabel: 'Arrivée',
        checkoutLabel: 'Départ',
        adultsLabel: 'Adultes',
        childrenToggle: 'Avec des enfants ?',
        childAgeLabel: "Âge de l'enfant :n",
        roomsLabel: 'Chambres',
        cabinLabel: 'Classe de cabine',
        searchOn: 'Rechercher sur :partner',
        flightTo: 'Vol vers :airport',
        destinationOnly: 'Ouvre la page de la destination sur le site partenaire',
        vertical: {
            hotels: 'Hôtels',
            flights: 'Vols',
            activities: 'Activités',
        },
        step: {
            trip: 'Votre voyage',
            prepare: 'Préparez votre voyage',
        },
    },
    visitorHeader: {
        duration: 'Prévoir :from – :to',
        reservation: 'Réservation fortement recommandée',
        transitKind: {
            metro_station: 'métro',
            train_station: 'gare',
            tram_stop: 'tram',
        },
        directions: 'Itinéraire',
        mapTitle: 'Carte',
    },
};

export default fr;
